/**
 * Chosen credits for variable-credit courses.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Banner reports a range (`creditHourLow`/`creditHourHigh`) and a `creditHours`
 * default. Each row offers whole numbers in the range, or the two endpoints
 * when the range contains no whole number.
 */

import type { CourseKey } from "@/lib/models";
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

export function orderedCreditBounds(a: number, b: number) {
  return { low: Math.min(a, b), high: Math.max(a, b) };
}

/** Low and high from one Banner section. A missing high means the section is fixed at low. */
export function bannerCreditBounds(section: {
  creditHourLow?: number | null;
  creditHourHigh?: number | null;
  creditHours?: number | null;
}): CreditBounds {
  const low = section.creditHourLow ?? section.creditHours ?? 0;
  const high = section.creditHourHigh ?? low;
  return { ...orderedCreditBounds(low, high), creditHours: section.creditHours ?? null };
}

/** Clamp the in-range Banner default or the lower bound to an available choice. */
export function defaultChosenCredits(bounds: CreditBounds): number {
  const hours = bounds.creditHours;
  const { low, high } = orderedCreditBounds(bounds.low, bounds.high);
  return clampChosenCredits(hours != null && hours >= low && hours <= high ? hours : low, low, high);
}

/** Swift CreditSpan.clamp uses the nearer endpoint if there is no whole number. */
export function clampChosenCredits(value: number, low: number, high: number): number {
  if (!Number.isFinite(low) || !Number.isFinite(high)) return 0;
  const { low: lower, high: upper } = orderedCreditBounds(low, high);
  const least = Math.ceil(lower);
  const most = Math.floor(upper);
  if (!Number.isFinite(value)) value = lower;
  if (most < least) return Math.abs(value - lower) <= Math.abs(upper - value) ? lower : upper;
  return Math.min(most, Math.max(least, Math.round(value)));
}

export function creditsCaption(credits: number, a: number, b: number): string {
  const { low, high } = orderedCreditBounds(a, b);
  return `Credits: ${credits} (${low} to ${high})`;
}

export function rowIsVariable(row: { creditLow?: number | null; creditHigh?: number | null }): boolean {
  return row.creditLow != null && row.creditHigh != null && isVariableCredit(row.creditLow, row.creditHigh);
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
  const variable = isVariableCredit(bounds.low, bounds.high);
  const had = typeof row.credits === "number" && Number.isFinite(row.credits);
  if (!variable) {
    const fixed = clampChosenCredits(bounds.low, bounds.low, bounds.high);
    const credits = had ? clampChosenCredits(row.credits as number, bounds.low, bounds.high) : options?.fillMissing ? fixed : row.credits;
    return { ...row, credits, creditLow: undefined, creditHigh: undefined };
  }
  const credits = had ? clampChosenCredits(row.credits as number, bounds.low, bounds.high) : options?.fillMissing ? defaultChosenCredits(bounds) : row.credits;
  const { low, high } = orderedCreditBounds(bounds.low, bounds.high);
  return { ...row, credits, creditLow: low, creditHigh: high };
}

export function importCreditWarning(row: DegreePlanCourse): string | null {
  const { credits, creditLow, creditHigh } = row;
  if (!row.creditsFromImport || creditLow == null || creditHigh == null) return null;
  const { low, high } = orderedCreditBounds(creditLow, creditHigh);
  if (credits === clampChosenCredits(credits, low, high)) return null;
  const expected = low === high ? `${low} credits`
    : Math.ceil(low) > Math.floor(high) ? `${low} or ${high} credits`
    : `whole credits from ${low} to ${high}`;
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
  return applyChosenCredits({ ...course, credits }, { low: course.creditLow, high: course.creditHigh });
}

export function migratePlanCourse(course: PlanCourse): PlanCourse {
  if (course.creditLow == null || course.creditHigh == null) return course;
  return applyChosenCredits(course, { low: course.creditLow, high: course.creditHigh }, { fillMissing: true });
}
