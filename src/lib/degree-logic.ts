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
import { compareCourseKeys, courseKeyOf, creditsLabel, keyId, parseCourseKey, referencedCourses, sameKey, termApproximateWindow, termCalendarYear, termSeason } from "./models";
import type { DegreePlan, DegreePlanCourse, DegreePlanTerm, PlanSeason } from "./requirements";
import { PLAN_SEASON_SHORT, seasonStartMonth, termSortKey } from "./requirements";
import type { SchedulePlan } from "./user";
import { newId } from "./user";
import { applyChosenCredits, courseCreditBounds, creditMark, defaultChosenCredits, savedCreditBounds, scheduleSelection, sectionCreditBounds } from "./variable-credits";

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

/** `4 credits` or `1 to 4 credits`. Null when the catalog entry doesn't say. */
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
  if ("or" in requisite && requisite.or.length > 0) return Math.min(...requisite.or.map((item) => missingCountNode(item, covered)));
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
  const taken = coursesBefore(plan, termIndex);
  const counting = planEquivalences(plan, equivalences);
  const listed = catalog?.course(key);
  if (crn && catalog) {
    const section = catalog.sectionByCRN(crn);
    if (section && section.prereqs !== undefined) return statusOf(section.prereqs, taken, counting);
  }
  if (listed?.detailsLoaded) {
    return statusOf(listed.prereqs, taken, counting);
  }
  if (lookup) {
    const known = lookup(key, crn);
    if (known !== undefined) return statusOf(known, taken, counting);
  }
  return { kind: "unknown" };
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

/**
 * Course numbers that do not count separately.
 * A pair warns when it has no CRN, or the same CRN, and neither title contains “topic”.
 * Different manual CRNs, or a title containing “topic”, do not warn. Every row still counts.
 */
export function duplicateKeys(plan: DegreePlan): Set<string> {
  const rows = planCourseRows(plan).filter((course): course is DegreePlanCourse & { key: CourseKey } => course.key != null);
  const warned = new Set<string>();
  for (let index = 0; index < rows.length; index += 1) {
    for (let earlier = 0; earlier < index; earlier += 1) {
      const left = rows[index]!;
      const right = rows[earlier]!;
      if (!sameKey(left.key, right.key) || entriesCountSeparately(left, right)) continue;
      warned.add(keyId(left.key));
    }
  }
  return warned;
}

