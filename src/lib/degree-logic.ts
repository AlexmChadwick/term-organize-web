/**
 * Prerequisite checks, duplicates, and schedule autofill for degree plans.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Web port of Logic/DegreePlan/DegreePlanLogic.swift.
 */

import type { CatalogIndex } from "./catalog-index";
import { CourseEquivalences } from "./equivalences";
import type { CourseKey, Requisite, Term } from "./models";
import { compareCourseKeys, courseKeyOf, creditsLabel, keyId, parseCourseKey, referencedCourses, sameKey, termCalendarYear, termSeason } from "./models";
import type { DegreePlan, DegreePlanCourse, DegreePlanTerm, PlanSeason } from "./requirements";
import { PLAN_SEASON_SHORT, seasonStartMonth, termSortKey } from "./requirements";
import type { SchedulePlan } from "./user";
import { newId } from "./user";

export type PrerequisiteStatus = { kind: "met" } | { kind: "missing"; text: string } | { kind: "unknown" };

export function countsSeparately(a: Pick<DegreePlanCourse, "title" | "credits">, b: Pick<DegreePlanCourse, "title" | "credits">): boolean {
  if (a.credits <= 0 || b.credits <= 0) return false;
  const first = normalizeTitle(a.title);
  const second = normalizeTitle(b.title);
  if (first && second && first !== second) return true;
  return first.includes("topic") || second.includes("topic");
}

/** Distinct manual CRNs count separately. Without them, the title rule stands, and the same CRN does not. */
export function entriesCountSeparately(
  a: Pick<DegreePlanCourse, "title" | "credits" | "crn">,
  b: Pick<DegreePlanCourse, "title" | "credits" | "crn">,
): boolean {
  if (a.crn && b.crn) return a.crn !== b.crn;
  return countsSeparately(a, b);
}

function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]/g, "");
}

export function coursesBefore(plan: DegreePlan, termIndex: number): Set<string> {
  const keys = new Set<string>();
  for (const course of plan.completed) if (course.key) keys.add(keyId(course.key));
  for (const term of plan.terms.slice(0, Math.max(0, termIndex))) {
    for (const course of term.courses) if (course.key) keys.add(keyId(course.key));
  }
  return keys;
}

export function planEquivalences(plan: DegreePlan, extra?: CourseEquivalences): CourseEquivalences {
  const declared = CourseEquivalences.fromPairs(plan.courseEquivalences.map((e) => [e.course, e.countsAs]));
  return extra ? extra.merging(declared) : declared;
}

/** Drops the course itself and repeats, then sorts. Port of `CourseInfo.init` equivalents. */
export function normalizeEquivalents(course: CourseKey, equivalents: readonly CourseKey[]): CourseKey[] {
  const seen = new Set<string>();
  const unique: CourseKey[] = [];
  for (const item of equivalents) {
    if (sameKey(item, course)) continue;
    const id = keyId(item);
    if (seen.has(id)) continue;
    seen.add(id);
    unique.push(item);
  }
  return unique.sort(compareCourseKeys);
}

/** `4 credits` or `1–4 credits`. Null when the catalog entry doesn't say. */
export function courseInfoCreditsLabel(min?: number | null, max?: number | null): string | null {
  const low = min ?? max;
  if (low == null) return null;
  return creditsLabel(low, max ?? low);
}

export function missingCount(requisite: Requisite, taken: Set<string>, equivalences = CourseEquivalences.none()): number {
  return missingCountNode(requisite, equivalences.expanding(taken));
}

/** Courses a requisite names that were covered by a different equivalent that was taken. */
export function coveringEquivalents(requisite: Requisite, taken: Set<string>, equivalences: CourseEquivalences): Record<string, CourseKey> {
  const covering: Record<string, CourseKey> = {};
  for (const course of referencedCourses(requisite)) {
    if (taken.has(keyId(course))) continue;
    const equivalent = equivalences.satisfier(course, taken);
    if (equivalent) covering[keyId(course)] = equivalent;
  }
  return covering;
}

export function unmetSummary(requisite: Requisite, takenIds: Set<string>, equivalences = CourseEquivalences.none()): string | null {
  return unmet(requisite, equivalences.expanding(takenIds));
}

