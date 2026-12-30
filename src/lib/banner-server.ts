/**
 * Server-side Banner client. The browser cannot call nubanner.neu.edu (no CORS).
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Endpoint usage follows SearchNEU's scraper and the Swift BannerClient.
 */

import path from "node:path";
import { catalogCodesContain, facultyToInstructor, mergeCatalog, parseCatalogDetails, parseCorequisites, parseDescription, parseMutualExclusions, parsePrerequisites, sectionsFromBanner, stubCourses, subjectLookup, type BannerSection } from "./banner";
import { parseRestrictions, type SectionRestriction } from "./restrictions";
import { bannerHttpMessage } from "./catalog-errors";
import { listStoredTermCodes, loadBestCatalog, normalizeBundledCatalog, saveBuiltCatalog } from "./catalog-store";
import type { CourseInfo } from "./course-info";
import { OfferingHistory } from "./degree/reordering";
import { decodeEntities } from "./html";
import type { AttributeInfo, Campus, Course, CourseKey, CourseSection, Subject, Term, TermCatalog } from "./models";
import { HONORS_ATTRIBUTE, keyId, needsCourseDetails, needsRestrictions, pendingSectionReads, recomputePostreqs, termCollege } from "./models";
import { OfferingHistoryRepository, type OfferingIndex } from "./offering-history";

const BASE = "https://nubanner.neu.edu/StudentRegistrationSsb/ssb/";

export class BannerHttpError extends Error {
  constructor(readonly status: number) {
    super(bannerHttpMessage(status));
  }
}

function endpoint(path: string, query?: Record<string, string>): string {
  const url = new URL(path, BASE);
  if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  return url.toString();
}

async function bannerFetch(url: string, init: RequestInit = {}, attempts = 4): Promise<Response> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, {
        ...init,
        headers: {
          Accept: "application/json, text/html;q=0.9, */*;q=0.8",
          ...(init.headers ?? {}),
        },
        cache: "no-store",
      });
      if (!res.ok) throw new BannerHttpError(res.status);
      return res;
    } catch (error) {
      last = error;
      if (error instanceof BannerHttpError && error.status < 500 && error.status !== 429) throw error;
      if (i + 1 < attempts) await new Promise((r) => setTimeout(r, 400 * (i + 1)));
    }
  }
  throw last instanceof Error ? last : new Error("Couldn't reach Northeastern's registration system.");
}

export async function fetchTerms(max = 40): Promise<Term[]> {
  const res = await bannerFetch(endpoint("classSearch/getTerms", { offset: "1", max: String(max), searchTerm: "" }));
  const terms = (await res.json()) as { code: string; description: string }[];
  return terms.map((t) => ({ code: t.code, bannerDescription: decodeEntities(t.description) }));
}

export async function fetchSubjects(term: string): Promise<{ code: string; name: string }[]> {
  const res = await bannerFetch(endpoint("classSearch/get_subject", { searchTerm: "", term, offset: "1", max: "900" }));
  const items = (await res.json()) as { code: string; description: string }[];
  return items.map((s) => ({ code: s.code, name: decodeEntities(s.description).trim() }));
}

async function openSession(term: string): Promise<string> {
  const body = new URLSearchParams({ term, studyPath: "", studyPathText: "", startDatepicker: "", endDatepicker: "" });
  const res = await bannerFetch(endpoint("term/search", { mode: "search" }), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
    body,
  });
  const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const header = cookies.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
  if (!header) throw new Error("Couldn't start a search session with Northeastern's registration system.");
  return header;
}

