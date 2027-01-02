/**
 * Keeps a chosen credit value on the matching degree-plan and schedule rows.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { bannerCodeForSeason } from "@/lib/degree-format";
import { sameKey, type CourseKey, type CourseSection } from "@/lib/models";
import type { DegreePlanCourse, DegreePlanTerm } from "@/lib/requirements";
import type { PlanCourse, UserData } from "@/lib/user";
import { applyChosenCredits, clampChosenCredits, courseCreditBounds, creditMark, refreshRowCredits, scheduleSelection, sectionCreditBounds, type CourseCredits } from "@/lib/variable-credits";

function scheduleMark(course: PlanCourse): string {
  return creditMark(course.key, course.pinnedCRN);
}

/** Set one degree-plan row and the matching schedule rows. Other copies are left alone. */
export function setDegreeRowCredits(
  data: UserData,
  planId: string,
  courseId: string,
  credits: number,
  sectionOf?: (crn: string, termCode: string) => CourseKey | null | undefined,
): UserData {
  const plan = data.degreePlans.find((item) => item.id === planId);
  if (!plan) return data;
  let term: DegreePlanTerm | null = null;
  let course: DegreePlanCourse | null = null;
  for (const item of plan.completed) if (item.id === courseId) course = item;
  for (const item of plan.terms) {
    const found = item.courses.find((row) => row.id === courseId);
    if (found) {
      term = item;
      course = found;
    }
  }
  if (!course) return data;
  const nextCredits = course.creditLow != null && course.creditHigh != null ? clampChosenCredits(credits, course.creditLow, course.creditHigh) : clampChosenCredits(credits, 0, 99);
  const degreePlans = data.degreePlans.map((item) => {
    if (item.id !== planId) return item;
    const write = (row: DegreePlanCourse) => (row.id === courseId ? { ...row, credits: nextCredits, creditsFromImport: undefined } : row);
    return {
      ...item,
      updatedAt: Date.now(),
      completed: item.completed.map(write),
      terms: item.terms.map((semester) => ({ ...semester, courses: semester.courses.map(write) })),
    };
  });
  if (!term || !course.key) return { ...data, degreePlans };
  const termCode = bannerCodeForSeason(term.season, term.year);
  const key = course.key;
  const mark = creditMark(key, course.crn);
  const at = term.courses.findIndex((row) => row.id === courseId);
  const occurrence = term.courses.slice(0, at).filter((row) => row.key && creditMark(row.key, row.crn) === mark).length;
  const plans = data.plans.map((schedule) => {
    if (schedule.termCode !== termCode) return schedule;
    const generated = term.courses.find((item) =>
      item.autofillScheduleId === schedule.id && item.key && sameKey(item.key, key),
    );
    // A saved schedule link identifies the attempt even before its CRN is known.
    // Another row with its own CRN is matched by course and CRN instead.
    const linked = generated?.id === courseId;
    if (generated && !linked && !course.crn?.trim()) return schedule;
    const index = linked
      ? schedule.courses.findIndex((row) => {
          if (!sameKey(row.key, key)) return false;
          if (row.pinnedCRN?.trim()) return scheduleMark(row) === mark;
          const selection = scheduleSelection(row, schedule, (crn) => sectionOf?.(crn, termCode));
          return selection.uniqueRow && selection.crn === (generated.crn?.trim() || undefined);
        })
      : schedule.courses.flatMap((row, i) => scheduleMark(row) === mark ? [i] : [])[occurrence];
    if (index == null || index < 0) return schedule;
    const courses = schedule.courses.map((row, rowIndex) =>
      rowIndex === index ? { ...row, credits: nextCredits, creditLow: course.creditLow, creditHigh: course.creditHigh } : row,
    );
    return { ...schedule, courses, updatedAt: Date.now() };
  });
  return { ...data, degreePlans, plans };
}

/** Set one schedule row and the matching degree-plan rows. Other copies are left alone. */
export function setScheduleRowCredits(data: UserData, scheduleId: string, courseIndex: number, credits: number, selectedCRN?: string): UserData {
  const schedule = data.plans.find((item) => item.id === scheduleId);
  const course = schedule?.courses[courseIndex];
  if (!schedule || !course) return data;
  const nextCredits = course.creditLow != null && course.creditHigh != null ? clampChosenCredits(credits, course.creditLow, course.creditHigh) : clampChosenCredits(credits, 0, 99);
  const plans = data.plans.map((item) => {
    if (item.id !== scheduleId) return item;
    const courses = item.courses.map((row, index) => (index === courseIndex ? { ...row, credits: nextCredits } : row));
    return { ...item, courses, updatedAt: Date.now() };
  });
  const mark = creditMark(course.key, course.pinnedCRN?.trim() || selectedCRN);
  const occurrence = schedule.courses.slice(0, courseIndex).filter((row) => scheduleMark(row) === mark).length;
  const degreePlans = data.degreePlans.map((plan) => {
    let changed = false;
    const terms = plan.terms.map((term) => {
      if (bannerCodeForSeason(term.season, term.year) !== schedule.termCode) return term;
      const same = term.courses.flatMap((row, index) => (row.key && creditMark(row.key, row.crn) === mark ? [index] : []));
      const generated = same.find((i) => term.courses[i]!.autofillScheduleId === schedule.id);
      const index = generated ?? same[occurrence];
      if (index == null) return term;
      changed = true;
      const courses = term.courses.map((row, rowIndex) =>
        rowIndex === index
          ? {
              ...row,
              credits: nextCredits,
              creditsFromImport: undefined,
              ...(course.creditLow != null && course.creditHigh != null ? { creditLow: course.creditLow, creditHigh: course.creditHigh } : {}),
            }
          : row,
      );
      return { ...term, courses };
    });
    return changed ? { ...plan, terms, updatedAt: Date.now() } : plan;
  });
  return { ...data, plans, degreePlans };
}

/** After a catalog refresh, clamp chosen credits for this term. Completed courses stay as recorded. */
export function refreshCreditsFromCatalog(
  data: UserData,
  termCode: string,
  courseOf: (key: CourseKey) => CourseCredits | null | undefined,
  sectionOf?: (crn: string) => Pick<CourseSection, "subject" | "number" | "creditLow" | "creditHigh" | "creditHours"> | null | undefined,
): UserData {
  function refresh<T extends { credits?: number; creditsFromImport?: boolean; creditLow?: number | null; creditHigh?: number | null }>(
    row: T,
    key: CourseKey,
    crn?: string | null,
  ): T {
    const section = crn?.trim() ? sectionOf?.(crn.trim()) : null;
    const sectionBounds = sectionCreditBounds(key, section);
    if (row.creditsFromImport) return refreshRowCredits(row, courseOf(key), sectionBounds);
    const bounds = sectionBounds ?? courseCreditBounds(courseOf(key));
    return bounds ? applyChosenCredits(row, bounds) : row;
  }

  const plans = data.plans.map((plan) => {
    if (plan.termCode !== termCode) return plan;
    return { ...plan, courses: plan.courses.map((course) => {
      const { crn } = scheduleSelection(course, plan, sectionOf);
      return refresh(course, course.key, crn);
    }) };
  });
  const degreePlans = data.degreePlans.map((plan) => ({
    ...plan,
    terms: plan.terms.map((term) => {
      if (bannerCodeForSeason(term.season, term.year) !== termCode) return term;
      return {
        ...term,
        courses: term.courses.map((course) => (course.key ? refresh(course, course.key, course.crn) : course)),
      };
    }),
  }));
  return { ...data, plans, degreePlans };
}