function unmet(requisite: Requisite, covered: Set<string>): string | null {
  if ("s" in requisite && "n" in requisite) {
    const id = `${requisite.s} ${requisite.n}`;
    return covered.has(id) ? null : id;
  }
  if ("test" in requisite) return null;
  if ("and" in requisite) {
    const parts = unique(requisite.and.flatMap((item) => {
      const text = unmet(item, covered);
      return text ? [text] : [];
    }));
    if (parts.length <= 1) return parts[0] ?? null;
    if (parts.length <= 3) return parts.map(parenthesizedIfCompound).join(" and ");
    return `${parts.slice(0, 2).map(parenthesizedIfCompound).join(", ")} and ${parts.length - 2} more`;
  }
  if ("or" in requisite) {
    if (requisite.or.some((item) => unmet(item, covered) == null)) return null;
    const courses = requisite.or.flatMap((item) => ("s" in item && "n" in item ? [`${item.s} ${item.n}`] : []));
    if (courses.length === requisite.or.length) {
      const names = unique(courses);
      return names.length <= 3 ? names.join(" or ") : `${names[0]}, ${names[1]} or ${names.length - 2} others`;
    }
    let best = requisite.or[0];
    let bestCount = Infinity;
    for (const item of requisite.or) {
      const n = missingCountNode(item, covered);
      if (n < bestCount) {
        best = item;
        bestCount = n;
      }
    }
    if (!best) return null;
    const text = unmet(best, covered);
    if (!text) return null;
    return `${parenthesizedIfCompound(text)} or another option`;
  }
  return null;
}

function missingCountNode(requisite: Requisite, covered: Set<string>): number {
  if ("s" in requisite && "n" in requisite) return covered.has(`${requisite.s} ${requisite.n}`) ? 0 : 1;
  if ("test" in requisite) return 0;
  if ("and" in requisite) return requisite.and.reduce((s, item) => s + missingCountNode(item, covered), 0);
  if ("or" in requisite) return Math.min(...requisite.or.map((item) => missingCountNode(item, covered)));
  return 0;
}

function parenthesizedIfCompound(text: string): string {
  return text.includes(" or ") || text.includes(" and ") || text.endsWith(" more") ? `(${text})` : text;
}

function unique(texts: string[]): string[] {
  const seen = new Set<string>();
  return texts.filter((t) => {
    if (seen.has(t)) return false;
    seen.add(t);
    return true;
  });
}

export function prerequisiteStatus(
  key: CourseKey,
  termIndex: number,
  plan: DegreePlan,
  catalog: CatalogIndex | null,
  lookup?: (key: CourseKey, crn?: string | null) => Requisite | null | undefined,
  equivalences = CourseEquivalences.none(),
  crn?: string | null,
): PrerequisiteStatus {
  const counting = planEquivalences(plan, equivalences);
  return checkPrerequisite(key, crn, counting.expanding(coursesBefore(plan, termIndex)), catalog, lookup);
}

/** Each semester sees completed courses and earlier terms, never its peers. */
export function planPrerequisites(
  plan: DegreePlan,
  catalog: CatalogIndex | null,
  lookup?: (key: CourseKey, crn?: string | null) => Requisite | null | undefined,
  equivalences = CourseEquivalences.none(),
): Map<string, PrerequisiteStatus> {
  const counting = planEquivalences(plan, equivalences);
  const covered = counting.expanding(coursesBefore(plan, 0));
  const statuses = new Map<string, PrerequisiteStatus>();
  for (const term of plan.terms) {
    for (const row of term.courses) {
      if (row.key) statuses.set(row.id, checkPrerequisite(row.key, row.crn, covered, catalog, lookup));
    }
    for (const { key } of term.courses) {
      if (!key || covered.has(keyId(key))) continue;
      for (const equivalent of counting.groupOf(key)) covered.add(keyId(equivalent));
    }
  }
  return statuses;
}

function checkPrerequisite(
  key: CourseKey,
  crn: string | null | undefined,
  covered: Set<string>,
  catalog: CatalogIndex | null,
  lookup?: (key: CourseKey, crn?: string | null) => Requisite | null | undefined,
): PrerequisiteStatus {
  const section = crn ? catalog?.sectionByCRN(crn) : null;
  const listed = catalog?.course(key);
  const requisite = section?.prereqs !== undefined
    ? section.prereqs
    : listed?.detailsLoaded ? listed.prereqs ?? null : lookup?.(key, crn);
  if (requisite === undefined) return { kind: "unknown" };
  const missing = requisite && unmet(requisite, covered);
  return missing ? { kind: "missing", text: missing } : { kind: "met" };
}