async function searchPage(
  cookie: string,
  term: string,
  offset: number,
  pageSize: number,
  subject?: string,
  courseNumber?: string,
): Promise<{ totalCount: number; data: BannerSection[] }> {
  const query: Record<string, string> = {
    txt_term: term,
    pageOffset: String(offset),
    pageMaxSize: String(pageSize),
    sortColumn: "subjectDescription",
    sortDirection: "asc",
  };
  if (subject) query.txt_subject = subject;
  if (courseNumber) query.txt_courseNumber = courseNumber;
  const res = await bannerFetch(endpoint("searchResults/searchResults", query), { headers: { Cookie: cookie } });
  const page = (await res.json()) as { success?: boolean; totalCount: number; data?: BannerSection[] | null };
  if (!page || (page.success != null && page.success !== true) || !Number.isSafeInteger(page.totalCount) || page.totalCount < 0) {
    throw new Error("Banner did not return a valid section count.");
  }
  const data = page.data ?? [];
  // The one-row probe only supplies a count. A short data page would leave
  // a gap before the next offset and silently remove courses during a rebuild.
  const expected = Math.min(pageSize, page.totalCount - offset);
  const probe = pageSize === 1 && !subject;
  if (!Array.isArray(data) || (probe ? data.length > expected : data.length !== expected)) {
    throw new Error("Banner returned an incomplete page of sections.");
  }
  for (const row of data) {
    if (!row || (row.term != null && row.term !== term) ||
        [row.subject, row.courseNumber, row.courseReferenceNumber].some((v) => typeof v !== "string" || !v.trim()) ||
        [row.creditHourLow, row.creditHourHigh, row.creditHours].some((v) => v != null && !Number.isFinite(v))) {
      throw new Error("Banner returned an invalid section for this term.");
    }
  }
  return { totalCount: page.totalCount, data };
}

/** Banner filters by prefix. An exact course may first appear on a later page. */
async function searchSections(cookie: string, term: string, course: CourseKey, existenceOnly = false): Promise<BannerSection[]> {
  const pageSize = existenceOnly ? 20 : 500;
  const seen = new Set<string>();
  const matches: BannerSection[] = [];
  let total: number | undefined;
  for (let offset = 0; total == null || offset < total; offset += pageSize) {
    const page = await searchPage(cookie, term, offset, pageSize, course.subject, course.number);
    total ??= page.totalCount;
    if (page.totalCount !== total) throw new Error("Banner section count changed during the search.");
    for (const row of page.data) {
      // The total includes prefix hits, even those we discard below.
      if (seen.has(row.courseReferenceNumber)) throw new Error("Banner did not return unique sections.");
      seen.add(row.courseReferenceNumber);
      if (row.subject !== course.subject || row.courseNumber !== course.number) continue;
      if (existenceOnly) return [row];
      matches.push(row);
    }
  }
  if (seen.size !== total) throw new Error("Banner did not return the expected number of unique sections.");
  return matches;
}

export async function fetchCampuses(term: string): Promise<Campus[]> {
  const res = await bannerFetch(endpoint("classSearch/get_campus", { searchTerm: "", term, offset: "1", max: "200" }));
  const items = (await res.json()) as { code: string; description: string }[];
  return items.map((item) => ({ code: item.code, name: decodeEntities(item.description).trim() }));
}

export async function fetchAttributes(term: string): Promise<AttributeInfo[]> {
  const res = await bannerFetch(endpoint("classSearch/get_attribute", { searchTerm: "", term, offset: "1", max: "500" }));
  const items = (await res.json()) as { code: string; description: string }[];
  return items.map((item) => ({ code: item.code, name: decodeEntities(item.description).trim() }));
}

/**
 * Every section in a term. Pages are fetched with a few independent sessions,
 * the same way SearchNEU and `BannerClient.fetchAllSections` do it.
 */