/** Number repeated course codes and unkeyed labels in plan order, starting with the second copy. */
export function courseCopyLabel(plan: DegreePlan, course: DegreePlanCourse): string {
  const label = course.key ? keyId(course.key) : course.label;
  const copies = planCourseRows(plan).filter((item) => course.key
    ? item.key && sameKey(item.key, course.key)
    : !item.key && item.label === label);
  const index = copies.findIndex((item) => item.id === course.id);
  return index > 0 ? `${label} (${index + 1})` : label;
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
  if (!course.key || !duplicateKeys(plan).has(keyId(course.key))) return null;
  const key = course.key;
  const named = (term: DegreePlanTerm) => `${PLAN_SEASON_SHORT[term.season]} ${term.year}`;
  const holds = (courses: readonly DegreePlanCourse[]) => courses.some((item) => item.id !== course.id && item.key != null && sameKey(item.key, key));
  if (plan.completed.some((item) => item.id === course.id)) {
    const planned = plan.terms.filter((term) => holds(term.courses));
    return planned.length > 0
      ? `Also planned in ${planned.map(named).join(", ")}. Each copy still counts.`
      : "Listed more than once in completed courses. Each copy still counts.";
  }
  if (holds(plan.completed)) return "Already in your completed courses. Each copy still counts.";
  const ownTerm = plan.terms.find((term) => term.courses.some((item) => item.id === course.id));
  if (ownTerm && holds(ownTerm.courses)) return `Listed more than once in ${termName ?? named(ownTerm)}. Each copy still counts.`;
  const others = plan.terms.filter((term) => term !== ownTerm && holds(term.courses));
  if (others.length > 0) return `Also planned in ${others.map(named).join(", ")}. Each copy still counts.`;
  return null;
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

export type AutofillCatalog = Pick<CatalogIndex, "coursesByKey" | "sectionsByCRN">;
type IndexForTerm = (code: string) => AutofillCatalog | null | undefined;

/** Only current and upcoming primary schedules can contribute to a degree plan. */
export function eligibleForAutofill(plan: SchedulePlan): boolean {
  if (!plan.isPrimary || !plan.courses.length) return false;
  const window = termApproximateWindow(plan.termCode);
  return window != null && Date.now() <= window.end;
}

export function newDegreePlanDraft(
  name: string,
  source: DegreePlan | null,
  schedulePlans: SchedulePlan[],
  indexForTerm: IndexForTerm,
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
  addScheduleCourses(draft, schedulePlans, indexForTerm);
  return draft;
}

/** Update a draft in place so existing row IDs (including petition targets) survive autofill. */
export function addScheduleCourses(draft: DegreePlan, schedulePlans: SchedulePlan[], indexForTerm: IndexForTerm): void {
  const eligible = schedulePlans.filter(eligibleForAutofill);
  if (!eligible.length) return;
  for (const plan of eligible) {
    const index = indexForTerm(plan.termCode);
    const banner: Term = { code: plan.termCode, bannerDescription: "" };
    const season = planSeasonFromTerm(banner);
    const year = termCalendarYear(plan.termCode);
    let termPosition = draft.terms.findIndex((t) => t.season === season && t.year === year);
    if (termPosition < 0) {
      draft.terms.push({ id: newId(), season, year, courses: [] });
      termPosition = draft.terms.length - 1;
    }
    const courses = draft.terms[termPosition]!.courses;
    // A retake belongs in this semester. Never turn a zero-hour attempt into earned credit.
    const unmatched = [...courses, ...draft.completed.filter((item) => item.credits > 0)];
    // Pins already belong to a known row, even without the catalog.
    const unresolved = new Set(index ? [] : plan.selectedCRNs.map((crn) => crn.trim()).filter(Boolean));
    for (const { pinnedCRN } of plan.courses) {
      if (pinnedCRN) unresolved.delete(pinnedCRN.trim());
    }
    for (const row of plan.courses) {
      const { crn: pin, uniqueRow } = scheduleSelection(row, plan, (crn) => index?.sectionsByCRN.get(crn));
      const uniqueUnpinned = uniqueRow && !row.pinnedCRN?.trim();
      // Generated CRNs can change or be unavailable. Match the source before consuming
      // an unrelated attempt with the same course number and no CRN.
      const source = uniqueRow ? courses.find((item) =>
        item.autofillScheduleId === plan.id && item.key && sameKey(item.key, row.key),
      ) : undefined;
      const previous = source?.crn?.trim();
      if (!pin && source && previous && unresolved.has(previous)) {
        // Preserve the last resolved section. Fixed hours beat an offline course choice.
        const bounds = savedCreditBounds(source);
        if (bounds && row.credits != null) {
          Object.assign(source, applyChosenCredits({ credits: row.credits }, bounds), { creditsFromImport: undefined });
        }
        continue;
      }
      // Wait for the catalog to distinguish a repeat from an existing attempt.
      if (!source && uniqueUnpinned && unresolved.size && unmatched.some((item) =>
        item.key && sameKey(item.key, row.key),
      )) continue;
      const mark = creditMark(row.key, pin);
      const match = source ? unmatched.indexOf(source) : unmatched.findIndex((item) => item.key && creditMark(item.key, item.crn) === mark);
      const matched = match < 0 ? undefined : unmatched.splice(match, 1)[0];
      const changedSection = source && previous !== pin;
      if (uniqueUnpinned && matched && courses.includes(matched)) matched.autofillScheduleId = plan.id;
      // A pinned row identifies its section by CRN, so the generated link no longer applies.
      else if (row.pinnedCRN?.trim() && matched?.autofillScheduleId === plan.id) matched.autofillScheduleId = undefined;
      if (matched && row.credits == null && !changedSection) continue;
      const course = index?.coursesByKey.get(keyId(row.key));
      const section = pin ? index?.sectionsByCRN.get(pin) : null;
      const bounds = sectionCreditBounds(row.key, section) ?? courseCreditBounds(course)
        ?? savedCreditBounds(row) ?? (matched && !changedSection ? savedCreditBounds(matched) : null);
      const choice = bounds
        ? applyChosenCredits({ credits: row.credits ?? defaultChosenCredits(bounds) }, bounds)
        : { credits: row.credits ?? 4, creditLow: undefined, creditHigh: undefined };
      if (matched) {
        if (changedSection) matched.crn = pin;
        Object.assign(matched, choice, { creditsFromImport: undefined });
        continue;
      }
      courses.push({
        id: newId(),
        key: row.key,
        label: keyId(row.key),
        title: (course?.title ?? keyId(row.key)).slice(0, 30),
        ...(uniqueUnpinned ? { autofillScheduleId: plan.id } : {}),
        ...choice,
        ...(pin ? { crn: pin } : {}),
      });
    }
  }
  draft.terms.sort((a, b) => termSortKey(a) - termSortKey(b));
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
