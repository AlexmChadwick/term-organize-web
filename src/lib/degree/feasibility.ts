/**
 * Whole-plan semester checks from DegreePlanFeasibility.swift.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { bannerCodeForSeason } from "../degree-format";
import { keyId, meetingOverlaps, termApproximateWindow, type Meeting } from "../models";
import { PLAN_SEASON_SHORT, termSortKey, type DegreePlan, type DegreePlanCourse, type DegreePlanTerm } from "../requirements";
import type { DegreeMilestone } from "./audit";
import type { OfferingHistory } from "./reordering";

export const COOP_CLASS_CREDITS = 4;
export const MAX_TERM_CREDITS = 20;

export function bannerCode(term: DegreePlanTerm): string {
  return bannerCodeForSeason(term.season, term.year);
}

export function semesterName(term: DegreePlanTerm): string {
  return `${PLAN_SEASON_SHORT[term.season]} ${term.year}`;
}

// The search revisits the same campus dates for each candidate placement.
const windows = new Map<string, { start: number; end: number }>();

function termWindow(term: DegreePlanTerm) {
  const code = bannerCode(term);
  const cached = windows.get(code);
  if (cached) return cached;
  const window = termApproximateWindow(code);
  if (window) windows.set(code, window);
  return window;
}

export function concurrentTerms(a: DegreePlanTerm, b: DegreePlanTerm): boolean {
  if (a.year !== b.year) return false;
  if (a.season === b.season) return true;
  // The approximate dates touch in June, but A and B are consecutive sessions.
  if ((a.season === "summerA" && b.season === "summerB") || (a.season === "summerB" && b.season === "summerA")) return false;
  const first = termWindow(a);
  const second = termWindow(b);
  return !!first && !!second && first.start <= second.end && second.start <= first.end;
}

export function hasEnded(term: DegreePlanTerm, now: number): boolean {
  return (termWindow(term)?.end ?? Infinity) < now;
}

/** Add-period allowance: a term that started this recently can still be joined. */
const ADD_PERIOD_MS = 14 * 86_400_000;

export function hasStarted(term: DegreePlanTerm, now: number): boolean {
  return (termWindow(term)?.start ?? -Infinity) + ADD_PERIOD_MS <= now;
}

export function isCoop(row: DegreePlanCourse): boolean {
  return row.key?.subject === "COOP" || /co-?op\s+(?:work\s+)?experience|cooperative\s+education/i.test(row.title);
}

export interface SectionTime {
  crn: string;
  weekly: Meeting[];
}

// Exact Banner term -> course code -> its sections. Only a loaded snapshot
// can establish that a course with no sections is missing.
export type Catalogs = Map<string, Map<string, SectionTime[]>>;

export interface Problem {
  kind: "catalog" | "prediction" | "clash" | "coop";
  text: string;
  move: string[];
}

export interface SemesterReport {
  termID: string;
  name: string;
  sortKey: number;
  problems: Problem[];
  coursesToMove: string[];
  source: "catalog" | "history" | "unknown";
  incomplete: boolean;
}

interface Group {
  id: string;
  label: string;
  sections: SectionTime[];
}

function conflicts(a: SectionTime, b: SectionTime): boolean {
  return a.crn === b.crn || a.weekly.some((x) => b.weekly.some((y) => meetingOverlaps(x, y)));
}

// A timeout is inconclusive. Never infer a clash just because the search stopped.
export function combinationFits(groups: SectionTime[][], budget = { remaining: 100_000 }): boolean | null {
  const ordered = [...groups].sort((a, b) => a.length - b.length);
  const chosen: SectionTime[] = [];
  function visit(): boolean | null {
    if (chosen.length === ordered.length) return true;
    for (const section of ordered[chosen.length]!) {
      if (--budget.remaining < 0) return null;
      if (chosen.some((other) => conflicts(section, other))) continue;
      chosen.push(section);
      const found = visit();
      chosen.pop();
      if (found !== false) return found;
    }
    return false;
  }
  return visit();
}