export async function fetchAllSections(term: string, parallelism = 4): Promise<BannerSection[]> {
  const pageSize = 500;
  const first = await openSession(term);
  const probe = await searchPage(first, term, 0, 1);
  const total = probe.totalCount;
  if (total <= 0) return [];
  const pageCount = Math.ceil(total / pageSize);
  const sessions = [first];
  const workers = Math.max(1, Math.min(parallelism, pageCount));
  for (let i = 1; i < workers; i++) sessions.push(await openSession(term));

  const pages: BannerSection[][] = [];
  let nextPage = 0;
  let failed = false;
  async function load(cookie: string, page: number) {
    const result = await searchPage(cookie, term, page * pageSize, pageSize);
    if (result.totalCount !== total) throw new Error("Banner section count changed during the download.");
    return result.data;
  }
  async function worker(slot: number) {
    let cookie = sessions[slot]!;
    while (!failed && nextPage < pageCount) {
      const page = nextPage;
      nextPage += 1;
      try {
        pages[page] = await load(cookie, page);
      } catch {
        if (failed) return;
        cookie = await openSession(term);
        pages[page] = await load(cookie, page);
      }
    }
  }
  try {
    await Promise.all(sessions.map((_, slot) => worker(slot)));
  } catch (error) {
    failed = true;
    throw error;
  }

  // Check in offset order, independent of which worker finished first. A
  // full page can still be a repeat of an earlier page in the same search.
  const all = new Map<string, BannerSection>();
  for (const [index, page] of pages.entries()) {
    const crns = new Set(page.map((row) => row.courseReferenceNumber));
    const overlaps = crns.size !== page.length || page.some((row) => all.has(row.courseReferenceNumber));
    const rows = overlaps ? await load(await openSession(term), index) : page;
    for (const row of rows) {
      if (all.has(row.courseReferenceNumber)) throw new Error("Banner did not return unique sections.");
      all.set(row.courseReferenceNumber, row);
    }
  }
  if (all.size !== total) throw new Error("Banner did not return the expected number of unique sections.");
  return [...all.values()];
}

const builds = new Map<string, Promise<TermCatalog>>();

/**
 * Downloads every section of a term. Descriptions already stored for this term are kept.
 * Pass `refreshDetails` to re-read details on the next pass. Keep course text until it succeeds.
 * Other terms' descriptions are not copied in.
 */
export function buildTermCatalog(termCode: string, refreshDetails = false): Promise<TermCatalog> {
  const key = termCode + (refreshDetails ? ":rebuild" : ":update");
  const running = builds.get(key);
  if (running) return running;
  const job = enqueueCatalogWrite(termCode, () => buildTermCatalogOnce(termCode, refreshDetails)).finally(() => {
    builds.delete(key);
  });
  builds.set(key, job);
  return job;
}

function scheduleDetailRefresh(catalog: TermCatalog) {
  for (const course of catalog.courses) {
    if (course.detailsLoaded) course.refreshPending = true;
  }
  for (const section of catalog.sections) {
    if (section.restrictions != null) section.restrictionsPending = true;
    const fields = (["description", "prereqs", "coreqs"] as const).filter((field) => section[field] != null);
    if (fields.length) section.pendingDetails = fields;
  }
}

async function buildTermCatalogOnce(termCode: string, refreshDetails: boolean): Promise<TermCatalog> {
  const listed = await fetchTerms(80).catch(() => [] as Term[]);
  const [subjects, campuses, attributes] = await Promise.all([
    fetchSubjects(termCode).catch(() => null as Subject[] | null),
    fetchCampuses(termCode).catch(() => null as Campus[] | null),
    fetchAttributes(termCode).catch(() => null as AttributeInfo[] | null),
  ]);
  const sections = await fetchAllSections(termCode);
  const stored = await loadBestCatalog(termCode);
  if (!sections.length && stored?.sections.length) throw new Error("Banner returned no sections for a previously populated term.");
  const term = listed.find((item) => item.code === termCode) ?? stored?.term ?? { code: termCode, bannerDescription: termCode };
  const catalog = normalizeBundledCatalog(mergeCatalog({
    existing: stored,
    fresh: sections,
    term,
    subjects,
    campuses,
    attributes,
  }));
  if (refreshDetails) scheduleDetailRefresh(catalog);
  await saveBuiltCatalog(catalog);
  return catalog;
}

const DETAIL_BATCH = 24;
/** Consecutive no-progress passes per course, by term, so the fill rotates past unreadable courses. */
const fillStalls = new Map<string, Map<string, number>>();
// A detail pass and a section rebuild both replace the entire file for the term.
const catalogWrites = new Map<string, Promise<unknown>>();

function enqueueCatalogWrite<T>(termCode: string, job: () => Promise<T>): Promise<T> {
  const previous = catalogWrites.get(termCode) ?? Promise.resolve();
  const run = previous.then(job, job);
  catalogWrites.set(termCode, run);
  return run.finally(() => {
    if (catalogWrites.get(termCode) === run) catalogWrites.delete(termCode);
  });
}