export function statusOf(requisite: Requisite | null | undefined, taken: Set<string>, equivalences = CourseEquivalences.none()): PrerequisiteStatus {
  if (!requisite) return { kind: "met" };
  const missing = unmetSummary(requisite, taken, equivalences);
  return missing ? { kind: "missing", text: missing } : { kind: "met" };
}

/** Completed rows, then each semester, in plan order. */
export function planCourseRows(plan: DegreePlan): DegreePlanCourse[] {
  return [...plan.completed, ...plan.terms.flatMap((term) => term.courses)];
}

/** The pairwise entriesCountSeparately rules, grouped by course number. */
function hasDuplicate(rows: DegreePlanCourse[]): boolean {
  if (rows.length < 2) return false;
  const pins = new Set<string>();
  const titles = new Set<string>();
  const unpinned: DegreePlanCourse[] = [];
  for (const row of rows) {
    if (!row.crn) {
      unpinned.push(row);
      continue;
    }
    if (pins.has(row.crn)) return true;
    pins.add(row.crn);
    const title = normalizeTitle(row.title);
    if (!title.includes("topic")) titles.add(title);
  }
  // Two distinct pins always count separately. Every other pair uses
  // credits and titles, with a blank title matching any non-topic title.
  if (unpinned.length && rows.some((row) => row.credits <= 0)) return true;
  for (const row of unpinned) {
    const title = normalizeTitle(row.title);
    if (title.includes("topic")) continue;
    if (titles.has(title) || titles.has("") || (!title && titles.size > 0)) return true;
    titles.add(title);
  }
  return false;
}

/** Collect copy numbers and warning locations once for the entire editor. */
export function planRowIndex(plan: DegreePlan) {
  const groups = new Map<string, DegreePlanCourse[]>();
  const labels = new Map<string, string>();
  const unkeyedCounts = new Map<string, number>();
  const duplicates = new Set<string>();
  const locations = new Map<string, DegreePlanTerm | null>();
  const terms = new Map<string, Map<DegreePlanTerm | null, number>>();
  function add(row: DegreePlanCourse, term: DegreePlanTerm | null) {
    if (!row.key) {
      const count = (unkeyedCounts.get(row.label) ?? 0) + 1;
      unkeyedCounts.set(row.label, count);
      labels.set(row.id, count === 1 ? row.label : `${row.label} (${count})`);
      return;
    }
    const id = keyId(row.key);
    const rows = groups.get(id) ?? [];
    rows.push(row);
    groups.set(id, rows);
    labels.set(row.id, rows.length === 1 ? id : `${id} (${rows.length})`);
    locations.set(row.id, term);
    const counts = terms.get(id) ?? new Map<DegreePlanTerm | null, number>();
    counts.set(term, (counts.get(term) ?? 0) + 1);
    terms.set(id, counts);
  }
  for (const row of plan.completed) add(row, null);
  for (const term of plan.terms) for (const row of term.courses) add(row, term);
  for (const [id, rows] of groups) if (hasDuplicate(rows)) duplicates.add(id);

  function note(row: DegreePlanCourse, termName?: string): string | null {
    if (!row.key || !duplicates.has(keyId(row.key))) return null;
    const counts = terms.get(keyId(row.key))!;
    const own = locations.get(row.id);
    const named = (term: DegreePlanTerm) => `${PLAN_SEASON_SHORT[term.season]} ${term.year}`;
    if (own && counts.has(null)) return "Already in your completed courses. Each copy still counts.";
    if (own && counts.get(own)! > 1) return `Listed more than once in ${termName ?? named(own)}. Each copy still counts.`;
    const others = [...counts.keys()].flatMap((term) => term && term !== own ? [named(term)] : []);
    if (others.length) return `Also planned in ${others.join(", ")}. Each copy still counts.`;
    return "Listed more than once in completed courses. Each copy still counts.";
  }
  return { duplicates, labels, note };
}

export function duplicateKeys(plan: DegreePlan): Set<string> {
  return planRowIndex(plan).duplicates;
}

/** Number repeated course codes and unkeyed labels in plan order, starting with the second copy. */
export function courseCopyLabel(plan: DegreePlan, course: DegreePlanCourse): string {
  return planRowIndex(plan).labels.get(course.id) ?? (course.key ? keyId(course.key) : course.label);
}

