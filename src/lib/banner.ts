/**
 * Banner HTML parsers and wire-format conversion.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Portions derived from SearchNEU (https://github.com/sandboxnu/searchneu):
 * packages/scraper/src/generate/steps/reqs.ts, courseNames.ts, marshall.ts,
 * and schemas/banner. © Sandbox at Northeastern University and the SearchNEU
 * contributors, AGPL-3.0. Modified 2026-10-13: ported from the Swift port back
 * to TypeScript for the web app.
 */

import { decodeEntities, plainText, tableRows } from "./html";
import { publishedInstructorEmail } from "./instructor-email";
import type { AttributeInfo, Campus, Course, CourseKey, CourseSection, Instructor, Meeting, Requisite, Subject, Term, TermCatalog } from "./models";
import { HONORS_ATTRIBUTE, compareCourseKeys, keyId, minutesFromHHMM, recomputePostreqs, reqAnd, reqCourse, simplifyRequisite } from "./models";
import { bannerCreditBounds } from "./variable-credits";

export interface SubjectLookup {
  code(name: string): string;
}

export function subjectLookup(subjects: { code: string; name: string }[]): SubjectLookup {
  const byName = new Map<string, string>();
  for (const s of subjects) {
    byName.set(s.name.toLowerCase(), s.code);
    byName.set(s.code.toLowerCase(), s.code);
  }
  return {
    code(name: string) {
      const trimmed = name.trim();
      const direct = byName.get(trimmed.toLowerCase());
      if (direct) return direct;
      const m = trimmed.match(/\s+-\s+[A-Z]{2,5}$/);
      if (m) {
        const base = trimmed.slice(0, trimmed.length - m[0].length).toLowerCase();
        const code = byName.get(base);
        if (code) return code;
      }
      return trimmed;
    },
  };
}

/** Null means confirmed empty. Undefined leaves an unreadable rule eligible for retry. */
export function parsePrerequisites(html: string, subjects: SubjectLookup): Requisite | null | undefined {
  const rows = tableRows(html, { requireComplete: true });
  if (!rows?.length) {
    if (rows && /basePreqTable/i.test(html)) return null;
    if (!html.trim() || /^(?:catalog pre-?requisites?\s+)?no prerequisites?(?: information)?(?: (?:is )?available)?[.]?$/i.test(plainText(html))) return null;
    return undefined;
  }

  // Each parenthesized group is a list of alternatives. AND extends the
  // current run, while OR starts a new one before any opening parentheses.
  type Group = { or: { and: Requisite[] }[] };
  const root: Group = { or: [] };
  const stack = [root];
  let current = root;

  for (const cells of rows) {
    const cell = (i: number) => (i < cells.length ? cells[i]!.trim() : "");
    if (cells.length < 6) return undefined;
    const connector = cell(0).toLowerCase();
    const opens = cell(1).replace(/\s/g, "");
    const closes = cell(8).replace(/\s/g, "");
    const testName = cell(2);
    const subjectName = cell(4);
    const number = cell(5);
    if (connector && connector !== "and" && connector !== "or") return undefined;
    if (/[^(]/.test(opens) || /[^)]/.test(closes)) return undefined;
    if (!!subjectName !== !!number || (cell(3) && !testName)) return undefined;
    // Banner also emits standalone opening and closing rows around groups.
    if (!testName && !subjectName && !opens && (!closes || connector)) return undefined;
    if (!connector && current.or.length && (testName || subjectName || opens)) return undefined;
    const add = (item: Requisite) => {
      const run = current.or.at(-1);
      if (run && connector === "and") run.and.push(item);
      else current.or.push({ and: [item] });
    };
    for (let i = 0; i < opens.length; i++) {
      const child: Group = { or: [] };
      add(child);
      stack.push(child);
      current = child;
    }
    if (testName) {
      const score = cell(3) ? Number(cell(3)) : NaN;
      add({ test: testName, ...(Number.isFinite(score) ? { score } : {}) });
    }
    // Swift models course completion only. Level and minimum grade are not leaves.
    if (subjectName && number) {
      add(reqCourse({ subject: subjects.code(subjectName), number }));
    }
    for (let i = 0; i < closes.length; i++) {
      if (stack.length === 1 || !current.or.length) return undefined;
      stack.pop();
      current = stack[stack.length - 1]!;
    }
  }
  if (stack.length !== 1) return undefined;
  return simplifyRequisite(root) ?? undefined;
}

