/**
 * Alternatives for DegreePlanReorganization.swift.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { planCourseRows } from "../degree-logic";
import { courseKeyOf, keyId, type Course, type CourseKey } from "../models";
import type { CatalogEntry } from "../plan-course-info";
import { defaultChosenCredits } from "../variable-credits";
import {
  applicableSections, listedCourses, rangeContains, ruleDisplayLabel, ruleTitle,
  type DegreePlan, type DegreePlanCourse, type ProgramRequirements,
} from "../requirements";
import { ruleResults, type DegreeAudit } from "./audit";
import { nuPathSet, type DegreeCourseAttributes } from "./nupath";
import { stableTermID } from "./reordering";

export interface Candidate {
  key: CourseKey;
  title: string;
  credits: number;
  creditLow?: number;
  creditHigh?: number;
  attributes: string[];
}

function sharedPath(wanted: ReturnType<typeof nuPathSet>, b: Iterable<string>): boolean {
  return [...nuPathSet(b)].some((path) => wanted.has(path));
}

/** Bound range and general elective lookups before requesting offering history. */
export function gatherCandidates(
  plan: DegreePlan, requirements: ProgramRequirements | null, attributes: DegreeCourseAttributes, courses: Map<string, Course>,
  info?: (key: CourseKey) => Pick<CatalogEntry, "minCredits" | "maxCredits"> | null,
): Map<string, Candidate> {
  const result = new Map<string, Candidate>();
  if (!requirements) return result;
  const titles = requirements.courseTitles;
  const planned = new Set(planCourseRows(plan).flatMap((row) => row.key ? [keyId(row.key)] : []));
  const wanted = nuPathSet(plan.terms.flatMap((term) => term.courses.flatMap((row) =>
    row.key ? [...(attributes.nupaths.get(keyId(row.key)) ?? [])] : [])));
  function add(key: CourseKey) {
    const id = keyId(key);
    if (planned.has(id) || result.has(id)) return false;
    const course = courses.get(id);
    const bounds = course ?? info?.(key);
    const low = bounds?.minCredits;
    const high = bounds?.maxCredits ?? low;
    if (low == null || high == null || !Number.isFinite(low) || !Number.isFinite(high) || low < 0 || high < low) return false;
    const credits = low === high ? low : defaultChosenCredits({ low, high, creditHours: course?.defaultCredits });
    if (credits > high) return false;
    result.set(id, {
      key, title: course?.title || titles[id] || id,
      credits,
      ...(low < high ? { creditLow: low, creditHigh: high } : {}),
      attributes: course?.attributes ?? [...(attributes.nupaths.get(id) ?? [])],
    });
    return true;
  }
  function sample(matches: (course: Course) => boolean) {
    let count = 0;
    for (const course of courses.values()) {
      if (matches(course) && add(courseKeyOf(course)) && ++count === 8) break;
    }
  }
  for (const section of applicableSections(requirements, plan.concentrationID)) {
    for (const group of section.groups) {
      for (const rule of group.rules) {
        listedCourses(rule).forEach(add);
        if (rule.kind.type === "choose") {
          for (const range of rule.kind.ranges) sample((course) => rangeContains(range, course));
        }
        if (rule.kind.type === "generalElectives" && wanted.size) sample((course) => sharedPath(wanted, course.attributes));
      }
    }
  }
  return result;
}

export interface Replacement {
  row: DegreePlanCourse;
  requirement: string;
}

export function alternatives(row: DegreePlanCourse, audit: DegreeAudit, candidates: Map<string, Candidate>): Replacement[] {
  if (!row.key) return [];
  const id = keyId(row.key);
  const results = ruleResults(audit);
  const result = results.find((r) => r.used.some((use) => use.id === row.id))
    ?? results.find((r) => listedCourses(r.rule).some((key) => keyId(key) === id));
  if (!result?.effectiveKind) return [];
  const kind = result.effectiveKind;
  const requirement = ruleTitle(audit.requirements, result.id) ?? ruleDisplayLabel(result.rule);
  const single = new Set<string>();
  const options = kind.type === "required" ? [kind.option] : kind.type === "choose" ? kind.options : [];
  for (const option of options) {
    for (const choice of option.alternatives) if (choice.length === 1) single.add(keyId(choice[0]!));
  }
  const paths = nuPathSet(audit.attributes.nupaths.get(id) ?? []);
  const found: Replacement[] = [];
  for (const [label, candidate] of candidates) {
    const matches = single.has(label)
      || (kind.type === "choose" && kind.ranges.some((range) => rangeContains(range, candidate.key)))
      || (kind.type === "generalElectives" && (!paths.size || sharedPath(paths, candidate.attributes)));
    if (!matches) continue;
    found.push({
      requirement,
      row: {
        id: stableTermID(`replace-${row.id}-${label}`), key: candidate.key, label,
        title: candidate.title, credits: candidate.credits,
        creditLow: candidate.creditLow, creditHigh: candidate.creditHigh,
      },
    });
    if (found.length === 6) break;
  }
  return found;
}
