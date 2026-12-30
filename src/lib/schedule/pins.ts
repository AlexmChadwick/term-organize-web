/**
 * A chosen section is the term plus the CRN. Course number is not an identity:
 * special topics share a number, and a pin must not be swapped for another section.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { CatalogIndex } from "@/lib/catalog-index";
import type { CourseKey, CourseSection } from "@/lib/models";
import { normalizedCRN, sameKey } from "@/lib/models";
import type { PlanCourse, SchedulePlan } from "@/lib/user";
import { nextColorIndex } from "@/lib/user";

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
  pinnedCRN = normalizedCRN(pinnedCRN);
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

export type SectionCatalog = Pick<CatalogIndex, "sectionsOf" | "sectionByCRN">;

/** Remove the edited row's selections without claiming a reassigned CRN's favorites. */
function choicesAfterEdit(plan: SchedulePlan, index: number, catalog: SectionCatalog | null) {
  const row = plan.courses[index]!;
  const owned = new Set<string>();
  if (!catalog) return { owned, selectedCRNs: plan.selectedCRNs };
  const owners = selectionOwners(plan.courses, plan.selectedCRNs, (crn) => catalog.sectionByCRN(crn));
  const pin = row.pinnedCRN;
  if (pin) {
    const section = catalog.sectionByCRN(pin);
    if (section && sameKey(section, row.key)) owned.add(pin);
    // A stale selection with no current owner would become a new required row
    // during manual pin migration. Leave other rows' selections alone.
    const owner = owners.get(pin);
    const selectedCRNs = owner != null && owner !== index
      ? plan.selectedCRNs
      : plan.selectedCRNs.filter((crn) => crn !== pin);
    return { owned, selectedCRNs };
  }

  const siblings = plan.courses.filter((other, i) => i !== index && sameKey(other.key, row.key));
  for (const { crn } of catalog.sectionsOf(row.key)) {
    const owner = owners.get(crn);
    if (owner != null) {
      if (owner === index) owned.add(crn);
      continue;
    }
    // A favorite can refer to a section outside the applied week.
    const shared = siblings.some((other) => other.pinnedCRN ? other.pinnedCRN === crn : !other.excludedCRNs.includes(crn));
    if (!shared) owned.add(crn);
  }
  return { owned, selectedCRNs: plan.selectedCRNs.filter((crn) => !owned.has(crn)) };
}

/**
 * Points one plan entry at a CRN. Clearing the only entry unlocks it. A second
 * entry of the same number cannot be unlocked, and a CRN already used by
 * another entry is refused.
 */
export function selectSectionOnPlan(
  plan: SchedulePlan,
  courseIndex: number,
  rawCRN: string,
  catalog: SectionCatalog | null,
): SchedulePlan {
  const crn = normalizedCRN(rawCRN);
  const current = plan.courses[courseIndex];
  if (!current) return plan;
  const siblingPins = new Set(
    plan.courses.flatMap((course, index) => (index !== courseIndex && course.pinnedCRN && sameKey(course.key, current.key) ? [course.pinnedCRN] : [])),
  );
  if (crn ? siblingPins.has(crn) : siblingPins.size > 0) return plan;
  const remaining = choicesAfterEdit(plan, courseIndex, catalog).selectedCRNs;
  if (crn && remaining.includes(crn)) return plan;
  const selectedCRNs = crn ? [...remaining, crn] : remaining;
  const courses = plan.courses.map((course, index) => index === courseIndex
    ? { ...course, pinnedCRN: crn, generatedCRN: undefined }
    : course);
  return { ...plan, courses, selectedCRNs };
}

/** "Use this section": pin the open entry, or add another entry when the CRN is new. */
export function pinSectionOnPlan(plan: SchedulePlan, key: CourseKey, rawCRN: string, catalog: SectionCatalog | null): SchedulePlan {
  const crn = normalizedCRN(rawCRN);
  if (!crn) return plan;
  const same = plan.courses.filter((course) => sameKey(course.key, key));
  if (same.some((course) => course.pinnedCRN === crn)) {
    return plan.selectedCRNs.includes(crn) ? plan : { ...plan, selectedCRNs: [...plan.selectedCRNs, crn] };
  }
  if (same.length === 1 && !same[0]!.pinnedCRN) {
    const index = plan.courses.indexOf(same[0]!);
    return selectSectionOnPlan(plan, index, crn, catalog);
  }
  return placePlanCourse(plan, key, crn);
}

export function removePlanEntry(
  plan: SchedulePlan,
  courseIndex: number,
  catalog: SectionCatalog | null,
): SchedulePlan {
  if (!plan.courses[courseIndex]) return plan;
  const { owned, selectedCRNs } = choicesAfterEdit(plan, courseIndex, catalog);
  return {
    ...plan,
    courses: plan.courses.filter((_, index) => index !== courseIndex),
    selectedCRNs,
    favoriteCombinations: plan.favoriteCombinations.filter((combo) => !combo.some((crn) => owned.has(crn))),
  };
}

type SectionLookup = (crn: string) => CourseKey | null | undefined;