/** As with prerequisites, an unreadable response cannot confirm a removal. */
export function parseCorequisites(html: string, subjects: SubjectLookup): Requisite | null | undefined {
  const rows = tableRows(html, { requireComplete: true });
  if (!rows?.length) {
    if (rows && /basePreqTable/i.test(html)) return null;
    if (!html.trim() || /^(?:catalog co-?requisites?\s+)?no co-?requisites?(?: information)?(?: (?:is )?available)?[.]?$/i.test(plainText(html))) return null;
    return undefined;
  }
  const items: Requisite[] = [];
  for (const cells of rows) {
    if (cells.length < 3) return undefined;
    const offset = cells.length === 3 ? 0 : 1;
    const subjectName = cells[offset];
    const number = cells[offset + 1];
    if (!subjectName || !number) return undefined;
    items.push(reqCourse({ subject: subjects.code(subjectName), number }));
  }
  if (items.length === 1) return items[0]!;
  return reqAnd(items);
}

export function parseDescription(html: string): string {
  const text = plainText(html);
  const lowered = text.toLowerCase();
  if (lowered.startsWith("no course description") || lowered.includes("no information available")) return "";
  return text;
}

export interface CatalogDetails {
  title?: string;
  college?: string;
  department?: string;
  minCredits?: number;
  maxCredits?: number;
}