/** Description, requisites, and catalog title for one section, from this term's Banner pages. */
async function loadCourseDetailPatch(term: string, crn: string, lookup: ReturnType<typeof subjectLookup>, specialTopics: boolean): Promise<Partial<Course>> {
  const [descriptionHTML, prereqHTML, coreqHTML, detailsHTML] = await Promise.all([
    postForm("searchResults/getCourseDescription", term, crn),
    postForm("searchResults/getSectionPrerequisites", term, crn),
    postForm("searchResults/getCorequisites", term, crn),
    postForm("searchResults/getSectionCatalogDetails", term, crn),
  ]);
  const patch: Partial<Course> = { detailsLoaded: true, description: parseDescription(descriptionHTML) };
  patch.prereqs = parsePrerequisites(prereqHTML, lookup);
  patch.coreqs = parseCorequisites(coreqHTML, lookup);
  const details = parseCatalogDetails(detailsHTML);
  if (details.title && !specialTopics) patch.title = details.title;
  if (details.college) patch.college = details.college;
  if (details.department) patch.department = details.department;
  return patch;
}

async function mapPool<T>(items: T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const item = items[cursor];
      cursor += 1;
      if (item !== undefined) await run(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
}

/**
 * Reads this term's own course descriptions from Banner for courses that are still stubs.
 * One call covers a batch so the request stays short; call again until `remaining` is 0.
 */
export function fillTermCourseDetails(
  termCode: string,
  limit = DETAIL_BATCH,
  restrictionBudget = RESTRICTION_FILL_BUDGET,
): Promise<{ filled: number; remaining: number; catalog: TermCatalog } | null> {
  return enqueueCatalogWrite(termCode, () => fillTermCourseDetailsOnce(termCode, limit, restrictionBudget));
}

/** At most this many restriction reads per call, so a user-facing GET stays short. */
const RESTRICTION_SECTION_CAP = 12;

/**
 * Total restriction reads the details fill makes per term for the life of the server process.
 * A bundled term has about 8.4k sections; this covers them with room for retries and keeps a
 * stuck or hostile loop from running forever. Progress is saved, so a restart continues.
 */
const RESTRICTION_FILL_BUDGET = 10_000;
const fillBudgetUsed = new Map<string, number>();

/** Successful reads belong to a single section scrape, even when the next one reuses a CRN. */
const restrictionMemo = new Map<string, SectionRestriction[]>();
const RESTRICTION_MEMO_MAX = 20_000;

function restrictionKey(term: string, sectionsUpdatedAt: number | undefined, section: CourseSection): string {
  return `${term}|${sectionsUpdatedAt ?? "live"}|${keyId(section)}|${section.crn}`;
}

function rememberRestrictions(key: string, restrictions: SectionRestriction[]): void {
  if (restrictionMemo.size >= RESTRICTION_MEMO_MAX) {
    const oldest = restrictionMemo.keys().next().value;
    if (oldest !== undefined) restrictionMemo.delete(oldest);
  }
  restrictionMemo.set(key, restrictions);
}

/**
 * One restriction page per section that is still unknown, a single attempt each with no
 * retry, and a short pause between reads. The cap counts only those requests, so sections
 * seeded from the catalog or an earlier read do not use it up. The first failure stops the
 * pass: that section and the rest stay unknown instead of multiplying Banner load while it
 * is rate limiting. `budget`, when given, is shared across a fill batch and stops it when spent.
 */
async function loadSectionRestrictions(term: string, sections: CourseSection[], sectionsUpdatedAt: number | undefined, budget?: { left: number }): Promise<void> {
  let requested = 0;
  for (const section of sections) {
    if (!needsRestrictions(section)) continue;
    if (requested >= RESTRICTION_SECTION_CAP) break;
    if (budget) {
      if (budget.left <= 0) break;
      budget.left -= 1;
    }
    requested += 1;
    try {
      const html = await postFormOnce("searchResults/getRestrictions", term, section.crn);
      const parsed = parseRestrictions(html);
      if (parsed == null) break;
      section.restrictions = parsed;
      delete section.restrictionsPending;
      rememberRestrictions(restrictionKey(term, sectionsUpdatedAt, section), parsed);
    } catch {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 75));
  }
}

