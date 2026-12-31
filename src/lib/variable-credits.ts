/**
 * Chosen credits for variable-credit courses.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Banner reports a range (`creditHourLow`/`creditHourHigh`) and a `creditHours`
 * default. A row can use a whole number in the range or, if none fit, an endpoint.
 */

import type { Course, CourseKey, CourseSection } from "@/lib/models";
import { keyId, sameKey } from "@/lib/models";
import type { DegreePlanCourse } from "@/lib/requirements";
import type { PlanCourse, SchedulePlan } from "@/lib/user";

export interface CreditBounds {
  low: number;
  high: number;
  /** Banner `creditHours`. A default, not the range. */
  creditHours?: number | null;
}

export function isVariableCredit(low: number, high: number): boolean {
  return Number.isFinite(low) && Number.isFinite(high) && high !== low;
}

/** Low and high from one Banner section. A missing high means the section is fixed at low. */
export function bannerCreditBounds(section: {
  creditHourLow?: number | null;
  creditHourHigh?: number | null;
  creditHours?: number | null;
}): CreditBounds | null {
  if (section.creditHourLow == null && section.creditHourHigh == null && section.creditHours == null) return null;
  const low = section.creditHourLow ?? section.creditHours ?? 0;
  const high = section.creditHourHigh ?? low;
  return { low, high, creditHours: section.creditHours ?? null };
}

export type CourseCredits = Pick<Course, "minCredits" | "maxCredits" | "defaultCredits">;
type SectionCredits = Pick<CourseSection, "subject" | "number" | "creditLow" | "creditHigh" | "creditHours">;

export function courseCreditBounds(course?: CourseCredits | null): CreditBounds | null {
  if (course?.minCredits == null || course.maxCredits == null) return null;
  return { low: course.minCredits, high: course.maxCredits, creditHours: course.defaultCredits };
}

export function sectionCreditBounds(key: CourseKey, section?: SectionCredits | null): CreditBounds | null {
  if (!section || !sameKey(section, key)) return null;
  return bannerCreditBounds({
    creditHourLow: section.creditLow,
    creditHourHigh: section.creditHigh,
    creditHours: section.creditHours,
  });
}

type SavedRange = Pick<PlanCourse, "creditLow" | "creditHigh">;
type ScheduleCreditRow = SavedRange & { key: CourseKey; credits?: number | null; pinnedCRN?: string | null };
type SelectedSection = SectionCredits & { crn: string };

/** Infer a generated section only for a single row with one matching selection. */
export function scheduleSelection(
  row: PlanCourse,
  plan: Pick<SchedulePlan, "courses"> & Partial<Pick<SchedulePlan, "selectedCRNs">>,
  sectionOf?: (crn: string) => CourseKey | null | undefined,
) {
  const pin = row.pinnedCRN?.trim();
  const uniqueRow = plan.courses.filter((other) => sameKey(other.key, row.key)).length === 1;
  if (pin || !uniqueRow || !sectionOf) return { crn: pin || undefined, uniqueRow };
  const matches = plan.selectedCRNs?.filter((crn) => {
    const section = sectionOf(crn.trim());
    return section && sameKey(section, row.key);
  });
  return { crn: matches?.length === 1 ? matches[0]!.trim() : undefined, uniqueRow };
}

export function scheduleCreditBounds(row: ScheduleCreditRow, course?: CourseCredits | null, section?: SelectedSection | null) {
  const pin = row.pinnedCRN?.trim();
  const selected = !pin || pin === section?.crn ? sectionCreditBounds(row.key, section) : null;
  return selected ?? courseCreditBounds(course);
}

export function savedCreditBounds(row: SavedRange): CreditBounds | null {
  if (row.creditLow == null || row.creditHigh == null) return null;
  return { low: row.creditLow, high: row.creditHigh };
}