/** Resolve saved choices by course and row, even when several open rows share a number. */
export function selectionOwners(
  courses: readonly PlanCourse[],
  crns: readonly string[],
  sectionByCrn: SectionLookup,
): Map<string, number> {
  const owners = new Map<string, number>();
  const available = new Map<string, CourseKey>();
  for (const crn of crns) {
    const section = sectionByCrn(crn);
    if (section) available.set(crn, section);
  }

  // Explicit pins have priority over generated choices, but only on the current course.
  for (const field of ["pinnedCRN", "generatedCRN"] as const) {
    courses.forEach((row, index) => {
      const crn = row[field];
      if (!crn) return;
      const section = available.get(crn);
      if (!section || !sameKey(section, row.key)) return;
      if (field === "generatedCRN" && (row.pinnedCRN || row.excludedCRNs.includes(crn))) return;
      owners.set(crn, index);
      available.delete(crn);
    });
  }
  if (!available.size) return owners;

  // Older saves only have a CRN list. Let a constrained row reuse a match if
  // the earlier row can take another section, without displacing required rows.
  const assigned = new Set(owners.values());
  const candidates = courses.map((row, index) => {
    if (row.pinnedCRN || assigned.has(index)) return [];
    return [...available].flatMap(([crn, section]) =>
      sameKey(section, row.key) && !row.excludedCRNs.includes(crn) ? [crn] : [],
    );
  });
  function match(index: number, seen: Set<string>): boolean {
    const choices = candidates[index]!;
    const free = choices.find((crn) => !owners.has(crn));
    if (free) {
      owners.set(free, index);
      return true;
    }
    for (const crn of choices) {
      if (seen.has(crn)) continue;
      seen.add(crn);
      if (match(owners.get(crn)!, seen)) {
        owners.set(crn, index);
        return true;
      }
    }
    return false;
  }
  for (const required of [true, false]) {
    courses.forEach((row, index) => {
      if (row.isRequired === required) match(index, new Set());
    });
  }
  return owners;
}

/**
 * Older plans stored a manual choice only in `selectedCRNs`. Attach each of
 * those CRNs to its own entry once, then leave later generated choices unpinned.
 */
export function ensureManualPins(plan: SchedulePlan, sectionByCrn: SectionLookup): SchedulePlan {
  if (plan.manualPinsMigrated) return plan;
  const courses = [...plan.courses];
  const owners = selectionOwners(courses, plan.selectedCRNs, sectionByCrn);
  for (const [crn, index] of owners) {
    const row = courses[index]!;
    if (!row.pinnedCRN && !row.generatedCRN) courses[index] = { ...row, pinnedCRN: crn };
  }
  for (const crn of plan.selectedCRNs) {
    if (owners.has(crn) || courses.some((course) => course.pinnedCRN === crn)) continue;
    const section = sectionByCrn(crn);
    if (!section) continue;
    const key = { subject: section.subject, number: section.number };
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

/** Pins constrain future searches. Only rows in this generated week go on the calendar. */
export function applyGeneratedCRNs(
  plan: SchedulePlan,
  generated: readonly string[],
  sectionByCrn: SectionLookup,
  rowIndices?: readonly number[],
): SchedulePlan {
  const rows = plan.courses.map((row) => row.generatedCRN ? { ...row, generatedCRN: undefined } : row);
  const byRow = new Map<number, string>();
  if (rowIndices) {
    // A worker result is a single edit. Reject it in full if any pick has gone stale.
    if (rowIndices.length !== generated.length || new Set(generated).size !== generated.length) return plan;
    for (const [offset, index] of rowIndices.entries()) {
      const row = rows[index];
      const crn = generated[offset]!;
      const section = sectionByCrn(crn);
      if (!row || !section || byRow.has(index) || !sameKey(row.key, section) || row.excludedCRNs.includes(crn)) return plan;
      if (row.pinnedCRN ? row.pinnedCRN !== crn : rows.some((r) => sameKey(r.key, row.key) && r.pinnedCRN === crn)) return plan;
      byRow.set(index, crn);
    }
    if (rows.some((row, index) => row.isRequired && !byRow.has(index))) return plan;
  } else {
    for (const [crn, index] of selectionOwners(rows, generated, sectionByCrn)) byRow.set(index, crn);
  }
  if (!byRow.size) return plan;
  const courses = rows.map((row, index) => {
    const crn = byRow.get(index);
    return crn && !row.pinnedCRN ? { ...row, generatedCRN: crn } : row;
  });
  const selected = new Set(byRow.values());
  const selectedCRNs = [...new Set(generated)].filter((crn) => selected.has(crn));
  return { ...plan, courses, selectedCRNs, manualPinsMigrated: true };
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
  catalog: SectionCatalog,
  movedAwayCRNs?: readonly (string | null | undefined)[],
): SchedulePlan {
  let next = plan;
  movedAway.forEach((key, index) => {
    const crn = movedAwayCRNs?.[index]?.trim() || null;
    let at = next.courses.findIndex((course) => sameKey(course.key, key) && (crn ? course.pinnedCRN === crn : !course.pinnedCRN));
    if (at < 0 && !crn) at = next.courses.findIndex((course) => sameKey(course.key, key));
    if (at >= 0) next = removePlanEntry(next, at, catalog);
  });
  for (const key of movedIn) {
    if (catalog.sectionsOf(key).length) next = placePlanCourse(next, key);
  }
  return next;
}