function pendingSectionCourses(catalog: TermCatalog, includeRestrictions: boolean): Set<string> {
  const missing = new Set<string>();
  for (const section of catalog.sections) {
    if (section.pendingDetails?.length || (includeRestrictions && needsRestrictions(section))) missing.add(keyId(section));
  }
  return missing;
}

/** The first section already supplied the course patch. Other sections can
 * have their own topic descriptions and requisites. Retry only failed fields. */
async function refreshSectionDetails(term: string, section: CourseSection, lookup: ReturnType<typeof subjectLookup>, patch?: Partial<Course>) {
  const failed: NonNullable<CourseSection["pendingDetails"]> = [];
  for (const field of section.pendingDetails ?? []) {
    try {
      if (field === "description") {
        section.description = patch ? patch.description : parseDescription(await postForm("searchResults/getCourseDescription", term, section.crn));
      } else if (field === "prereqs") {
        section.prereqs = patch ? patch.prereqs : parsePrerequisites(await postForm("searchResults/getSectionPrerequisites", term, section.crn), lookup);
      } else {
        section.coreqs = patch ? patch.coreqs : parseCorequisites(await postForm("searchResults/getCorequisites", term, section.crn), lookup);
      }
    } catch {
      failed.push(field);
    }
  }
  if (failed.length) section.pendingDetails = failed;
  else delete section.pendingDetails;
}

async function fillTermCourseDetailsOnce(termCode: string, limit: number, restrictionBudget: number): Promise<{ filled: number; remaining: number; catalog: TermCatalog } | null> {
  const source = await loadBestCatalog(termCode);
  if (!source) return null;
  const catalog: TermCatalog = {
    ...source,
    courses: source.courses.map((course) => ({ ...course, postreqs: [...course.postreqs] })),
    sections: source.sections.map((section) => ({ ...section, meetings: section.meetings.map((meeting) => ({ ...meeting })) })),
  };
  // Once the per-term restriction budget is spent, other detail reads can still proceed.
  const budget = { left: restrictionBudget - (fillBudgetUsed.get(termCode) ?? 0) };
  const budgetStart = budget.left;
  const stalls = fillStalls.get(termCode) ?? new Map<string, number>();
  fillStalls.set(termCode, stalls);
  const needsPass = (course: Course, missing: Set<string>) => needsCourseDetails(course) || missing.has(keyId(course));
  const missing = pendingSectionCourses(catalog, budget.left > 0);
  // Courses that made no progress in an earlier call go last, so an unreadable head cannot block the rest.
  const pending = catalog.courses
    .filter((course) => needsPass(course, missing))
    .map((course, index) => ({ course, index, stalled: stalls.get(keyId(course)) ?? 0 }))
    .sort((a, b) => a.stalled - b.stalled || a.index - b.index)
    .map((item) => item.course);
  const batch = pending.slice(0, Math.max(1, limit));
  if (!batch.length) return { filled: 0, remaining: 0, catalog };
  const subjects = catalog.subjects.length ? catalog.subjects : await fetchSubjects(termCode).catch(() => [] as Subject[]);
  const lookup = subjectLookup(subjects);
  if (!catalog.subjects.length && subjects.length) catalog.subjects = subjects;
  let filled = 0;
  await mapPool(batch, 4, async (course) => {
    const sections = catalog.sections.filter((section) => section.subject === course.subject && section.number === course.number);
    const crn = sections[0]?.crn;
    const needsPatch = needsCourseDetails(course);
    const before = pendingSectionReads(sections);
    let patch: Partial<Course> | undefined;
    if (crn && needsPatch) {
      try {
        patch = await loadCourseDetailPatch(termCode, crn, lookup, course.specialTopics);
        Object.assign(course, patch);
        delete course.refreshPending;
        if (course.specialTopics) {
          for (const section of sections) {
            if (section.description == null) section.pendingDetails = [...(section.pendingDetails ?? []), "description"];
          }
        }
      } catch {
        // A failed fragment means the course is still pending. Other courses
        // and this section's independent restriction lookup can still succeed.
      }
    }
    for (const section of sections) {
      if (!section.pendingDetails?.length || (section.crn === crn && needsPatch && !patch)) continue;
      await refreshSectionDetails(termCode, section, lookup, section.crn === crn ? patch : undefined);
    }
    await loadSectionRestrictions(termCode, sections, catalog.sectionsUpdatedAt, budget);
    if (patch || pendingSectionReads(sections) < before) {
      filled += 1;
      stalls.delete(keyId(course));
    } else {
      stalls.set(keyId(course), (stalls.get(keyId(course)) ?? 0) + 1);
    }
  });
  fillBudgetUsed.set(termCode, (fillBudgetUsed.get(termCode) ?? 0) + (budgetStart - budget.left));
  recomputePostreqs(catalog);
  await saveBuiltCatalog(catalog);
  const stillMissing = pendingSectionCourses(catalog, budget.left > 0);
  const remaining = catalog.courses.filter((course) => needsPass(course, stillMissing)).length;
  return { filled, remaining, catalog };
}