/** Plan header. `count` is the number of course numbers that appear more than once. */
export function duplicatePlanNote(count: number): string {
  const courses = count === 1 ? "course appears" : "courses appear";
  return `${count} ${courses} more than once in this plan. Each copy still counts.`;
}

/** Shown when a course number is added somewhere it already exists. */
export function duplicateAddNote(term: string): string {
  return `Already in ${term}. Adding it again keeps both copies.`;
}

/**
 * The non-blocking warning for one duplicated row, or null when the row is not
 * duplicated. Every copy of a duplicated course number gets its own note:
 * completed-vs-completed, completed-vs-planned, and planned-vs-planned all warn.
 * `termName` names the semester a planned row sits in (e.g. "Fall 2026").
 */
export function duplicateRowNote(plan: DegreePlan, course: DegreePlanCourse, termName?: string): string | null {
  return planRowIndex(plan).note(course, termName);
}

/** Removes exactly one row by id, leaving sibling copies of the same course number in place. */
export function removePlanCourseRow(plan: DegreePlan, courseId: string): DegreePlan {
  return {
    ...plan,
    completed: plan.completed.filter((item) => item.id !== courseId),
    terms: plan.terms.map((term) => ({ ...term, courses: term.courses.filter((item) => item.id !== courseId) })),
  };
}

/**
 * Builds the row for a typed draft like "CS 4973". The catalog title is kept when
 * the course is listed, so a second copy of a topics course keeps its own title
 * and the "topic" duplicate exemption still applies.
 */
export function planCourseFromDraft(
  draft: string,
  lookup: (key: CourseKey) => { title: string; credits: number; creditLow?: number | null; creditHigh?: number | null } | null,
): DegreePlanCourse {
  const key = parseCourseKey(draft);
  const choice = key ? lookup(key) : null;
  const fallback = key ? keyId(key) : draft.trim();
  return {
    id: newId(),
    key,
    label: fallback,
    title: choice?.title ?? fallback,
    credits: choice?.credits ?? 4,
    ...(choice?.creditLow != null && choice?.creditHigh != null ? { creditLow: choice.creditLow, creditHigh: choice.creditHigh } : {}),
  };
}

/** Where this course number already sits, preferring the list the new row is joining. */
export function duplicateAddPlace(plan: DegreePlan, key: CourseKey, where: "completed" | number): string | null {
  const named = (term: DegreePlanTerm) => `${PLAN_SEASON_SHORT[term.season]} ${term.year}`;
  const holds = (courses: DegreePlanCourse[]) => courses.some((course) => course.key && sameKey(course.key, key));
  if (typeof where === "number") {
    const term = plan.terms[where];
    if (term && holds(term.courses)) return named(term);
  } else if (holds(plan.completed)) {
    return "completed courses";
  }
  if (holds(plan.completed)) return "completed courses";
  for (const term of plan.terms) if (holds(term.courses)) return named(term);
  return null;
}

export function planTermMatches(term: DegreePlanTerm, banner: Term): boolean {
  if (termCalendarYear(banner.code) !== term.year) return false;
  const season = termSeason(banner.code);
  switch (term.season) {
    case "fall":
      return season === "fall";
    case "spring":
      return season === "spring";
    case "winter":
      return season === "winter";
    case "summerA":
      return season === "summer1" || season === "summerFull";
    case "summerB":
      return season === "summer2" || season === "summerFull";
    case "summerFull":
      return season === "summerFull" || season === "summer1" || season === "summer2";
  }
}

function planSeasonFromTerm(banner: Term): PlanSeason {
  switch (termSeason(banner.code)) {
    case "fall":
      return "fall";
    case "winter":
      return "winter";
    case "spring":
      return "spring";
    case "summer1":
      return "summerA";
    case "summer2":
      return "summerB";
    default:
      return "summerFull";
  }
}

export function monthIndexOfTerm(term: Term): number {
  const season = planSeasonFromTerm(term);
  return termCalendarYear(term.code) * 12 + seasonStartMonth(season) - 1;
}

export interface AutofillSuggestion {
  id: string;
  planName: string;
  semester?: string;
  title: string;
  detail: string;
  isExactTerm: boolean;
  courses: CourseKey[];
  /** Parallel to `courses` when a copied entry has a manual CRN. */
  crns?: (string | null)[];
  unavailable: CourseKey[];
  source: { type: "degree"; planId: string; termId: string } | { type: "schedule"; planId: string };
}