/** Resolve a schedule choice without turning the current default into a saved edit. */
export function scheduleCredits(
  row: ScheduleCreditRow,
  course?: CourseCredits | null,
  section?: SelectedSection | null,
): number | undefined {
  const bounds = scheduleCreditBounds(row, course, section);
  if (bounds) return row.credits == null ? defaultChosenCredits(bounds) : clampChosenCredits(row.credits, bounds.low, bounds.high);
  if (row.credits != null || !course) return row.credits ?? undefined;
  const saved = savedCreditBounds(row);
  return saved ? defaultChosenCredits(saved) : 4;
}

/** The survey and generator count each resolved choice to the nearest whole credit. */
export function generatorCredits(row: ScheduleCreditRow, course?: CourseCredits | null, section?: SelectedSection | null): number {
  const chosen = scheduleCredits(row, course, section);
  return chosen != null && Number.isFinite(chosen) ? Math.round(chosen) : 0;
}

/** `creditHours` when it sits in the range, otherwise the low end. Whole numbers. */
export function defaultChosenCredits(bounds: CreditBounds): number {
  const low = Math.min(bounds.low, bounds.high);
  const high = Math.max(bounds.low, bounds.high);
  const hours = bounds.creditHours;
  return clampChosenCredits(hours != null && hours >= low && hours <= high ? hours : low, low, high);
}

/** Use the nearest endpoint when the span contains no whole number. */
export function creditChoices(low: number, high: number) {
  const lower = Math.min(low, high);
  const upper = Math.max(low, high);
  const first = Math.ceil(lower);
  const last = Math.floor(upper);
  return first <= last
    ? { min: first, max: last, step: 1 }
    : { min: lower, max: upper, step: upper - lower || 1 };
}