async function fetchOfferedCourses(term: string, courses: CourseKey[]): Promise<CourseKey[]> {
  if (!courses.length) return [];
  const cookie = await openSession(term);
  const offered: CourseKey[] = [];
  for (let i = 0; i < courses.length; i++) {
    if (i > 0) {
      await bannerFetch(endpoint("classSearch/resetDataForm"), { method: "POST", headers: { Cookie: cookie } });
    }
    const key = courses[i]!;
    if ((await searchSections(cookie, term, key, true)).length) offered.push(key);
  }
  return offered;
}

const subjectNames = new Map<string, { code: string; name: string }[]>();

async function subjectsFor(term: string): Promise<{ code: string; name: string }[]> {
  const cached = subjectNames.get(term);
  if (cached) return cached;
  const subjects = await fetchSubjects(term);
  subjectNames.set(term, subjects);
  return subjects;
}

async function postCourseForm(path: string, term: string, course: CourseKey): Promise<string> {
  const res = await bannerFetch(endpoint(path), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
    body: new URLSearchParams({ term, subjectCode: course.subject, courseNumber: course.number }),
  });
  return res.text();
}

/** Whether `term`'s course catalog lists `course`. The typeahead needs no session cookie. */
export async function catalogLists(course: CourseKey, term: string): Promise<boolean> {
  const res = await bannerFetch(
    endpoint("courseSearch/get_subjectcoursecombo", {
      searchTerm: `${course.subject} ${course.number}`,
      term,
      offset: "1",
      max: "10",
    }),
  );
  const items = (await res.json()) as { code: string; description?: string }[];
  return catalogCodesContain(items, course);
}

/**
 * A course's catalog entry as of `term`: title, credits, prerequisites, corequisites, and
 * mutual exclusions. Null when that term's catalog does not list the course.
 */
export async function fetchCatalogEntry(course: CourseKey, term: string): Promise<CourseInfo | null> {
  if (!(await catalogLists(course, term))) return null;
  const [detailsHTML, prerequisitesHTML, corequisitesHTML, exclusionsHTML, subjects] = await Promise.all([
    postCourseForm("courseSearchResults/getCourseCatalogDetails", term, course),
    postCourseForm("courseSearchResults/getPrerequisites", term, course),
    postCourseForm("courseSearchResults/getCorequisites", term, course),
    postCourseForm("courseSearchResults/getCourseMutuallyExclusions", term, course),
    subjectsFor(term),
  ]);
  const lookup = subjectLookup(subjects);
  const details = parseCatalogDetails(detailsHTML);
  return {
    key: course,
    title: details.title ?? "",
    minCredits: details.minCredits ?? null,
    maxCredits: details.maxCredits ?? null,
    prerequisites: parsePrerequisites(prerequisitesHTML, lookup),
    corequisites: parseCorequisites(corequisitesHTML, lookup),
    equivalents: parseMutualExclusions(exclusionsHTML, lookup),
    sourceTerm: term,
    isRetired: null,
    fetchedAt: Date.now(),
  };
}

