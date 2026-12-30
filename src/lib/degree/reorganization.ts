/**
 * Search and review for DegreePlanReorganization.swift.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { planCourseRows, planEquivalences, statusOf } from "../degree-logic";
import { CourseEquivalences } from "../equivalences";
import { keyId, referencedCourses, termApproximateWindow, type CourseKey, type Requisite } from "../models";
import { termCredits, termSortKey, type DegreePlan, type DegreePlanCourse, type DegreePlanTerm, type PlanSeason, type ProgramRequirements } from "../requirements";
import { alternatives, type Candidate, type Replacement } from "./alternatives";
import { countedChecks, findMilestone, ruleResults, runDegreeAudit, statusIsSatisfied, type DegreeAudit, type DegreeMilestone } from "./audit";
import { assessPlan, bannerCode, combinationFits, COOP_CLASS_CREDITS, hasEnded, hasStarted, isCoop, MAX_TERM_CREDITS, semesterName, type Catalogs, type SectionTime, type SemesterReport } from "./feasibility";
import type { DegreeCourseAttributes } from "./nupath";
import { OfferingHistory, stableTermID, type OfferingHistoryJSON } from "./reordering";

export interface ReorganizationInput {
  plan: DegreePlan;
  now: number;
  catalogs: Catalogs;
  history: OfferingHistoryJSON;
  requisites: Map<string, { prereqs?: Requisite | null; coreqs?: Requisite | null }>;
  equivalences: CourseKey[][];
  requirements: ProgramRequirements | null;
  attributes: DegreeCourseAttributes;
  candidates: Map<string, Candidate>;
}

export interface Change {
  row: DegreePlanCourse;
  from: DegreePlanTerm;
  to: DegreePlanTerm;
  replacement?: Replacement;
  reason: string;
}

export type SearchResult =
  | { kind: "unchanged" | "unavailable" | "limit" | "invalid" }
  | { kind: "proposal"; changes: Change[]; outcome: string; delay: string | null; uncertain: string[] };

function chronological(a: DegreePlanTerm, b: DegreePlanTerm) {
  return termSortKey(a) - termSortKey(b);
}

function label(row: DegreePlanCourse) {
  return row.key ? keyId(row.key) : row.label;
}

/**
 * Sessions whose approximate windows overlap cannot sequence a prerequisite.
 * Summer A and Summer B of one year are consecutive sessions; full Summer overlaps both.
 */
function concurrentTerms(a: DegreePlanTerm, b: DegreePlanTerm): boolean {
  if (termSortKey(a) === termSortKey(b)) return true;
  const first = termApproximateWindow(bannerCode(a));
  const second = termApproximateWindow(bannerCode(b));
  if (!first || !second || first.start > second.end || second.start > first.end) return false;
  const pair = [a.season, b.season].sort().join("+");
  return a.year !== b.year || pair !== "summerA+summerB";
}

/** Preview and commit use the same operation. Reject a stale selection as a unit. */
export function applyChanges(plan: DegreePlan, changes: Change[]): DegreePlan {
  if (!changes.length) return plan;
  const terms = plan.terms.map((t) => ({ ...t, courses: [...t.courses] }));
  for (const { from, to, row, replacement } of changes) {
    const home = terms.find((t) => t.id === from.id && chronological(t, from) === 0);
    const index = home?.courses.findIndex((r) => r.id === row.id && label(r) === label(row)) ?? -1;
    if (!home || index < 0) return plan;
    let target = terms.find((t) => t.id === to.id);
    if (!target) {
      if (terms.some((t) => chronological(t, to) === 0)) return plan;
      target = { ...to, courses: [] };
      terms.push(target);
    }
    if (chronological(target, to) !== 0) return plan;
    if (home === target && replacement) {
      home.courses[index] = replacement.row;
    } else {
      const [moved] = home.courses.splice(index, 1);
      // CRNs are specific to the original term. Keep the row ID and chosen hours.
      target.courses.push(replacement?.row ?? { ...moved!, crn: null });
    }
  }
  return { ...plan, terms: terms.sort(chronological) };
}