export function clampChosenCredits(value: number, low: number, high: number): number {
  const { min, max, step } = creditChoices(low, high);
  if (!Number.isFinite(value)) return Number.isFinite(min) ? min : 0;
  if (step !== 1) return Math.abs(value - min) <= Math.abs(max - value) ? min : max;
  if (min === max) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function creditsCaption(credits: number, low: number, high: number, creditsFromImport = false): string {
  const chosen = creditsFromImport ? credits : clampChosenCredits(credits, low, high);
  return `Credits: ${chosen} (${Math.min(low, high)} to ${Math.max(low, high)})`;
}

export function rowIsVariable(row: { creditLow?: number | null; creditHigh?: number | null }): boolean {
  return row.creditLow != null && row.creditHigh != null && isVariableCredit(row.creditLow, row.creditHigh);
}

/** Clamp explicit choices and keep the stepper fields only for variable ranges. */
export function applyChosenCredits<T extends { credits?: number; creditLow?: number | null; creditHigh?: number | null }>(
  row: T,
  bounds: CreditBounds,
  options?: { fillMissing?: boolean },
): T {
  const variable = isVariableCredit(bounds.low, bounds.high);
  const had = typeof row.credits === "number" && Number.isFinite(row.credits);
  if (!variable) {
    const fixed = clampChosenCredits(bounds.low, bounds.low, bounds.high);
    const credits = had ? clampChosenCredits(row.credits as number, bounds.low, bounds.high) : options?.fillMissing ? fixed : row.credits;
    return { ...row, credits, creditLow: undefined, creditHigh: undefined };
  }
  const credits = had ? clampChosenCredits(row.credits as number, bounds.low, bounds.high) : options?.fillMissing ? defaultChosenCredits(bounds) : row.credits;
  return { ...row, credits, creditLow: bounds.low, creditHigh: bounds.high };
}

export function importCreditWarning(row: DegreePlanCourse): string | null {
  const { credits, creditLow: low, creditHigh: high } = row;
  if (!row.creditsFromImport || low == null || high == null) return null;
  if (credits === clampChosenCredits(credits, low, high)) return null;
  const { min, max, step } = creditChoices(low, high);
  const expected = min === max ? `${min} credits` : step === 1 ? `whole credits from ${min} to ${max}` : `${min} or ${max} credits`;
  return `Kept ${credits} imported credits. The catalog lists ${expected}. Review this row.`;
}

/** A refresh can update the range of a printed value, but only user choices are clamped. */
export function refreshRowCredits<T extends { credits?: number; creditsFromImport?: boolean; creditLow?: number | null; creditHigh?: number | null }>(
  row: T,
  course: { minCredits: number | null; maxCredits: number | null; defaultCredits?: number | null } | null | undefined,
): T {
  if (!course || course.minCredits == null || course.maxCredits == null) return row;
  if (row.creditsFromImport) {
    return { ...row, creditLow: course.minCredits, creditHigh: course.maxCredits };
  }
  const variable = isVariableCredit(course.minCredits, course.maxCredits);
  if (!variable && !rowIsVariable(row)) return row;
  return applyChosenCredits(row, { low: course.minCredits, high: course.maxCredits, creditHours: course.defaultCredits }, { fillMissing: true });
}

export function creditMark(key: CourseKey, crn?: string | null): string {
  const pin = crn?.trim();
  return pin ? `${keyId(key)}#${pin}` : keyId(key);
}

/** Pair rows with the same course number and CRN, in order. Unmatched rows stay unmatched. */
export function pairCreditRows<T, U>(left: readonly T[], right: readonly U[], leftMark: (item: T) => string | null, rightMark: (item: U) => string | null): [number, number][] {
  const pools = new Map<string, number[]>();
  right.forEach((item, index) => {
    const mark = rightMark(item);
    if (!mark) return;
    const list = pools.get(mark) ?? [];
    list.push(index);
    pools.set(mark, list);
  });
  const pairs: [number, number][] = [];
  left.forEach((item, index) => {
    const mark = leftMark(item);
    if (!mark) return;
    const match = pools.get(mark)?.shift();
    if (match != null) pairs.push([index, match]);
  });
  return pairs;
}

function degreeMark(course: DegreePlanCourse): string | null {
  return course.key ? creditMark(course.key, course.crn) : null;
}

function scheduleMark(course: PlanCourse): string {
  return creditMark(course.key, course.pinnedCRN);
}

/** Copy chosen credits from each degree row onto the matching schedule row. */
export function pushCreditsToSchedule(degreeCourses: readonly DegreePlanCourse[], scheduleCourses: PlanCourse[]): PlanCourse[] {
  const next = scheduleCourses.map((course) => ({ ...course }));
  for (const [from, to] of pairCreditRows(degreeCourses, next, degreeMark, scheduleMark)) {
    const source = degreeCourses[from]!;
    next[to] = {
      ...next[to]!,
      credits: source.credits,
      creditLow: source.creditLow,
      creditHigh: source.creditHigh,
    };
  }
  return next;
}

/** Copy chosen credits from each schedule row onto the matching degree row. */
export function pushCreditsToDegree(degreeCourses: DegreePlanCourse[], scheduleCourses: readonly PlanCourse[]): DegreePlanCourse[] {
  const next = degreeCourses.map((course) => ({ ...course }));
  for (const [to, from] of pairCreditRows(next, scheduleCourses, degreeMark, scheduleMark)) {
    const source = scheduleCourses[from]!;
    if (typeof source.credits !== "number") continue;
    next[to] = {
      ...next[to]!,
      credits: source.credits,
      creditsFromImport: undefined,
      ...(source.creditLow != null && source.creditHigh != null ? { creditLow: source.creditLow, creditHigh: source.creditHigh } : {}),
    };
  }
  return next;
}

export function migrateDegreeCourse(course: DegreePlanCourse): DegreePlanCourse {
  const credits = Number.isFinite(course.credits) ? course.credits : 4;
  if (course.creditsFromImport || course.creditLow == null || course.creditHigh == null) return { ...course, credits };
  return { ...course, credits: clampChosenCredits(credits, course.creditLow, course.creditHigh) };
}

export function migratePlanCourse(course: PlanCourse): PlanCourse {
  if (course.creditLow == null || course.creditHigh == null) return course;
  if (typeof course.credits === "number" && Number.isFinite(course.credits)) {
    return { ...course, credits: clampChosenCredits(course.credits, course.creditLow, course.creditHigh) };
  }
  return course;
}
