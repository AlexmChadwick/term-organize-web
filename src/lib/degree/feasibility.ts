/**
 * Whole-plan semester checks from DegreePlanFeasibility.swift.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { bannerCodeForSeason } from "../degree-format";
import { keyId, meetingOverlaps, termApproximateWindow, type Meeting } from "../models";
import { isCoopCourse as isCoop, PLAN_SEASON_SHORT, termSortKey, type DegreePlan, type DegreePlanTerm } from "../requirements";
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
  // The approximate dates overlap in June, but A and B are consecutive sessions.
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

/** First instant a planned or proposed term becomes fixed or ends. */
export function nextTermBoundary(terms: DegreePlanTerm[], now: number): number {
  let next = Infinity;
  for (const term of terms) {
    const dates = termWindow(term);
    if (!dates) continue;
    const cutoff = dates.start + ADD_PERIOD_MS;
    if (now < cutoff) next = Math.min(next, cutoff);
    else if (now <= dates.end) next = Math.min(next, dates.end + 1);
  }
  return next;
}

export { isCoop };

export interface SectionTime {
  crn: string;
  weekly: Meeting[];
}

// Exact Banner term -> course code -> its sections. Only a loaded snapshot
// can establish that a course with no sections is missing.
export type Catalogs = Map<string, Map<string, SectionTime[]>>;