interface Item {
  row: DegreePlanCourse;
  home: DegreePlanTerm;
  replacement?: Replacement;
}

function newTerm(season: PlanSeason, year: number): DegreePlanTerm {
  return { id: stableTermID(`degree-plan-term-${season}-${year}`), season, year, courses: [] };
}

function additionalTerms(first: DegreePlanTerm, last: DegreePlanTerm, now: number, taken: ReadonlySet<string>) {
  const summers: DegreePlanTerm[] = [];
  const later: DegreePlanTerm[] = [];
  // Absent fall and spring semesters inside the planned range are tried before a delay.
  const gaps: DegreePlanTerm[] = [];
  const seasons: PlanSeason[] = ["spring", "summerA", "summerFull", "summerB", "fall"];
  for (let year = first.year; later.length < 8; year++) {
    for (const season of seasons) {
      const term = newTerm(season, year);
      if (chronological(term, first) < 0 || hasEnded(term, now) || hasStarted(term, now)) continue;
      if (season.startsWith("summer")) summers.push(term);
      if (chronological(term, last) > 0 && season !== "summerFull") later.push(term);
      else if (chronological(term, last) < 0 && (season === "fall" || season === "spring") && !taken.has(bannerCode(term))) gaps.push(term);
      if (later.length === 8) break;
    }
  }
  return { summers, later, gaps };
}

function preservesAudit(base: DegreeAudit, next: DegreeAudit) {
  function satisfied(audit: DegreeAudit) {
    return [...ruleResults(audit), ...countedChecks(audit)].filter((r) => statusIsSatisfied(r.status)).map((r) => r.id);
  }
  const minimum = base.requiredHours;
  if (minimum != null && base.completedHours + base.plannedHours >= minimum
    && next.completedHours + next.plannedHours < minimum) return false;
  const kept = new Set(satisfied(next));
  return satisfied(base).every((id) => kept.has(id));
}

function finishTerm(plan: DegreePlan, milestone: DegreeMilestone | null) {
  if (milestone?.kind === "completed") return undefined;
  if (milestone) return plan.terms.find((t) => t.id === milestone.termID);
  return plan.terms.findLast((t) => t.courses.length > 0);
}

function description(change: Change, reports: SemesterReport[], history: OfferingHistory, input: ReorganizationInput, changes: Change[]) {
  const { row, from, to, replacement } = change;
  const name = label(row);
  const dest = semesterName(to);
  if (replacement) return `${label(replacement.row)} also counts toward ${replacement.requirement}.`;
  const problem = reports.find((r) => r.termID === from.id)?.problems.find((p) => p.move.includes(row.id));
  if (problem?.kind === "coop") return `${semesterName(from)} is a co-op term, so ${name} moved to ${dest}.`;
  if (problem?.kind === "prediction") {
    const families = new Set(history.seasons(row.key!).map((s) => s.startsWith("summer") ? "summer" : s));
    if (families.size === 1) return `${name} has only been offered in ${[...families][0]}, so it moved to ${dest}.`;
  }
  if (problem) return problem.text;
  const needs = input.requisites.get(name);
  if (needs?.prereqs) {
    const other = referencedCourses(needs.prereqs).find((k) => changes.some((c) => label(c.row) === keyId(k)));
    if (other) return `${keyId(other)} moved, so ${name} moved to ${dest} to come after it.`;
    return `${name} needs its prerequisites in an earlier semester.`;
  }
  if (needs?.coreqs) return `${name} needs its corequisites by ${dest}.`;
  return `${name} moved to ${dest} so the other courses still fit.`;
}

