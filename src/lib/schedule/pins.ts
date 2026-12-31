/**
 * A chosen section is the term plus the CRN. Course number is not an identity:
 * special topics share a number, and a pin must not be swapped for another section.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { CatalogIndex } from "@/lib/catalog-index";
import type { CourseKey, CourseSection } from "@/lib/models";
import { keyId, sameKey } from "@/lib/models";
import type { PlanCourse, SchedulePlan } from "@/lib/user";
import { nextColorIndex } from "@/lib/user";
import { scheduleCreditChoice } from "@/lib/variable-credits";

export function sectionIdentity(termCode: string, crn: string): string {
  return `${termCode}:${crn}`;
}

/** A second copy of a course number is allowed only when every copy has its own CRN. */
export function canPlacePlanCourse(courses: readonly PlanCourse[], key: CourseKey, pinnedCRN?: string | null): boolean {
  const same = courses.filter((course) => sameKey(course.key, key));
  if (same.length === 0) return true;
  if (!pinnedCRN) return false;
  return same.every((course) => course.pinnedCRN != null && course.pinnedCRN !== pinnedCRN);
}

export function placePlanCourse(
  plan: SchedulePlan,
  key: CourseKey,
  pinnedCRN?: string | null,
  chosen?: { credits: number; creditLow?: number | null; creditHigh?: number | null },
): SchedulePlan {
  if (!canPlacePlanCourse(plan.courses, key, pinnedCRN)) return plan;
  const course: PlanCourse = {
    key,
    isRequired: true,
    excludedCRNs: [],
    colorIndex: nextColorIndex(plan),
    ...(pinnedCRN ? { pinnedCRN } : {}),
    ...(chosen ? { credits: chosen.credits, creditLow: chosen.creditLow, creditHigh: chosen.creditHigh } : {}),
  };
  const selectedCRNs = pinnedCRN && !plan.selectedCRNs.includes(pinnedCRN) ? [...plan.selectedCRNs, pinnedCRN] : plan.selectedCRNs;
  return { ...plan, courses: [...plan.courses, course], selectedCRNs };
}

/** Each row has one primary section and can also have a selected lab or recitation. */
export function sectionComponent(section: Pick<CourseSection, "classType">) {
  switch (section.classType.trim().toLowerCase()) {
    case "lab":
    case "laboratory":
      return "lab";
    case "recitation":
    case "discussion":
    case "recitation/discussion":
      return "recitation";
    default:
      return "primary";
  }
}

/** Use the same active section for the editor, exports and preference survey.
 * A generated selection affects this week without pinning the next search. */
export function resolvePlanSections(
  plan: Pick<SchedulePlan, "courses" | "selectedCRNs">,
  index: Pick<CatalogIndex, "sectionByCRN" | "course"> | null,
) {
  const bySection = new Map<string, CourseSection>();
  if (index) {
    for (const crn of plan.selectedCRNs) {
      const section = index.sectionByCRN(crn);
      if (section) bySection.set(crn, section);
    }
  }
  // Only an explicit, matching pin can claim a reserved CRN, even if its
  // new course appears before the row that originally pinned it.
  const reserved = new Set<string>();
  const reassignedPins: { key: CourseKey; section: CourseSection }[] = [];
  for (const { key, pinnedCRN } of plan.courses) {
    if (!pinnedCRN) continue;
    reserved.add(pinnedCRN);
    const section = index?.sectionByCRN(pinnedCRN);
    if (section && !sameKey(section, key)) reassignedPins.push({ key, section });
  }
  const claimed = new Set<string>();
  const rows = plan.courses.map((planCourse) => {
    const hasSibling = plan.courses.some((course) => course !== planCourse && sameKey(course.key, planCourse.key));
    const pin = planCourse.pinnedCRN ? index?.sectionByCRN(planCourse.pinnedCRN) : undefined;
    const pinnedSection = pin && sameKey(pin, planCourse.key) ? pin : undefined;
    const selected: CourseSection[] = [];
    if (pinnedSection && bySection.has(pinnedSection.crn) && !claimed.has(pinnedSection.crn)) {
      selected.push(pinnedSection);
      claimed.add(pinnedSection.crn);
    }
    // A saved lab can accompany a lecture. Another lecture needs its own row.
    if (!hasSibling || !selected.length) {
      for (const section of bySection.values()) {
        if (reserved.has(section.crn) || claimed.has(section.crn) || !sameKey(section, planCourse.key)) continue;
        const component = sectionComponent(section);
        if (selected.some((other) => sectionComponent(other) === component)) continue;
        // The primary section leads the picker and exports, even when the lab is pinned.
        if (component === "primary") selected.unshift(section);
        else selected.push(section);
        claimed.add(section.crn);
      }
    }
    const course = index?.course(planCourse.key) ?? null;
    const primary = selected.find((section) => sectionComponent(section) === "primary");
    const creditChoice = course ? scheduleCreditChoice(planCourse.credits, course, primary ?? pinnedSection ?? selected[0]) : null;
    return { planCourse, course, selected, pinnedSection, creditChoice };
  });
  const unclaimed = index == null ? [] : plan.selectedCRNs.filter((crn) => !claimed.has(crn));
  return {
    rows,
    reassignedPins,
    unlistedCRNs: unclaimed.filter((crn) => !bySection.has(crn)),
    orphanedCRNs: unclaimed.filter((crn) => bySection.has(crn)),
  };
}