export function scheduleSuggestions(options: {
  term: Term;
  degreePlans: DegreePlan[];
  schedulePlans: SchedulePlan[];
  excludingPlanID?: string;
  alreadyInPlan?: Set<string>;
  index?: CatalogIndex | null;
}): AutofillSuggestion[] {
  const { term, index } = options;
  const already = options.alreadyInPlan ?? new Set<string>();
  const target = monthIndexOfTerm(term);
  const exact: AutofillSuggestion[] = [];
  const closest: AutofillSuggestion[] = [];
  const split = (entries: { key: CourseKey; crn: string | null }[]) => {
    if (!index || index.catalog.term.code !== term.code) return { offered: entries, unavailable: [] as { key: CourseKey; crn: string | null }[] };
    const offered: { key: CourseKey; crn: string | null }[] = [];
    const unavailable: { key: CourseKey; crn: string | null }[] = [];
    for (const entry of entries) {
      if (index.sectionsOf(entry.key).length === 0) unavailable.push(entry);
      else offered.push(entry);
    }
    return { offered, unavailable };
  };
  const plans = [...options.degreePlans].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || b.updatedAt - a.updatedAt);
  for (const plan of plans) {
    const candidates = plan.terms.flatMap((planTerm) => {
      const entries = planTerm.courses.flatMap((c) => {
        if (!c.key) return [];
        if (!c.crn && already.has(keyId(c.key))) return [];
        return [{ key: c.key, crn: c.crn ?? null }];
      });
      if (!entries.length) return [];
      const month = planTerm.year * 12 + seasonStartMonth(planTerm.season) - 1;
      return [{ planTerm, entries, distance: Math.abs(month - target) }];
    });
    if (!candidates.length) continue;
    candidates.sort((a, b) => a.distance - b.distance || termSortKey(b.planTerm) - termSortKey(a.planTerm));
    const best = candidates[0]!;
    const parts = split(best.entries);
    if (!parts.offered.length && !parts.unavailable.length) continue;
    const isExact = planTermMatches(best.planTerm, term);
    const short = `${
      { winter: "Winter", spring: "Spring", summerA: "Summer A", summerFull: "Summer", summerB: "Summer B", fall: "Fall" }[best.planTerm.season]
    } ${best.planTerm.year}`;
    const suggestion: AutofillSuggestion = {
      id: `degree-${plan.id}-${best.planTerm.id}`,
      planName: plan.name,
      semester: short,
      title: `From “${plan.name}” · ${short}`,
      detail: isExact ? "Your plan for this term" : best.distance === 0 ? "Planned for this time" : "Closest semester you planned",
      isExactTerm: isExact,
      courses: parts.offered.map((entry) => entry.key),
      crns: parts.offered.map((entry) => entry.crn),
      unavailable: parts.unavailable.map((entry) => entry.key),
      source: { type: "degree", planId: plan.id, termId: best.planTerm.id },
    };
    if (isExact) exact.push(suggestion);
    else closest.push(suggestion);
  }
  const copies: AutofillSuggestion[] = options.schedulePlans
    .filter((p) => p.termCode === term.code && p.id !== options.excludingPlanID && p.courses.length)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 2)
    .flatMap((plan) => {
      const entries = plan.courses.flatMap((course) => {
        if (!course.pinnedCRN && already.has(keyId(course.key))) return [];
        return [{ key: course.key, crn: course.pinnedCRN ?? null }];
      });
      if (!entries.length) return [];
      return [
        {
          id: `schedule-${plan.id}`,
          planName: plan.name,
          title: `Copy “${plan.name}”`,
          detail: plan.isPrimary ? "Your schedule for this term" : "Another schedule for this term",
          isExactTerm: true,
          courses: entries.map((entry) => entry.key),
          crns: entries.map((entry) => entry.crn),
          unavailable: [],
          source: { type: "schedule" as const, planId: plan.id },
        },
      ];
    });
  return [...exact, ...copies, ...closest];
}