export interface Problem {
  kind: "catalog" | "prediction" | "clash" | "coop" | "credits";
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

type SectionChoice = SectionTime & { term?: DegreePlanTerm };

interface Group {
  id: string;
  termID: string;
  label: string;
  sections: SectionChoice[];
}

function conflicts(a: SectionChoice, b: SectionChoice): boolean {
  // CRNs identify sections only within a single Banner term.
  if (a.term === b.term && a.crn === b.crn) return true;
  if (a.term && b.term && !concurrentTerms(a.term, b.term)) return false;
  return a.weekly.some((x) => b.weekly.some((y) => meetingOverlaps(x, y)));
}

// A timeout is inconclusive. Never infer a clash just because the search stopped.
export function combinationFits(groups: SectionChoice[][], budget = { remaining: 100_000 }): boolean | null {
  const ordered = [...groups].sort((a, b) => a.length - b.length);
  const chosen: SectionChoice[] = [];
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
function blockingSet(groups: Group[], started: ReadonlySet<string>): Group[] | null {
  const budget = { remaining: 100_000 };
  // If the started classes fit together, even moving several joinable classes
  // is preferable to telling the student to move a class they cannot change.
  const fixed = groups.filter((g) => started.has(g.termID));
  let candidates = groups;
  if (fixed.length && fixed.length < groups.length) {
    const fixedFit = combinationFits(fixed.map((g) => g.sections), budget);
    if (fixedFit === null) return null;
    if (fixedFit) candidates = groups.filter((g) => !started.has(g.termID));
  }
  const removed = new Set<Group>();
  function trial(start: number, left: number): boolean | null {
    if (!left) return combinationFits(groups.filter((g) => !removed.has(g)).map((g) => g.sections), budget);
    for (let i = start; i <= candidates.length - left; i++) {
      removed.add(candidates[i]!);
      const found = trial(i + 1, left - 1);
      if (found !== false) return found;
      removed.delete(candidates[i]!);
    }
    return false;
  }
  for (let size = 1; size < candidates.length; size++) {
    const found = trial(0, size);
    if (found !== false) return found ? [...removed] : null;
  }
  // Removing every joinable row leaves the fixed set already checked above.
  return candidates.length < groups.length ? candidates : null;
}

function clashText(groups: Group[], blocking: Group[]): string {
  const first = blocking[0];
  if (first && blocking.length === 1) {
    const partners = groups.filter((g) => g.label !== first.label && combinationFits([g.sections, first.sections]) === false);
    if (partners.length) return `No conflict-free schedule. ${first.label} overlaps ${partners.map((g) => g.label).join(", ")}.`;
  }
  return `No conflict-free schedule for ${groups.map((g) => g.label).join(", ")}.`;
}

// A full Summer section must work for both halves, even when the last
// placement was in just one half. The two halves never block each other.
function sessionsFor(term: DegreePlanTerm, terms: DegreePlanTerm[]) {
  const together = terms.filter((t) => t.courses.length && concurrentTerms(term, t));
  const full = together.find((t) => t.season === "summerFull");
  return full ? terms.filter((t) => t.courses.length && concurrentTerms(full, t)) : together;
}

function sectionGroups(sessions: DegreePlanTerm[], catalogs: Catalogs): Group[] {
  const groups: Group[] = [];
  for (const term of sessions) {
    const catalog = catalogs.get(bannerCode(term));
    if (!catalog) continue;
    for (const row of term.courses) {
      if (!row.key || isCoop(row)) continue;
      const label = keyId(row.key);
      const listed = catalog.get(label);
      if (listed?.length) {
        const sections = sessions.length === 1 ? listed : listed.map((s) => ({ ...s, term }));
        groups.push({ id: row.id, termID: term.id, label, sections });
      }
    }
  }
  return groups;
}

function creditLoads(sessions: DegreePlanTerm[]) {
  if (!sessions.some((t) => t.season === "summerA") || !sessions.some((t) => t.season === "summerB")) return [sessions];
  return [sessions.filter((t) => t.season !== "summerB"), sessions.filter((t) => t.season !== "summerA")];
}

function creditProblem(load: DegreePlanTerm[]): Problem | null {
  const rows = load.flatMap((t) => t.courses);
  const coop = rows.some(isCoop);
  const limit = coop ? COOP_CLASS_CREDITS : MAX_TERM_CREDITS;
  let kept = 0;
  let credits = 0;
  const move: string[] = [];
  for (const row of rows) {
    if (isCoop(row)) continue;
    credits += row.credits;
    if (kept + row.credits <= limit) kept += row.credits;
    else move.push(row.id);
  }
  if (!move.length) return null;
  const name = load.map(semesterName).join(" and ");
  return {
    kind: coop && load.length === 1 ? "coop" : "credits", move,
    text: `${name} ${load.length === 1 ? "has" : "have"} ${credits} credits of classes${coop ? " alongside a co-op" : ""}. The planner allows ${limit}.`,
  };
}

export function sessionsFit(term: DegreePlanTerm, terms: DegreePlanTerm[], catalogs: Catalogs): boolean | null {
  const sessions = sessionsFor(term, terms);
  if (creditLoads(sessions).some(creditProblem)) return false;
  return combinationFits(sectionGroups(sessions, catalogs).map((g) => g.sections));
}

export function assessSemester(
  term: DegreePlanTerm, catalogs: Catalogs, history: OfferingHistory, terms = [term], started: ReadonlySet<string> = new Set(),
): SemesterReport {
  const catalog = catalogs.get(bannerCode(term));
  const name = semesterName(term);
  const problems: Problem[] = [];
  let source: SemesterReport["source"] = catalog ? "catalog" : "history";
  for (const row of term.courses) {
    // The planner keeps co-op work experience fixed regardless of catalog availability.
    if (!row.key || isCoop(row)) continue;
    const label = keyId(row.key);
    if (catalog) {
      if (!catalog.get(label)?.length) problems.push({ kind: "catalog", text: `${label} isn't offered in ${name}.`, move: [row.id] });
    } else {
      const likely = history.isLikelyOffered(row.key, term.season);
      if (likely == null) source = "unknown";
      if (likely === false) {
        const summary = history.summaryIn(row.key, term.season);
        problems.push({ kind: "prediction", text: `Offering prediction. ${label} was ${summary.toLowerCase()}.`, move: [row.id] });
      }
    }
  }

  const sessions = sessionsFor(term, terms);
  const groups = sectionGroups(sessions, catalogs);
  const inTerm = new Set(term.courses.map((row) => row.id));
  let incomplete = false;
  if (groups.length > 1) {
    const fits = combinationFits(groups.map((g) => g.sections));
    incomplete = fits == null;
    if (fits === false) {
      const blocking = blockingSet(groups, started);
      if (blocking === null) incomplete = true;
      else {
        const move = blocking.map((g) => g.id).filter((id) => inTerm.has(id));
        if (move.length) problems.push({ kind: "clash", text: clashText(groups, blocking), move });
      }
    }
  }
  for (const load of creditLoads(sessions)) {
    if (!load.includes(term) || (load.length === 1 && !term.courses.some(isCoop))) continue;
    const problem = creditProblem(load);
    if (!problem) continue;
    const move = problem.move.filter((id) => inTerm.has(id));
    if (move.length) problems.push({ ...problem, move });
  }
  return {
    termID: term.id, name, sortKey: termSortKey(term), source, incomplete, problems,
    coursesToMove: [...new Set(problems.flatMap((problem) => problem.move))],
  };
}

export function assessPlan(plan: DegreePlan, catalogs: Catalogs, history: OfferingHistory, now: number): SemesterReport[] {
  const started = new Set(plan.terms.filter((t) => hasStarted(t, now)).map((t) => t.id));
  return plan.terms.filter((term) => term.courses.length && !hasEnded(term, now))
    .sort((a, b) => termSortKey(a) - termSortKey(b))
    .map((term, _, terms) => assessSemester(term, catalogs, history, terms, started));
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