/** An imported stale pin can have the same CRN as another course's valid pin. */
function otherPins(plan: SchedulePlan, courseIndex: number) {
  return new Set(plan.courses.flatMap((course, index) =>
    index !== courseIndex && course.pinnedCRN ? [course.pinnedCRN] : [],
  ));
}

/**
 * Points one plan entry at a CRN. Clearing the only entry unlocks it. A second
 * entry of the same number cannot be unlocked, and a CRN already used by
 * another entry is refused.
 */
export function selectSectionOnPlan(
  plan: SchedulePlan,
  courseIndex: number,
  crn: string,
  sectionsOfCourse: readonly Pick<CourseSection, "crn" | "classType">[],
): SchedulePlan {
  const current = plan.courses[courseIndex];
  if (!current) return plan;
  const protectedPins = otherPins(plan, courseIndex);
  const siblingPins = new Set(
    plan.courses.flatMap((course, index) => (index !== courseIndex && course.pinnedCRN && sameKey(course.key, current.key) ? [course.pinnedCRN] : [])),
  );
  if (!crn) {
    if (siblingPins.size > 0) return plan;
    const drop = new Set<string>(sectionsOfCourse.map((section) => section.crn));
    if (current.pinnedCRN) drop.add(current.pinnedCRN);
    const courses = plan.courses.map((course, index) => (index === courseIndex ? { ...course, pinnedCRN: undefined } : course));
    return { ...plan, courses, selectedCRNs: plan.selectedCRNs.filter((id) => protectedPins.has(id) || !drop.has(id)) };
  }
  if (siblingPins.has(crn)) return plan;
  const choice = sectionsOfCourse.find((section) => section.crn === crn);
  if (!choice) return plan;
  const component = sectionComponent(choice);
  const owned = new Set(sectionsOfCourse.filter((section) => sectionComponent(section) === component).map((section) => section.crn));
  if (current.pinnedCRN && !sectionsOfCourse.some((section) => section.crn === current.pinnedCRN)) owned.add(current.pinnedCRN);
  const selectedCRNs = plan.selectedCRNs.filter((id) => protectedPins.has(id) || !owned.has(id));
  if (!selectedCRNs.includes(crn)) selectedCRNs.push(crn);
  const courses = plan.courses.map((course, index) => {
    if (index === courseIndex) return { ...course, pinnedCRN: crn };
    // The picker for the new course explicitly confirms a reassigned CRN.
    if (course.pinnedCRN === crn) {
      return { ...course, pinnedCRN: undefined };
    }
    return course;
  });
  return { ...plan, courses, selectedCRNs };
}

/** "Use this section": pin the open entry, or add another entry when the CRN is new. */
export function pinSectionOnPlan(plan: SchedulePlan, key: CourseKey, crn: string, sectionsOfCourse: readonly CourseSection[]): SchedulePlan {
  const same = plan.courses.filter((course) => sameKey(course.key, key));
  if (same.some((course) => course.pinnedCRN === crn)) return plan;
  if (same.length === 1 && !same[0]!.pinnedCRN) {
    const index = plan.courses.indexOf(same[0]!);
    return selectSectionOnPlan(plan, index, crn, sectionsOfCourse);
  }
  const placed = placePlanCourse(plan, key, crn);
  if (placed === plan) return plan;
  const courses = placed.courses.map((course) =>
    course.pinnedCRN === crn && !sameKey(course.key, key) ? { ...course, pinnedCRN: undefined } : course,
  );
  return { ...placed, courses };
}

export function removePlanEntry(
  plan: SchedulePlan,
  courseIndex: number,
  sectionsOfCourse: readonly Pick<CourseSection, "crn">[] = [],
): SchedulePlan {
  const entry = plan.courses[courseIndex];
  if (!entry) return plan;
  const protectedPins = otherPins(plan, courseIndex);
  const drop = new Set<string>();
  if (entry.pinnedCRN && !protectedPins.has(entry.pinnedCRN)) drop.add(entry.pinnedCRN);
  if (!plan.courses.some((course, index) => index !== courseIndex && sameKey(course.key, entry.key))) {
    for (const section of sectionsOfCourse) {
      if (!protectedPins.has(section.crn) && (!entry.pinnedCRN || plan.selectedCRNs.includes(section.crn))) drop.add(section.crn);
    }
  }
  return {
    ...plan,
    courses: plan.courses.filter((_, index) => index !== courseIndex),
    selectedCRNs: plan.selectedCRNs.filter((crn) => !drop.has(crn)),
    favoriteCombinations: plan.favoriteCombinations.filter((combo) => !combo.some((crn) => drop.has(crn))),
  };
}