export function newDegreePlanDraft(
  name: string,
  source: DegreePlan | null,
  schedulePlans: SchedulePlan[],
  courseLookup: (term: string, key: CourseKey) => { title: string; credits: number; creditLow?: number | null; creditHigh?: number | null } | null,
): DegreePlan {
  const now = Date.now();
  const draft: DegreePlan = {
    id: newId(),
    name,
    completed: [],
    terms: [],
    isPrimary: false,
    createdAt: now,
    updatedAt: now,
    substitutions: [],
    courseEquivalences: [],
  };
  if (source) {
    draft.program = source.program;
    draft.studentName = source.studentName;
    draft.studentID = source.studentID;
    draft.catalogYear = source.catalogYear;
    draft.catalogProgramPath = source.catalogProgramPath;
    draft.catalogProgramTitle = source.catalogProgramTitle;
    draft.concentrationID = source.concentrationID;
    draft.substitutions = source.substitutions.map((s) => ({ ...s, id: newId() }));
    draft.courseEquivalences = source.courseEquivalences.map((e) => ({ ...e, id: newId() }));
    draft.completed = source.completed.map((c) => ({ ...c, id: newId() }));
    draft.terms = source.terms.map((term) => ({ ...term, id: newId(), courses: term.courses.map((c) => ({ ...c, id: newId() })) }));
  }
  for (const plan of schedulePlans) {
    if (!plan.isPrimary || !plan.courses.length) continue;
    const banner: Term = { code: plan.termCode, bannerDescription: "" };
    const season = planSeasonFromTerm(banner);
    const year = termCalendarYear(plan.termCode);
    let termPosition = draft.terms.findIndex((t) => t.season === season && t.year === year);
    if (termPosition < 0) {
      draft.terms.push({ id: newId(), season, year, courses: [] });
      termPosition = draft.terms.length - 1;
    }
    const unmatched = new Map<string, number>();
    for (const course of draft.terms[termPosition]!.courses) {
      if (!course.key) continue;
      const mark = course.crn ? `${keyId(course.key)}#${course.crn}` : keyId(course.key);
      unmatched.set(mark, (unmatched.get(mark) ?? 0) + 1);
    }
    for (const planCourse of plan.courses) {
      const pin = planCourse.pinnedCRN ?? null;
      const mark = pin ? `${keyId(planCourse.key)}#${pin}` : keyId(planCourse.key);
      const left = unmatched.get(mark) ?? 0;
      if (left > 0) {
        unmatched.set(mark, left - 1);
        continue;
      }
      const course = courseLookup(plan.termCode, planCourse.key);
      const creditLow = planCourse.creditLow ?? course?.creditLow;
      const creditHigh = planCourse.creditHigh ?? course?.creditHigh;
      draft.terms[termPosition]!.courses.push({
        id: newId(),
        key: planCourse.key,
        label: keyId(planCourse.key),
        title: (course?.title ?? keyId(planCourse.key)).slice(0, 30),
        credits: planCourse.credits ?? course?.credits ?? 4,
        ...(creditLow != null && creditHigh != null && creditLow !== creditHigh ? { creditLow, creditHigh } : {}),
        ...(pin ? { crn: pin } : {}),
      });
    }
  }
  draft.terms.sort((a, b) => termSortKey(a) - termSortKey(b));
  return draft;
}

export function nextSemesters(plan: DegreePlan, count = 4, now = new Date()): DegreePlanTerm[] {
  const order: PlanSeason[] = ["spring", "summerA", "summerB", "fall"];
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "numeric" })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  let year = Number(parts.year);
  const month = Number(parts.month);
  let seasonIndex = month < 5 ? 0 : month < 7 ? 1 : month < 9 ? 2 : 3;
  const last = plan.terms[plan.terms.length - 1];
  if (last) {
    const i = order.indexOf(last.season);
    if (i >= 0) {
      year = last.year;
      seasonIndex = i + 1;
    }
  }
  const existing = new Set(plan.terms.map((t) => `${t.season}-${t.year}`));
  const result: DegreePlanTerm[] = [];
  while (result.length < count) {
    if (seasonIndex >= order.length) {
      seasonIndex = 0;
      year += 1;
    }
    const season = order[seasonIndex]!;
    if (!existing.has(`${season}-${year}`)) result.push({ id: newId(), season, year, courses: [] });
    seasonIndex += 1;
  }
  return result;
}

export function termCreditTotal(courses: { credits: number }[]): number {
  return courses.reduce((s, c) => s + c.credits, 0);
}

export { courseKeyOf };