/** Run in a dedicated worker. Only rows with problems and their dependents can move. */
export function reorganize(input: ReorganizationInput, nodeLimit = 60_000): SearchResult {
  const { now, requirements, catalogs, candidates, requisites } = input;
  const plan = { ...input.plan, terms: [...input.plan.terms].sort(chronological) };
  const codes = new Set(plan.terms.map(bannerCode));
  const rows = planCourseRows(plan);
  if (plan.terms.some((t) => !Number.isInteger(t.year) || !/^\d{6}$/.test(bannerCode(t))) || codes.size !== plan.terms.length
    || new Set(plan.terms.map((t) => t.id)).size !== plan.terms.length || new Set(rows.map((r) => r.id)).size !== rows.length) {
    return { kind: "invalid" };
  }
  const history = OfferingHistory.fromJSON(input.history);
  const equivalences = planEquivalences(plan, new CourseEquivalences(input.equivalences));
  const reports = assessPlan(plan, catalogs, history, now);
  if (reports.some((r) => r.incomplete)) return { kind: "limit" };
  const upcoming = plan.terms.filter((term) => !hasEnded(term, now));
  // A semester already under way keeps its rows fixed and is not a destination.
  const active = upcoming.filter((term) => !hasStarted(term, now));
  const started = upcoming.filter((term) => hasStarted(term, now));
  const past = plan.terms.filter((term) => hasEnded(term, now));
  const completed = new Set([...plan.completed, ...past.flatMap((t) => t.courses)].filter((r) => r.key).map(label));
  const problemIDs = new Set(reports.flatMap((report) => report.coursesToMove));

  // A pending course might still be placed before a dependent. Check again
  // with no pending rows at every leaf, including all the fixed courses.
  // A prerequisite counts only when its term ends before the dependent's term
  // starts; overlapping sessions such as full Summer are concurrent, not sequential.
  function missing(terms: DegreePlanTerm[], pending: string[] = []) {
    const taken: { label: string; term: DegreePlanTerm | null }[] = [...completed, ...pending].map((name) => ({ label: name, term: null }));
    const ids: string[] = [];
    for (const term of terms) {
      const available = new Set(taken.filter((t) => !t.term || (termSortKey(t.term) < termSortKey(term) && !concurrentTerms(t.term, term))).map((t) => t.label));
      const concurrent = new Set(available);
      for (const t of taken) if (t.term && concurrentTerms(t.term, term)) concurrent.add(t.label);
      for (const row of term.courses) if (row.key) concurrent.add(label(row));
      for (const row of term.courses) {
        if (!row.key || isCoop(row)) continue;
        const facts = requisites.get(label(row));
        if (statusOf(facts?.prereqs, available, equivalences).kind === "missing"
          || statusOf(facts?.coreqs, concurrent, equivalences).kind === "missing") ids.push(row.id);
      }
      for (const row of term.courses) if (row.key) taken.push({ label: label(row), term });
    }
    return ids;
  }
  for (const id of missing(upcoming)) problemIDs.add(id);
  if (!problemIDs.size) return { kind: "unchanged" };
  const planned = active.flatMap((home) => home.courses.map((row) => ({ row, home })));
  const eligible = planned.filter(({ row }) => row.key && !isCoop(row));
  const moving = new Set(eligible.filter(({ row }) => problemIDs.has(row.id)).map(({ row }) => row.id));
  if (!moving.size) return { kind: "unavailable" };
  let previous = 0;
  while (moving.size !== previous) {
    previous = moving.size;
    const keys = equivalences.expanding(new Set(eligible.filter(({ row }) => moving.has(row.id)).map(({ row }) => label(row))));
    for (const { row } of eligible) {
      const facts = requisites.get(label(row));
      if ([facts?.prereqs, facts?.coreqs].some((req) => req && referencedCourses(req).some((k) => keys.has(keyId(k))))) {
        moving.add(row.id);
      }
    }
  }
  const items: Item[] = eligible.filter(({ row }) => moving.has(row.id));
  const fixed = active.map((t) => ({ ...t, courses: t.courses.filter((r) => !moving.has(r.id)) }));
  const attributes = { ...input.attributes, nupaths: new Map(input.attributes.nupaths) };
  for (const [code, candidate] of candidates) {
    if (!attributes.nupaths.has(code)) attributes.nupaths.set(code, new Set(candidate.attributes));
  }
  const audit = requirements && runDegreeAudit(plan, requirements, equivalences, input.attributes);
  const milestone = requirements && findMilestone(plan, requirements, equivalences, input.attributes);
  const originalFinish = finishTerm(plan, milestone);
  const choices = audit ? items.map((item) => alternatives(item.row, audit, candidates)) : [];
  const first = active[0]!;
  const last = active[active.length - 1]!;
  const { summers, later, gaps } = additionalTerms(first, last, now, codes);

  function offered(row: DegreePlanCourse, term: DegreePlanTerm) {
    const catalog = catalogs.get(bannerCode(term));
    return catalog ? !!catalog.get(label(row))?.length : history.isLikelyOffered(row.key!, term.season) !== false;
  }

  function fits(term: DegreePlanTerm, context: DegreePlanTerm[]) {
    // Overlapping sessions share one credit load and one set of meeting times.
    const group = context.filter((t) => t.id === term.id || concurrentTerms(term, t));
    const courses = group.flatMap((t) => t.courses);
    if (courses.some(isCoop)) {
      if (courses.reduce((sum, r) => sum + (isCoop(r) ? 0 : r.credits), 0) > COOP_CLASS_CREDITS) return false;
    } else if (group.reduce((sum, t) => sum + termCredits(t), 0) > MAX_TERM_CREDITS) return false;
    const sections: SectionTime[][] = [];
    for (const t of group) {
      const catalog = catalogs.get(bannerCode(t));
      if (!catalog) continue;
      for (const r of t.courses) {
        if (!r.key || isCoop(r)) continue;
        const listed = catalog.get(label(r));
        if (listed?.length) sections.push(listed);
      }
    }
    return combinationFits(sections) === true;
  }

  // Fixed rows cannot be repaired by adding more courses to their semester.
  for (const term of fixed) {
    if (term.courses.some((r) => r.key && !isCoop(r) && !offered(r, term))) return { kind: "unavailable" };
    if (term.courses.some(isCoop) && !fits(term, [...started, ...fixed])) return { kind: "unavailable" };
  }

  function review(changes: Change[], limit: number): SearchResult | null {
    const next = applyChanges(plan, changes);
    if (next === plan) return null;
    if (requirements && audit && !preservesAudit(audit, runDegreeAudit(next, requirements, equivalences, attributes))) return null;
    const after = requirements && findMilestone(next, requirements, equivalences, attributes);
    if (milestone && !after) return null;
    const finish = finishTerm(next, after);
    if (finish && termSortKey(finish) > limit) return null;
    for (const change of changes) change.reason = description(change, reports, history, input, changes);
    const delayed = finish && originalFinish && chronological(finish, originalFinish) > 0;
    const late = changes.find((c) => originalFinish && chronological(c.to, originalFinish) > 0);
    let outcome = "Keeps the same finish.";
    if (finish && originalFinish) {
      const subject = after ? "Finishes after" : "Last planned semester is";
      const comparison = delayed ? ` instead of ${semesterName(originalFinish)}`
        : chronological(finish, originalFinish) === 0 ? ", the same as now" : "";
      outcome = `${subject} ${semesterName(finish)}${comparison}.`;
    }
    const lateRow = late?.replacement?.row ?? late?.row;
    const prereq = late && lateRow ? requisites.get(label(lateRow))?.prereqs : null;
    const needed = prereq && referencedCourses(prereq).find((key) => planned.some(({ row }) => label(row) === keyId(key)));
    let constraint = late?.reason;
    if (late && lateRow && needed && originalFinish) {
      // Blame the prerequisite only when it is still unmet at the original finish term.
      const finishStart = termApproximateWindow(bannerCode(originalFinish))?.start ?? Infinity;
      const taken = new Set(completed);
      for (const term of next.terms) {
        if ((termApproximateWindow(bannerCode(term))?.end ?? -Infinity) >= finishStart) continue;
        for (const row of term.courses) if (row.key) taken.add(label(row));
      }
      if (statusOf(prereq, taken, equivalences).kind === "missing") {
        constraint = `${label(lateRow)} needs ${keyId(needed)} in an earlier semester.`;
      }
    }
    const delay = delayed ? `${constraint ?? "The remaining courses need more time."} No earlier arrangement was found.` : null;
    const uncertain = new Set<string>();
    for (const term of next.terms) {
      if (past.some((t) => t.id === term.id)) continue;
      for (const row of term.courses) {
        if (!row.key || isCoop(row)) continue;
        if (!requisites.has(label(row)) || (!catalogs.has(bannerCode(term)) && history.isLikelyOffered(row.key, term.season) == null)) {
          uncertain.add(label(row));
        }
      }
    }
    return { kind: "proposal", changes, outcome, delay, uncertain: [...uncertain] };
  }

  // Iterative deepening minimizes changed rows within each phase. Domains
  // list the original semester first, then existing semesters before new ones.
  let remaining = nodeLimit;
  function search(variant: Item[], slots: DegreePlanTerm[], limit: number): SearchResult | null {
    const terms = [...started, ...slots].sort(chronological);
    const order = variant.map((item) => {
      const row = item.replacement?.row ?? item.row;
      const domain = slots.filter((t) => offered(row, t)).sort((a, b) =>
        Number(b.id === item.home.id) - Number(a.id === item.home.id)
        || Number(codes.has(bannerCode(b))) - Number(codes.has(bannerCode(a))) || chronological(a, b));
      return { item, row, domain };
    }).sort((a, b) => a.domain.length - b.domain.length);
    if (order.some((entry) => !entry.domain.length)) return null;
    const assigned = new Map<string, DegreePlanTerm>();

    function visit(index: number, budget: number): SearchResult | null {
      if (--remaining < 0) return { kind: "limit" };
      if (index === order.length) {
        const changes: Change[] = [];
        for (const { row, home, replacement } of variant) {
          const to = assigned.get(row.id)!;
          if (replacement || home.id !== to.id) {
            changes.push({ row, from: { ...home, courses: [] }, to: { ...to, courses: [] }, replacement, reason: "" });
          }
        }
        return review(changes, limit);
      }
      const { item, row, domain } = order[index]!;
      const pending = order.slice(index + 1).map((entry) => label(entry.row));
      for (const term of domain) {
        const cost = item.replacement || term.id !== item.home.id ? 1 : 0;
        if (cost > budget) continue;
        assigned.set(item.row.id, term);
        term.courses.push(row);
        const found = fits(term, terms) && !missing(terms, pending).length ? visit(index + 1, budget - cost) : null;
        term.courses.pop();
        assigned.delete(item.row.id);
        if (found) return found;
      }
      return null;
    }
    for (let budget = 1; budget <= order.length; budget++) {
      const found = visit(0, budget);
      if (found) return found;
    }
    return null;
  }

  const slots = [...fixed, ...gaps];
  for (const extra of [null, ...later]) {
    if (extra) slots.push(extra);
    const limit = termSortKey(extra ?? originalFinish ?? last);
    const ordinary = search(items, slots, limit);
    if (ordinary) return ordinary;
    const added = summers.filter((t) => termSortKey(t) <= limit && !slots.some((s) => s.id === t.id || chronological(t, s) === 0));
    const extended = [...slots, ...added];
    if (added.length) {
      const withSummer = search(items, extended, limit);
      if (withSummer) return withSummer;
    }
    for (const [index, replacements] of choices.entries()) {
      for (const replacement of replacements) {
        const variant = items.map((item, i) => i === index ? { ...item, replacement } : item);
        const found = search(variant, extended, limit);
        if (found) return found;
      }
    }
  }
  return { kind: "unavailable" };
}