/**
 * Older plans stored a manual choice only in `selectedCRNs`. Attach each of
 * those CRNs to its own entry once, then leave later generated choices unpinned.
 */
export function ensureManualPins(
  plan: SchedulePlan,
  sectionByCrn: (crn: string) => Pick<CourseSection, "subject" | "number"> | null | undefined,
): SchedulePlan {
  if (plan.manualPinsMigrated) return plan;
  const courses = plan.courses.map((course) => ({ ...course }));
  const used = new Set<number>();
  for (const crn of plan.selectedCRNs) {
    const section = sectionByCrn(crn);
    if (!section) continue;
    const key = { subject: section.subject, number: section.number };
    if (courses.some((course) => course.pinnedCRN === crn)) continue;
    const open = courses.findIndex((course, index) => !used.has(index) && !course.pinnedCRN && sameKey(course.key, key));
    if (open >= 0) {
      courses[open] = { ...courses[open]!, pinnedCRN: crn };
      used.add(open);
      continue;
    }
    if (!canPlacePlanCourse(courses, key, crn)) continue;
    courses.push({
      key,
      isRequired: true,
      excludedCRNs: [],
      colorIndex: nextColorIndex({ ...plan, courses }),
      pinnedCRN: crn,
    });
  }
  return { ...plan, courses, manualPinsMigrated: true };
}

/** Keep manual pins and use generated CRNs for unpinned rows. */
export function applyGeneratedCRNs(
  plan: SchedulePlan,
  generated: readonly string[],
  sectionByCrn: (crn: string) => CourseSection | null | undefined,
): SchedulePlan {
  const locks = plan.courses.flatMap((course) => (course.pinnedCRN ? [course.pinnedCRN] : []));
  const unlocked = plan.courses.filter((course) => !course.pinnedCRN);
  const selected = new Set(locks);
  const taken = new Map<string, number>();
  for (const crn of generated) {
    if (selected.has(crn)) continue;
    const section = sectionByCrn(crn);
    if (!section) continue;
    const id = keyId({ subject: section.subject, number: section.number });
    const slots = unlocked.filter((course) => keyId(course.key) === id).length;
    const used = taken.get(id) ?? 0;
    if (used >= slots) continue;
    selected.add(crn);
    taken.set(id, used + 1);
  }
  // Resolve new choices first so only other components of included rows carry over.
  const { rows } = resolvePlanSections(
    { courses: plan.courses, selectedCRNs: [...selected, ...plan.selectedCRNs] },
    { sectionByCRN: (crn) => sectionByCrn(crn) ?? undefined, course: () => undefined },
  );
  for (const row of rows) {
    if (!row.selected.some((section) => selected.has(section.crn))) continue;
    for (const section of row.selected) selected.add(section.crn);
  }
  return { ...plan, selectedCRNs: [...selected], manualPinsMigrated: true };
}

/**
 * A refresh may update the section with this CRN. It may not drop that section
 * or retarget the pin onto a different CRN of the same course number.
 */
export function mergeRefreshedSections(
  previous: readonly CourseSection[],
  incoming: readonly CourseSection[],
  pinnedCRNs: readonly string[],
): CourseSection[] {
  const arrived = new Set(incoming.map((section) => section.crn));
  const kept = previous.filter((section) => pinnedCRNs.includes(section.crn) && !arrived.has(section.crn));
  const merged = incoming.map((section) => {
    const prior = previous.find((item) => item.crn === section.crn);
    if (!prior || section.restrictions != null) return section;
    return { ...section, restrictions: prior.restrictions };
  });
  return [...merged, ...kept];
}

export function applyCourseMoves(
  plan: SchedulePlan,
  movedAway: readonly CourseKey[],
  movedIn: readonly CourseKey[],
  sectionsOf: (key: CourseKey) => readonly CourseSection[],
  movedAwayCRNs?: readonly (string | null | undefined)[],
): SchedulePlan {
  let next = plan;
  movedAway.forEach((key, index) => {
    const crn = movedAwayCRNs?.[index] ?? null;
    const { courses } = next;
    let at = courses.findIndex((course) => sameKey(course.key, key) && (crn ? course.pinnedCRN === crn : !course.pinnedCRN));
    if (at < 0 && crn) at = courses.findIndex((course) => course.pinnedCRN === crn);
    if (at < 0 && !crn) at = courses.findIndex((course) => sameKey(course.key, key));
    if (at >= 0) next = removePlanEntry(next, at, sectionsOf(courses[at]!.key));
  });
  for (const key of movedIn) {
    if (sectionsOf(key).length) next = placePlanCourse(next, key);
  }
  return next;
}