export function creditRange(text: string): { low: number; high: number } | null {
  const numbers = [...text.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  if (!numbers.length || numbers[0] == null || Number.isNaN(numbers[0])) return null;
  const second = numbers.length > 1 ? numbers[1]! : numbers[0];
  return { low: Math.min(numbers[0], second), high: Math.max(numbers[0], second) };
}

export function expandCollegeName(s: string): string {
  let out = ` ${s} `;
  const replacements: [string, string][] = [
    [" Coll of ", " College of "],
    [" Col of ", " College of "],
    [" Coll ", " College "],
    [" Comp Sciences ", " Computer Sciences "],
    [" Hlth ", " Health "],
    [" Sci ", " Science "],
    [" Engr ", " Engineering "],
    [" Prof ", " Professional "],
    [" School Business ", " School of Business "],
    [" Soc Sci ", " Social Sciences "],
  ];
  for (const [from, to] of replacements) out = out.split(from).join(to);
  return out.trim();
}

export function parseCatalogDetails(html: string): CatalogDetails {
  const lines = plainText(html)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const value = (label: string): string | undefined => {
    const i = lines.findIndex((l) => l.startsWith(label));
    if (i < 0) return undefined;
    const inline = lines[i]!.slice(label.length).trim();
    if (inline) return inline;
    if (i + 1 >= lines.length || lines[i + 1]!.endsWith(":")) return undefined;
    return lines[i + 1];
  };
  const strip = (s?: string) => {
    if (!s) return undefined;
    const parts = s.split(" ");
    const last = parts[parts.length - 1];
    if (
      parts.length > 1 &&
      last &&
      last.length <= 4 &&
      last === last.toUpperCase() &&
      [...last].every((c) => /[A-Za-z0-9]/.test(c))
    ) {
      parts.pop();
    }
    return parts.join(" ");
  };
  const credits = value("Credit Hours:") ? creditRange(value("Credit Hours:")!) : null;
  return {
    title: value("Title:"),
    college: expandCollegeName(strip(value("College:")) ?? "") || undefined,
    department: expandCollegeName(strip(value("Department:")) ?? "") || undefined,
    minCredits: credits?.low,
    maxCredits: credits?.high,
  };
}

function isCourseNumber(text: string): boolean {
  return text.length >= 3 && text.length <= 5 && /^[0-9]/.test(text) && /^[A-Za-z0-9]+$/.test(text);
}

export function parseMutualExclusions(html: string, subjects: SubjectLookup): CourseKey[] {
  const text = plainText(html);
  if (text.toLowerCase().includes("no mutual exclusion")) return [];
  const keys: CourseKey[] = [];
  const add = (key: CourseKey) => {
    if (!keys.some((k) => k.subject === key.subject && k.number === key.number)) keys.push(key);
  };
  for (const cells of tableRows(html) ?? []) {
    const trimmed = cells.map((c) => c.trim());
    for (let i = 0; i < trimmed.length - 1; i++) {
      const a = trimmed[i]!;
      const b = trimmed[i + 1]!;
      if (/[A-Za-z]/.test(a) && !isCourseNumber(a) && isCourseNumber(b)) {
        add({ subject: subjects.code(a), number: b });
        break;
      }
    }
  }
  if (keys.length === 0) {
    for (const match of text.matchAll(/\b([A-Z]{2,6})\s?(\d{3,4}[A-Z]?)\b/g)) {
      add({ subject: match[1]!, number: match[2]! });
    }
  }
  return keys;
}

export interface CrossListedSection {
  crn: string;
  course: CourseKey;
  title: string;
  section: string;
}

export function parseCrossListed(html: string, subjects: SubjectLookup): CrossListedSection[] {
  const rows = tableRows(html);
  if (!rows) return [];
  const out: CrossListedSection[] = [];
  for (const cells of rows) {
    if (cells.length < 4) continue;
    const crn = cells[0]!.trim();
    const subject = cells[1]!.trim();
    const number = cells[2]!.trim();
    if (!crn || ![...crn].every((c) => c >= "0" && c <= "9") || !subject || !number) continue;
    out.push({
      crn,
      course: { subject: subjects.code(subject), number },
      title: cells[3]!.trim(),
      section: cells.length > 4 ? cells[4]!.trim() : "",
    });
  }
  return out;
}

export function catalogCodesContain(items: { code: string }[], course: CourseKey): boolean {
  const wanted = `${course.subject}${course.number}`.replace(/\s/g, "").toUpperCase();
  return items.some((item) => item.code.replace(/\s/g, "").toUpperCase() === wanted);
}

// MARK: - Wire format

export interface BannerSection {
  courseReferenceNumber: string;
  partOfTerm?: string | null;
  courseNumber: string;
  subject: string;
  sequenceNumber?: string | null;
  campusDescription?: string | null;
  scheduleTypeDescription?: string | null;
  courseTitle?: string | null;
  creditHours?: number | null;
  maximumEnrollment?: number | null;
  enrollment?: number | null;
  seatsAvailable?: number | null;
  waitCapacity?: number | null;
  waitCount?: number | null;
  waitAvailable?: number | null;
  crossList?: string | null;
  crossListCapacity?: number | null;
  crossListCount?: number | null;
  crossListAvailable?: number | null;
  creditHourHigh?: number | null;
  creditHourLow?: number | null;
  /** "TO" when the section has a credit range. The range itself is low and high. */
  creditHourIndicator?: string | null;
  meetingsFaculty?: {
    faculty?: { displayName?: string | null; emailAddress?: string | null; primaryIndicator?: boolean | null }[] | null;
    meetingTime?: BannerMeeting | null;
  }[] | null;
  sectionAttributes?: { code: string; description?: string | null }[] | null;
  instructionalMethodDescription?: string | null;
}

export interface BannerMeeting {
  beginTime?: string | null;
  endTime?: string | null;
  building?: string | null;
  buildingDescription?: string | null;
  room?: string | null;
  campus?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  meetingType?: string | null;
  meetingTypeDescription?: string | null;
  monday?: boolean | null;
  tuesday?: boolean | null;
  wednesday?: boolean | null;
  thursday?: boolean | null;
  friday?: boolean | null;
  saturday?: boolean | null;
  sunday?: boolean | null;
}

function blank(s?: string | null): string | undefined {
  const t = s?.trim();
  return t ? t : undefined;
}

export function bannerDateISO(banner: string): string | null {
  const parts = banner.split("/");
  if (parts.length !== 3) return null;
  const m = Number(parts[0]);
  const d = Number(parts[1]);
  const y = Number(parts[2]);
  if (!m || !d || !y) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function meetingFromBanner(mt: BannerMeeting): Meeting {
  const start = mt.beginTime != null && mt.beginTime !== "" ? minutesFromHHMM(Number(mt.beginTime)) : null;
  const end = mt.endTime != null && mt.endTime !== "" ? minutesFromHHMM(Number(mt.endTime)) : null;
  const roomRaw = mt.room?.trim();
  const room = roomRaw && roomRaw.toUpperCase() !== "ROOM" ? roomRaw : undefined;
  const kind = mt.meetingType === "FNEX" ? "Final Exam" : decodeEntities(mt.meetingTypeDescription ?? "Class");
  let days = 0;
  if (mt.sunday) days |= 1 << 0;
  if (mt.monday) days |= 1 << 1;
  if (mt.tuesday) days |= 1 << 2;
  if (mt.wednesday) days |= 1 << 3;
  if (mt.thursday) days |= 1 << 4;
  if (mt.friday) days |= 1 << 5;
  if (mt.saturday) days |= 1 << 6;
  return {
    days: days & 0x7f,
    start: Number.isFinite(start as number) ? start : null,
    end: Number.isFinite(end as number) ? end : null,
    buildingCode: blank(mt.building) ?? null,
    building: blank(mt.buildingDescription ? decodeEntities(mt.buildingDescription) : undefined) ?? null,
    room: room ?? null,
    campusCode: blank(mt.campus) ?? null,
    kind,
    startDate: mt.startDate ? bannerDateISO(mt.startDate) : null,
    endDate: mt.endDate ? bannerDateISO(mt.endDate) : null,
  };
}

// Fix dayMask misuse: I passed a bitmask not indices. Correct below in a helper.

function facultyToInstructor(f: {
  displayName?: string | null;
  emailAddress?: string | null;
  primaryIndicator?: boolean | null;
}): Instructor | null {
  const name = blank(f.displayName ? decodeEntities(decodeEntities(f.displayName)) : undefined);
  if (!name) return null;
  return { name, primary: f.primaryIndicator ?? false, email: publishedInstructorEmail(f.emailAddress ?? "") ?? null };
}

export function sectionsFromBanner(banner: BannerSection[], previous: Map<string, CourseSection> = new Map()): CourseSection[] {
  const crossLists = new Map<string, string[]>();
  for (const s of banner) {
    const x = blank(s.crossList);
    if (!x) continue;
    const list = crossLists.get(x) ?? [];
    list.push(s.courseReferenceNumber);
    crossLists.set(x, list);
  }
  return banner.map((s) => {
    const attributes = (s.sectionAttributes ?? []).map((a) => a.code);
    const honors = (s.sectionAttributes ?? []).some(
      (a) => a.code === HONORS_ATTRIBUTE || a.description?.trim() === "Honors",
    );
    const meetings = (s.meetingsFaculty ?? []).flatMap((m) => (m.meetingTime ? [meetingFromBanner(m.meetingTime)] : []));
    const bannerInstructors = (s.meetingsFaculty ?? [])
      .flatMap((m) => m.faculty ?? [])
      .map(facultyToInstructor)
      .filter((i): i is Instructor => i != null);
    const candidate = previous.get(s.courseReferenceNumber);
    const prior = candidate?.subject === s.subject && candidate.number === s.courseNumber ? candidate : undefined;
    const credits = bannerCreditBounds(s);
    const group = blank(s.crossList);
    const crossList = (group ? crossLists.get(group) ?? [] : []).filter((crn) => crn !== s.courseReferenceNumber);
    return {
      crn: s.courseReferenceNumber,
      subject: s.subject,
      number: s.courseNumber,
      title: decodeEntities(decodeEntities(s.courseTitle ?? "")),
      sectionNumber: s.sequenceNumber ?? "",
      partOfTerm: s.partOfTerm ?? "1",
      seatCapacity: s.crossListCapacity ?? s.maximumEnrollment ?? 0,
      seatsRemaining: s.crossListAvailable ?? s.seatsAvailable ?? 0,
      enrollment: s.crossListCount ?? s.enrollment ?? 0,
      waitlistCapacity: s.waitCapacity ?? 0,
      waitlistCount: s.waitCount ?? 0,
      waitlistRemaining: s.waitAvailable ?? 0,
      classType: decodeEntities(s.scheduleTypeDescription ?? "Lecture"),
      honors,
      campus: decodeEntities(s.campusDescription ?? ""),
      instructionMethod: s.instructionalMethodDescription ? decodeEntities(s.instructionalMethodDescription) : null,
      meetings,
      instructors: bannerInstructors.length === 0 ? (prior?.instructors ?? null) : bannerInstructors,
      crossListCRNs: crossList,
      attributes,
      description: prior?.description ?? null,
      prereqs: prior?.prereqs ?? null,
      prereqsLoaded: prior?.prereqsLoaded,
      coreqs: prior?.coreqs ?? null,
      creditLow: credits.low,
      creditHigh: credits.high,
      creditHours: credits.creditHours,
      restrictions: prior?.restrictions,
    };
  });
}

export function stubCourses(banner: BannerSection[]): { courses: Course[]; attributes: { code: string; name: string }[] } {
  const courses = new Map<string, Course>();
  const order: string[] = [];
  const attributes = new Map<string, string>();
  for (const s of banner) {
    const key = `${s.subject} ${s.courseNumber}`;
    const title = decodeEntities(decodeEntities(s.courseTitle ?? ""));
    const sectionAttributes = s.sectionAttributes ?? [];
    for (const a of sectionAttributes) {
      attributes.set(a.code, decodeEntities(a.description ?? a.code).trim());
    }
    const isTopics = sectionAttributes.some((a) => a.code === "TOPC");
    const existing = courses.get(key);
    if (existing) {
      const codes = new Set([...existing.attributes, ...sectionAttributes.map((a) => a.code).filter((c) => c !== HONORS_ATTRIBUTE)]);
      existing.attributes = [...codes].sort();
      const credits = bannerCreditBounds(s);
      existing.minCredits = Math.min(existing.minCredits, credits.low);
      existing.maxCredits = Math.max(existing.maxCredits, credits.high);
      if (existing.defaultCredits == null && credits.creditHours != null) existing.defaultCredits = credits.creditHours;
      if (!existing.specialTopics && isTopics) {
        existing.specialTopics = true;
        existing.title = "Special Topics";
      }
    } else {
      const special = title.toLowerCase().includes("special topics") || isTopics;
      const credits = bannerCreditBounds(s);
      courses.set(key, {
        subject: s.subject,
        number: s.courseNumber,
        title: special ? "Special Topics" : title,
        description: "",
        minCredits: credits.low,
        maxCredits: credits.high,
        defaultCredits: credits.creditHours,
        attributes: sectionAttributes.map((a) => a.code).filter((c) => c !== HONORS_ATTRIBUTE).sort(),
        postreqs: [],
        specialTopics: special,
        detailsLoaded: false,
      });
      order.push(key);
    }
  }
  return {
    courses: order.map((id) => courses.get(id)!),
    attributes: [...attributes.entries()].map(([code, name]) => ({ code, name })).sort((a, b) => a.code.localeCompare(b.code)),
  };
}

/**
 * Merges a fresh section scrape into an existing catalog.
 * Seats, times and locations come from `fresh`. Descriptions and requisites are kept,
 * or borrowed from `knowledge` (courses known from another term).
 * Port of `CatalogBuilder.merge`.
 */
export function mergeCatalog(options: {
  existing?: TermCatalog | null;
  fresh: BannerSection[];
  term: Term;
  subjects?: Subject[] | null;
  campuses?: Campus[] | null;
  attributes?: AttributeInfo[] | null;
  knowledge?: ReadonlyMap<string, Course>;
  now?: number;
}): TermCatalog {
  const now = options.now ?? Date.now() / 1000;
  const existing = options.existing?.term.code === options.term.code ? options.existing : null;
  const previousSections = new Map((existing?.sections ?? []).map((section) => [section.crn, section]));
  const previousCourses = new Map((existing?.courses ?? []).map((course) => [keyId(course), course]));
  const sections = sectionsFromBanner(options.fresh, previousSections);
  const { courses: stubs, attributes: freshAttributes } = stubCourses(options.fresh);
  const courses = stubs.map((stub) => {
    const id = keyId(stub);
    const known = previousCourses.get(id);
    if (known) {
      return {
        ...known,
        minCredits: stub.minCredits,
        maxCredits: stub.maxCredits,
        defaultCredits: stub.defaultCredits ?? known.defaultCredits,
        attributes: stub.attributes,
        specialTopics: known.specialTopics || stub.specialTopics,
      };
    }
    const borrowed = options.knowledge?.get(id);
    if (borrowed) {
      return {
        ...borrowed,
        minCredits: stub.minCredits,
        maxCredits: stub.maxCredits,
        defaultCredits: stub.defaultCredits ?? borrowed.defaultCredits,
        attributes: stub.attributes,
        specialTopics: borrowed.specialTopics || stub.specialTopics,
        postreqs: [],
      };
    }
    return stub;
  });
  const mergedAttributes = new Map((existing?.attributes ?? []).map((attribute) => [attribute.code, attribute]));
  for (const attribute of [...(options.attributes ?? []), ...freshAttributes]) mergedAttributes.set(attribute.code, attribute);
  const catalog: TermCatalog = {
    version: existing?.version ?? 1,
    term: options.term,
    generatedAt: existing?.generatedAt ?? now,
    sectionsUpdatedAt: now,
    courses: [...courses].sort((a, b) => compareCourseKeys(a, b)),
    sections: [...sections].sort((a, b) => compareCourseKeys(a, b) || a.sectionNumber.localeCompare(b.sectionNumber)),
    subjects: options.subjects ?? existing?.subjects ?? [],
    attributes: [...mergedAttributes.values()].sort((a, b) => a.code.localeCompare(b.code)),
    campuses: options.campuses ?? existing?.campuses ?? [],
  };
  recomputePostreqs(catalog);
  return catalog;
}
