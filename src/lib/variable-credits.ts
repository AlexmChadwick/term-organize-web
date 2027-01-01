/**
 * Chosen credits for variable-credit courses.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Banner reports a range (`creditHourLow`/`creditHourHigh`) and a `creditHours`
 * default. Use whole numbers where possible, otherwise offer the endpoints.
 */

import type { Course, CourseKey, CourseSection } from "@/lib/models";
import { keyId } from "@/lib/models";
import type { DegreePlanCourse } from "@/lib/requirements";
import type { PlanCourse } from "@/lib/user";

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
}): CreditBounds {
  const low = section.creditHourLow ?? section.creditHours ?? 0;
  const high = section.creditHourHigh ?? low;
  return { low, high, creditHours: section.creditHours ?? null };
}

/** Start from `creditHours` when it sits in the range, otherwise the low end. */
export function defaultChosenCredits(bounds: CreditBounds): number {
  const hours = bounds.creditHours;
  if (hours != null && hours >= bounds.low && hours <= bounds.high) return clampChosenCredits(hours, bounds.low, bounds.high);
  return clampChosenCredits(bounds.low, bounds.low, bounds.high);
}

/** Nearest whole number in range, or the closer endpoint if no whole number fits. */
export function clampChosenCredits(value: number, low: number, high: number): number {
  const least = Math.ceil(low);
  const most = Math.floor(high);
  const fallback = most < least ? low : least;
  if (!Number.isFinite(value)) return Number.isFinite(fallback) ? fallback : 0;
  if (most < least) return Math.abs(value - low) <= Math.abs(high - value) ? low : high;
  return Math.min(most, Math.max(least, Math.round(value)));
}

/** From a fractional value, Up goes to the next whole number and Down to the previous one.
 * A value outside the range moves to the nearest whole number inside it in the key's direction.
 * A step with no whole number that way keeps the value. */
export function stepChosenCredits(value: number, direction: 1 | -1, low: number, high: number): number {
  const target = Number.isInteger(value)
    ? value + direction
    : direction > 0
      ? Math.max(Math.floor(value) + 1, Math.ceil(low))
      : Math.min(Math.ceil(value) - 1, Math.floor(high));
  return target < Math.ceil(low) || target > Math.floor(high) ? value : target;
}

/** The value an arrow key saves from a fractional value, or null when no whole number in the range lies in the key's direction. */
export function arrowKeyCredits(value: number, key: string, low: number, high: number): number | null {
  if (Number.isInteger(value) || (key !== "ArrowUp" && key !== "ArrowDown")) return null;
  const next = stepChosenCredits(value, key === "ArrowUp" ? 1 : -1, low, high);
  return next === value ? null : next;
}

/** Endpoint choices for a range without a whole number, plus a saved value between them. */
export function endpointCreditOptions(credits: number, low: number, high: number): number[] {
  return credits > low && credits < high ? [low, credits, high] : [low, high];
}

/** The editor, credit targets and exports all use this choice without changing the saved value. */
export function scheduleCreditChoice(
  stored: number | null | undefined,
  course: Pick<Course, "minCredits" | "maxCredits" | "defaultCredits">,
  section?: Pick<CourseSection, "creditLow" | "creditHigh" | "creditHours"> | null,
) {
  const bounds = section && (section.creditLow != null || section.creditHigh != null || section.creditHours != null)
    ? bannerCreditBounds({ creditHourLow: section.creditLow, creditHourHigh: section.creditHigh, creditHours: section.creditHours })
    : { low: course.minCredits, high: course.maxCredits, creditHours: course.defaultCredits };
  const low = Math.min(bounds.low, bounds.high);
  const high = Math.max(bounds.low, bounds.high);
  const credits = stored != null && Number.isFinite(stored)
    ? clampChosenCredits(stored, low, high)
    : defaultChosenCredits({ low, high, creditHours: bounds.creditHours });
  return { low, high, credits };
}

export function creditsCaption(credits: number, low: number, high: number): string {
  return `Credits: ${credits} (${low} to ${high})`;
}

export function rowIsVariable(row: { creditLow?: number | null; creditHigh?: number | null }): boolean {
  return row.creditLow != null && row.creditHigh != null && isVariableCredit(row.creditLow, row.creditHigh);
}

/** A section can offer fractional credits even when the catalog range includes whole numbers. */
function clampSavedCredits(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/**
 * Keeps a chosen value and moves it into a new range.
 * A missing value takes the default. A fixed range drops the stepper fields.
 */
export function applyChosenCredits<T extends { credits?: number; creditLow?: number | null; creditHigh?: number | null }>(
  row: T,
  bounds: CreditBounds,
  options?: { fillMissing?: boolean },
): T {
  const credits = typeof row.credits === "number" && Number.isFinite(row.credits)
    ? clampSavedCredits(row.credits, bounds.low, bounds.high)
    : options?.fillMissing ? defaultChosenCredits(bounds) : row.credits;
  if (!isVariableCredit(bounds.low, bounds.high)) {
    return { ...row, credits, creditLow: undefined, creditHigh: undefined };
  }
  return { ...row, credits, creditLow: bounds.low, creditHigh: bounds.high };
}

export function importCreditWarning(row: DegreePlanCourse): string | null {
  const { credits, creditLow: low, creditHigh: high } = row;
  if (!row.creditsFromImport || low == null || high == null) return null;
  if (low === high ? credits === low : Number.isInteger(credits) && credits >= low && credits <= high) return null;
  const expected = low === high ? `${low} credits` : `whole credits from ${low} to ${high}`;
  return `Kept ${credits} imported credits. The catalog lists ${expected}. Review this row.`;
}

/** A refresh can update the range of a printed value, but only user choices are clamped. */
export function refreshRowCredits<T extends { credits?: number; creditsFromImport?: boolean; creditLow?: number | null; creditHigh?: number | null }>(
  row: T,
  course: { minCredits: number; maxCredits: number; defaultCredits?: number | null } | null | undefined,
): T {
  if (!course) return row;
  if (row.creditsFromImport) {
    return { ...row, creditLow: course.minCredits, creditHigh: course.maxCredits };
  }
  const variable = isVariableCredit(course.minCredits, course.maxCredits);
  if (!variable && !rowIsVariable(row)) return row;
  return applyChosenCredits(row, { low: course.minCredits, high: course.maxCredits, creditHours: course.defaultCredits }, { fillMissing: true });
}

export function creditMark(key: CourseKey, crn?: string | null): string {
  return crn ? `${keyId(key)}#${crn}` : keyId(key);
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
  return { ...course, credits: clampSavedCredits(credits, course.creditLow, course.creditHigh) };
}

export function migratePlanCourse(course: PlanCourse): PlanCourse {
  if (course.creditLow == null || course.creditHigh == null) return course;
  if (typeof course.credits === "number" && Number.isFinite(course.credits)) {
    return { ...course, credits: clampSavedCredits(course.credits, course.creditLow, course.creditHigh) };
  }
  return { ...course, credits: defaultChosenCredits({ low: course.creditLow, high: course.creditHigh, creditHours: null }) };
}