// Stream removal sets by size, breaking ties in plan order. Share a budget
// across trials so a large impossible term cannot enumerate the power set.
function blockingSet(groups: Group[]): Group[] | null {
  const budget = { remaining: 100_000 };
  const removed = new Set<Group>();
  function trial(start: number, left: number): boolean | null {
    if (!left) return combinationFits(groups.filter((g) => !removed.has(g)).map((g) => g.sections), budget);
    for (let i = start; i <= groups.length - left; i++) {
      removed.add(groups[i]!);
      const found = trial(i + 1, left - 1);
      if (found !== false) return found;
      removed.delete(groups[i]!);
    }
    return false;
  }
  for (let size = 1; size < groups.length; size++) {
    const found = trial(0, size);
    if (found !== false) return found ? [...removed] : null;
  }
  return null;
}

function clashText(groups: Group[], blocking: Group[] | null): string {
  const first = blocking?.[0];
  if (first && blocking?.length === 1) {
    const partners = groups.filter((g) => g.label !== first.label && combinationFits([g.sections, first.sections]) === false);
    if (partners.length) return `No conflict-free schedule. ${first.label} overlaps ${partners.map((g) => g.label).join(", ")}.`;
  }
  return `No conflict-free schedule for ${groups.map((g) => g.label).join(", ")}.`;
}

export function assessSemester(term: DegreePlanTerm, catalogs: Catalogs, history: OfferingHistory): SemesterReport {
  const catalog = catalogs.get(bannerCode(term));
  const name = semesterName(term);
  const problems: Problem[] = [];
  const groups: Group[] = [];
  let source: SemesterReport["source"] = catalog ? "catalog" : "history";
  for (const row of term.courses) {
    // Co-op work experience has no sections in the catalogs; its offering is never checked.
    if (!row.key || isCoop(row)) continue;
    const label = keyId(row.key);
    if (catalog) {
      const sections = catalog.get(label);
      if (sections?.length) groups.push({ id: row.id, label, sections });
      else problems.push({ kind: "catalog", text: `${label} isn't offered in ${name}.`, move: [row.id] });
    } else {
      const likely = history.isLikelyOffered(row.key, term.season);
      if (likely == null) source = "unknown";
      if (likely === false) {
        const summary = history.summaryIn(row.key, term.season);
        problems.push({ kind: "prediction", text: `Offering prediction. ${label} was ${summary.toLowerCase()}.`, move: [row.id] });
      }
    }
  }

  let incomplete = false;
  if (groups.length > 1) {
    const fits = combinationFits(groups.map((g) => g.sections));
    incomplete = fits == null;
    if (fits === false) {
      const blocking = blockingSet(groups);
      problems.push({ kind: "clash", text: clashText(groups, blocking), move: (blocking ?? groups).map((g) => g.id) });
    }
  }
  if (term.courses.some(isCoop)) {
    let kept = 0;
    let credits = 0;
    const move: string[] = [];
    for (const row of term.courses.filter((row) => !isCoop(row))) {
      credits += row.credits;
      if (kept + row.credits <= COOP_CLASS_CREDITS) kept += row.credits;
      else move.push(row.id);
    }
    if (move.length) {
      problems.push({
        kind: "coop", move,
        text: `${name} has ${credits} credits of classes alongside a co-op. The planner allows ${COOP_CLASS_CREDITS}.`,
      });
    }
  }
  return {
    termID: term.id, name, sortKey: termSortKey(term), source, incomplete, problems,
    coursesToMove: [...new Set(problems.flatMap((problem) => problem.move))],
  };
}

export function assessPlan(plan: DegreePlan, catalogs: Catalogs, history: OfferingHistory, now: number): SemesterReport[] {
  return plan.terms.filter((term) => term.courses.length && !hasEnded(term, now))
    .sort((a, b) => termSortKey(a) - termSortKey(b))
    .map((term) => assessSemester(term, catalogs, history));
}

export function finishWarning(reports: SemesterReport[], plan: DegreePlan, milestone: DegreeMilestone | null): string | null {
  if (milestone?.kind === "completed") return null;
  const finish = plan.terms.find((term) => term.id === milestone?.termID);
  const blocking = reports.filter((r) => r.problems.length && (!finish || r.sortKey <= termSortKey(finish)));
  if (!blocking.length) return null;
  const predicted = blocking.every((r) => r.problems.every((p) => p.kind === "prediction"));
  const subject = blocking.length === 1 ? blocking[0]!.name : `${blocking.length} semesters`;
  return `${subject} ${predicted ? "may need changes" : "can't be taken as planned"}.`;
}