/** Attribute codes of courses that have sections in `term`. Courses with no sections are omitted. */
export async function fetchSectionAttributes(term: string, courses: CourseKey[]): Promise<Map<string, Set<string>>> {
  const result = new Map<string, Set<string>>();
  if (!courses.length) return result;
  const cookie = await openSession(term);
  for (let i = 0; i < courses.length; i++) {
    if (i > 0) {
      await bannerFetch(endpoint("classSearch/resetDataForm"), { method: "POST", headers: { Cookie: cookie } });
    }
    const key = courses[i]!;
    const raw = await searchSections(cookie, term, key);
    if (!raw.length) continue;
    const codes = new Set<string>();
    for (const section of raw) {
      for (const attribute of section.sectionAttributes ?? []) {
        if (attribute.code && attribute.code !== HONORS_ATTRIBUTE) codes.add(attribute.code);
      }
    }
    result.set(keyId(key), codes);
  }
  return result;
}

export const offeringRepository = new OfferingHistoryRepository({
  fetcher: {
    terms: () => fetchTerms(80),
    offeredCourses: fetchOfferedCourses,
  },
  filePath: path.join(process.cwd(), "data", "built", "offering-history.json"),
});

async function offeringIndexes(): Promise<OfferingIndex[]> {
  const indexes: OfferingIndex[] = [];
  for (const code of await listStoredTermCodes()) {
    const catalog = await loadBestCatalog(code);
    if (!catalog || termCollege(code) !== "neu") continue;
    const offered = new Set(catalog.sections.map((section) => `${section.subject} ${section.number}`));
    indexes.push({
      term: catalog.term,
      sectionsFor: (key) => (offered.has(keyId(key)) ? [key] : []),
    });
  }
  return indexes;
}

/** Offering history for a handful of courses, using stored catalogs before Banner. */
export async function offeringHistoryFor(keys: readonly CourseKey[]): Promise<OfferingHistory> {
  return offeringRepository.history(keys, await offeringIndexes());
}

async function postForm(path: string, term: string, crn: string): Promise<string> {
  const res = await bannerFetch(endpoint(path), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
    body: new URLSearchParams({ term, courseReferenceNumber: crn }),
  });
  const html = await res.text();
  if (!html.trim() || /<(?:!doctype|html|body)\b/i.test(html) || (/<section\b/i.test(html) && !/<\/section>/i.test(html))) {
    throw new Error("Banner did not return a course detail fragment.");
  }
  return html;
}

/** A single attempt with no retry, for reads that happen inside a user-facing GET. */
async function postFormOnce(path: string, term: string, crn: string): Promise<string> {
  const res = await fetch(endpoint(path), {
    method: "POST",
    headers: {
      Accept: "application/json, text/html;q=0.9, */*;q=0.8",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
    },
    body: new URLSearchParams({ term, courseReferenceNumber: crn }),
    cache: "no-store",
  });
  if (!res.ok) throw new BannerHttpError(res.status);
  return res.text();
}

export interface LiveCourse {
  sections: CourseSection[];
  coursePatch: Partial<Course>;
}

const cache = new Map<string, { at: number; value: LiveCourse }>();
const inFlight = new Map<string, Promise<LiveCourse>>();

export async function refreshCourse(term: string, subject: string, number: string, subjects: Subject[] = []): Promise<LiveCourse> {
  const key = `${term}|${subject}|${number}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  // Dedupe concurrent calls for the same course so parallel UI triggers share one fetch.
  const running = inFlight.get(key);
  if (running) return running;
  const job = refreshCourseOnce(term, subject, number, subjects, key).finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, job);
  return job;
}

const LIVE_FACULTY_CAP = 12;
const facultyOffsets = new Map<string, number>();

/** Faculty responses belong to one CRN, even when several sections share a course. */
async function fillLiveInstructors(term: string, key: string, sections: CourseSection[]): Promise<void> {
  const missing = sections.filter((section) => section.instructors == null);
  // Rotate even when a lookup fails. An unreadable first batch must not
  // prevent later CRNs from ever being requested.
  const offset = facultyOffsets.get(key) ?? 0;
  const start = offset < missing.length ? offset : 0;
  const batch = missing.slice(start, start + LIVE_FACULTY_CAP);
  facultyOffsets.delete(key);
  if (start + batch.length < missing.length) {
    if (facultyOffsets.size >= 1000) facultyOffsets.delete(facultyOffsets.keys().next().value!);
    facultyOffsets.set(key, start + batch.length);
  }
  const previous = new Map(cache.get(key)?.value.sections.map((section) => [section.crn, section.instructors]));
  for (const section of missing) section.instructors = previous.get(section.crn) ?? null;
  await mapPool(batch, 4, async (section) => {
    try {
      const response = await bannerFetch(endpoint("searchResults/getFacultyMeetingTimes", { term, courseReferenceNumber: section.crn }), {}, 1);
      const result = await response.json() as { fmt?: BannerSection["meetingsFaculty"] };
      if (!Array.isArray(result.fmt)) return;
      const seen = new Set<string>();
      const instructors = result.fmt.flatMap((meeting) => meeting.faculty ?? []).flatMap((faculty) => {
        const instructor = facultyToInstructor(faculty);
        if (!instructor || seen.has(instructor.name)) return [];
        seen.add(instructor.name);
        return [instructor];
      });
      section.instructors = instructors.sort((a, b) => Number(b.primary) - Number(a.primary));
    } catch {
      // Unknown faculty should not prevent a seat refresh.
    }
  });
}

async function refreshCourseOnce(term: string, subject: string, number: string, subjects: Subject[], key: string): Promise<LiveCourse> {
  const cookie = await openSession(term);
  const raw = await searchSections(cookie, term, { subject, number });
  const stored = await loadBestCatalog(term).catch(() => null);
  const previous = new Map(stored?.sections.filter((s) => s.subject === subject && s.number === number).map((s) => [s.crn, s]));
  if (!raw.length && previous.size) throw new Error("Banner returned no sections for a previously offered course.");
  const sections = sectionsFromBanner(raw, previous);
  const lookup = subjectLookup(stored?.subjects.length ? stored.subjects : subjects);
  const stub = stubCourses(raw).courses[0];
  const patch: Partial<Course> = {};
  if (stub) {
    const known = stored?.courses.find((course) => course.subject === subject && course.number === number);
    const [detail] = await Promise.all([
      loadCourseDetailPatch(term, sections[0]!.crn, lookup, stub.specialTopics || !!known?.specialTopics).catch(() => null),
      fillLiveInstructors(term, key, sections),
    ]);
    // Section ranges take precedence over the generic catalog HTML.
    if (raw.some((row) => row.creditHourLow != null || row.creditHourHigh != null || row.creditHours != null)) {
      patch.minCredits = stub.minCredits;
      patch.maxCredits = stub.maxCredits;
      patch.defaultCredits = stub.defaultCredits;
    }
    if (detail) Object.assign(patch, detail);
  }
  for (const section of sections) {
    if (!needsRestrictions(section)) continue;
    const completed = restrictionMemo.get(restrictionKey(term, stored?.sectionsUpdatedAt, section));
    if (completed != null) {
      section.restrictions = completed;
      delete section.restrictionsPending;
    }
  }
  await loadSectionRestrictions(term, sections, stored?.sectionsUpdatedAt);
  const value = { sections, coursePatch: patch };
  if (sections.length && patch.detailsLoaded) cache.set(key, { at: Date.now(), value });
  return value;
}

export async function refreshWatched(term: string, courses: { subject: string; number: string }[]): Promise<CourseSection[]> {
  if (!courses.length) return [];
  const cookie = await openSession(term);
  const all: CourseSection[] = [];
  for (let i = 0; i < courses.length; i++) {
    if (i > 0) {
      await bannerFetch(endpoint("classSearch/resetDataForm"), { method: "POST", headers: { Cookie: cookie } });
    }
    const course = courses[i]!;
    const raw = await searchSections(cookie, term, course);
    all.push(...sectionsFromBanner(raw));
  }
  return all;
}
