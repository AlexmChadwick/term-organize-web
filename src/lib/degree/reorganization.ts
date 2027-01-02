/**
 * Search and review for DegreePlanReorganization.swift.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { coursesBefore, planCourseRows, planEquivalences, statusOf } from "../degree-logic";
import { CourseEquivalences } from "../equivalences";
import { keyId, referencedCourses, type CourseKey, type Requisite } from "../models";
import { termSortKey, type DegreePlan, type DegreePlanCourse, type DegreePlanTerm, type PlanSeason, type ProgramRequirements } from "../requirements";
import { alternatives, type Candidate, type Replacement } from "./alternatives";
import { countedChecks, findMilestone, ruleResults, runDegreeAudit, statusIsSatisfied, type DegreeAudit, type DegreeMilestone } from "./audit";
import { assessPlan, bannerCode, concurrentTerms, hasEnded, hasStarted, isCoop, nextTermBoundary, semesterName, sessionsFit, type Catalogs, type SemesterReport } from "./feasibility";
import type { DegreeCourseAttributes } from "./nupath";
import { OfferingHistory, stableTermID, type OfferingHistoryJSON } from "./reordering";

interface Requisites {
  prereqs?: Requisite | null;
  coreqs?: Requisite | null;
}

export interface ReorganizationInput {
  plan: DegreePlan;
  now: number;
  catalogs: Catalogs;
  history: OfferingHistoryJSON;
  // The top-level record is the fallback when a term has no course details.
  requisites: Map<string, Requisites & { byTerm?: Map<string, Requisites> }>;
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
  | { kind: "proposal"; validUntil: number; changes: Change[]; outcome: string; delayed: boolean; delay: string | null; uncertain: string[] };

function chronological(a: DegreePlanTerm, b: DegreePlanTerm) {
  return termSortKey(a) - termSortKey(b);
}

function label(row: DegreePlanCourse) {
  return row.key ? keyId(row.key) : row.label;
}

function termRequisites(input: ReorganizationInput, term: DegreePlanTerm, row: DegreePlanCourse) {
  return input.requisites.get(label(row))?.byTerm?.get(bannerCode(term));
}

function requisitesFor(input: ReorganizationInput, term: DegreePlanTerm, row: DegreePlanCourse) {
  const record = input.requisites.get(label(row));
  // A detailed record with no requirements is conclusive for this semester.
  return record?.byTerm?.get(bannerCode(term)) ?? record;
}

function mismatchReason(
  kind: keyof Requisites, name: string, from: DegreePlanTerm, to: DegreePlanTerm,
  source: Requisites | undefined, destination: Requisites | undefined, originallyUnmet: boolean,
) {
  const noun = kind === "prereqs" ? "prerequisites" : "corequisites";
  const fromName = semesterName(from);
  const dest = semesterName(to);
  if (!destination) {
    return source
      ? `${fromName} lists ${noun} ${originallyUnmet ? "this plan does not meet" : `not met in ${dest}`}. ${dest} requisites are not available yet.`
      : `${fromName} and ${dest} requisites are not available yet.`;
  }
  if (!destination[kind]) {
    return source
      ? `${fromName} lists ${noun} for ${name}. ${dest} lists none.`
      : `${fromName} requisites are not available yet. ${dest} lists no ${noun} for ${name}.`;
  }
  if (!source) return `${fromName} requisites are not available yet. ${dest} has stored ${noun} for ${name}.`;
  return `${fromName} and ${dest} list different ${noun} for ${name}.`;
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

function searchCalendar(first: DegreePlanTerm, finish: DegreePlanTerm, now: number, active: DegreePlanTerm[]) {
  const gaps: DegreePlanTerm[] = [];
  const summers: DegreePlanTerm[] = [];
  const taken = new Set(active.map(bannerCode));
  const later = active.filter((term) => chronological(term, finish) > 0);
  const seasons: PlanSeason[] = ["spring", "summerA", "summerFull", "summerB", "fall"];
  // Count only new semesters after the original finish. Full Summer shares Summer A's start.
  // Once the count runs out, an absent full Summer is still tried when it starts no later
  // than the last finish, for example when Summer A of that year already exists.
  let remaining = 8;
  const lastYear = Math.max(first.year, ...later.map((term) => term.year));
  for (let year = first.year; year <= 9999 && (remaining > 0 || year <= lastYear); year++) {
    for (const season of seasons) {
      const term = newTerm(season, year);
      // Full Summer starts with Summer A, so compare against Summer A's key.
      if (!remaining && (season !== "summerFull" || termSortKey(newTerm("summerA", year)) > Math.max(...later.map(termSortKey)))) continue;
      if (taken.has(bannerCode(term)) || chronological(term, first) < 0 || hasEnded(term, now) || hasStarted(term, now)) continue;
      (season.startsWith("summer") ? summers : gaps).push(term);
      if (chronological(term, finish) > 0) {
        later.push(term);
        if (season !== "summerFull") remaining--;
      }
    }
  }
  const limits = [finish, ...later.sort(chronological)].map(termSortKey);
  return { summers, limits, gaps };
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

/** True when the requisite is still unmet for a course placed in the destination of the proposed plan. */
function unmetAtDestination(
  requisite: Requisite, kind: keyof Requisites, next: DegreePlan, to: DegreePlanTerm, equivalences: CourseEquivalences,
) {
  const taken = coursesBefore(next, next.terms.findIndex((term) => term.id === to.id));
  if (kind === "coreqs") {
    for (const other of next.terms) {
      if (!concurrentTerms(to, other)) continue;
      for (const row of other.courses) if (row.key) taken.add(keyId(row.key));
    }
  }
  return statusOf(requisite, taken, equivalences).kind === "missing";
}

function description(
  change: Change, reports: SemesterReport[], history: OfferingHistory, input: ReorganizationInput,
  changes: Change[], unmet: keyof Requisites | undefined, next: DegreePlan, equivalences: CourseEquivalences,
) {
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
  const needs = requisitesFor(input, from, row);
  const source = termRequisites(input, from, row);
  const destination = termRequisites(input, to, row);
  if (needs?.prereqs && unmet !== "coreqs") {
    if (destination && !destination.prereqs) return mismatchReason("prereqs", name, from, to, source, destination, unmet === "prereqs");
    const original = referencedCourses(needs.prereqs).map(keyId);
    const moved = changes.filter((c) => !c.replacement && original.includes(label(c.row)));
    const prereqs = requisitesFor(input, to, row)?.prereqs;
    const required = prereqs ? referencedCourses(prereqs).map(keyId) : [];
    const earlier = moved.find((c) => required.includes(label(c.row)) && chronological(c.to, to) < 0 && !concurrentTerms(c.to, to));
    if (earlier) return `${label(earlier.row)} moved, so ${name} moved to ${dest} to come after it.`;
    if (source && !destination && !unmetAtDestination(needs.prereqs, "prereqs", next, to, equivalences)) {
      const dependent = moved.find((c) => (chronological(c.to, from) >= 0 || concurrentTerms(c.to, from))
        && chronological(c.to, to) < 0 && !concurrentTerms(c.to, to));
      if (dependent && unmetAtDestination(needs.prereqs, "prereqs", next, from, equivalences)) {
        return `${semesterName(from)} lists ${label(dependent.row)} as a prerequisite for ${name}. ${dest} requisites are not available yet.`;
      }
    }
    // The original prerequisites are still unmet at the destination, so its own or fallback record allowed the move.
    if (unmet === "prereqs") {
      return unmetAtDestination(needs.prereqs, "prereqs", next, to, equivalences)
        ? mismatchReason("prereqs", name, from, to, source, destination, true)
        : `${name} needs its prerequisites in an earlier semester.`;
    }
    if (moved.some((c) => !required.includes(label(c.row)))
      && ((source && destination) || unmetAtDestination(needs.prereqs, "prereqs", next, to, equivalences))) {
      return mismatchReason("prereqs", name, from, to, source, destination, false);
    }
  }
  if (needs?.coreqs) {
    if (destination && !destination.coreqs) return mismatchReason("coreqs", name, from, to, source, destination, unmet === "coreqs");
    if (unmetAtDestination(needs.coreqs, "coreqs", next, to, equivalences)) {
      return mismatchReason("coreqs", name, from, to, source, destination, unmet === "coreqs");
    }
    return `${name} needs its corequisites by ${dest}.`;
  }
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
  const completed = [...plan.completed, ...past.flatMap((t) => t.courses)];
  const problemIDs = new Set(reports.flatMap((report) => report.coursesToMove));

  // A pending course might still be placed before a dependent. Check again
  // with no pending rows at every leaf, including all the fixed courses.
  // A prerequisite counts only when its term ends before the dependent's term
  // starts; overlapping sessions such as full Summer are concurrent, not sequential.
  function missing(terms: DegreePlanTerm[], pending: string[] = []) {
    const tentative = { ...plan, completed, terms };
    const unmet = new Map<string, keyof Requisites>();
    for (const [index, term] of terms.entries()) {
      if (!term.courses.length) continue;
      const available = coursesBefore(tentative, index);
      for (const course of pending) available.add(course);
      const concurrent = new Set(available);
      for (const other of terms) {
        if (!other.courses.length || !concurrentTerms(term, other)) continue;
        for (const row of other.courses) if (row.key) concurrent.add(label(row));
      }
      for (const row of term.courses) {
        if (!row.key || isCoop(row)) continue;
        const facts = requisitesFor(input, term, row);
        if (statusOf(facts?.prereqs, available, equivalences).kind === "missing") unmet.set(row.id, "prereqs");
        else if (statusOf(facts?.coreqs, concurrent, equivalences).kind === "missing") unmet.set(row.id, "coreqs");
      }
    }
    return unmet;
  }
  const originalMissing = missing(upcoming);
  for (const id of originalMissing.keys()) problemIDs.add(id);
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
      if (!facts || moving.has(row.id)) continue;
      // The destination is still unknown. Include dependents from every term.
      const records = [facts, ...(facts.byTerm?.values() ?? [])];
      if (records.some(({ prereqs, coreqs }) => [prereqs, coreqs].some((req) =>
        req && referencedCourses(req).some((k) => keys.has(keyId(k)))))) moving.add(row.id);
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
  // A fixed session can still be followed by an unplanned, joinable session.
  const first = upcoming[0]!;
  const last = active[active.length - 1]!;
  const { summers, limits, gaps } = searchCalendar(first, originalFinish ?? last, now, active);

  function offered(row: DegreePlanCourse, term: DegreePlanTerm) {
    const catalog = catalogs.get(bannerCode(term));
    return catalog ? !!catalog.get(label(row))?.length : history.isLikelyOffered(row.key!, term.season) !== false;
  }

  // Fixed rows cannot be repaired by adding more courses to their semester.
  for (const term of fixed) {
    if (term.courses.some((r) => r.key && !isCoop(r) && !offered(r, term))) return { kind: "unavailable" };
    if (term.courses.some(isCoop)) {
      const fits = sessionsFit(term, [...started, ...fixed], catalogs);
      if (fits === null) return { kind: "limit" };
      if (!fits) return { kind: "unavailable" };
    }
  }

  function review(changes: Change[], limit: number): SearchResult | null {
    const next = applyChanges(plan, changes);
    if (next === plan) return null;
    // Placement checks only visit destinations. A source may still overlap a
    // started term even if every change went to a different semester.
    if (started.length) {
      const sessions = next.terms.filter((t) => t.courses.length && !hasEnded(t, now));
      for (const term of sessions) {
        if (hasStarted(term, now) || !started.some((t) => concurrentTerms(t, term))) continue;
        const fits = sessionsFit(term, sessions, catalogs);
        if (fits === null) return { kind: "limit" };
        if (!fits) return null;
      }
    }
    if (requirements && audit && !preservesAudit(audit, runDegreeAudit(next, requirements, equivalences, attributes))) return null;
    const after = requirements && findMilestone(next, requirements, equivalences, attributes);
    if (milestone && !after) return null;
    const finish = finishTerm(next, after);
    if (finish && termSortKey(finish) > limit) return null;
    for (const change of changes) {
      change.reason = description(change, reports, history, input, changes, originalMissing.get(change.row.id), next, equivalences);
    }
    const delayed = !!finish && !!originalFinish && chronological(finish, originalFinish) > 0;
    const late = changes.find((c) => originalFinish && chronological(c.to, originalFinish) > 0);
    let outcome = "Keeps the same finish.";
    if (finish && originalFinish) {
      const subject = after ? "Finishes after" : "Last planned semester is";
      const comparison = delayed ? ` instead of ${semesterName(originalFinish)}`
        : chronological(finish, originalFinish) === 0 ? ", the same as now" : "";
      outcome = `${subject} ${semesterName(finish)}${comparison}.`;
    }
    const lateRow = late?.replacement?.row ?? late?.row;
    let delay: string | null = null;
    if (delayed && lateRow) {
      const beforeFinish = coursesBefore(next, next.terms.findIndex((term) => term.id === originalFinish.id));
      const status = statusOf(requisitesFor(input, originalFinish, lateRow)?.prereqs, beforeFinish, equivalences);
      if (status.kind === "missing") {
        const prereqs = requisitesFor(input, originalFinish, lateRow)?.prereqs;
        if (prereqs && unmetAtDestination(prereqs, "prereqs", next, late!.to, equivalences)) {
          const sameSource = !late!.replacement && late!.from.id === originalFinish.id && originalMissing.get(late!.row.id) === "prereqs";
          const source = termRequisites(input, originalFinish, lateRow);
          const destination = termRequisites(input, late!.to, lateRow);
          delay = mismatchReason("prereqs", label(lateRow), originalFinish, late!.to, source, destination, sameSource);
        } else {
          delay = `${label(lateRow)} needs ${status.text} in an earlier semester.`;
        }
        if (late?.reason === delay) delay = null;
      }
    }
    const uncertain = new Set<string>();
    for (const term of next.terms) {
      if (past.some((t) => t.id === term.id)) continue;
      for (const row of term.courses) {
        if (!row.key || isCoop(row)) continue;
        const record = requisites.get(label(row));
        if (!record || (record.byTerm && !record.byTerm.has(bannerCode(term)))
          || (!catalogs.has(bannerCode(term)) && history.isLikelyOffered(row.key, term.season) == null)) {
          uncertain.add(label(row));
        }
      }
    }
    return {
      kind: "proposal", validUntil: nextTermBoundary(next.terms, now),
      changes, outcome, delayed, delay, uncertain: [...uncertain],
    };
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
        const fits = sessionsFit(term, terms, catalogs);
        const found = fits && !missing(terms, pending).size ? visit(index + 1, budget - cost) : null;
        term.courses.pop();
        assigned.delete(item.row.id);
        if (fits === null) return { kind: "limit" };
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

  for (const limit of limits) {
    // An audit may finish before the last course, so keep those existing slots.
    const existing = milestone ? fixed : fixed.filter((t) => termSortKey(t) <= limit);
    const slots = [...existing, ...gaps.filter((t) => termSortKey(t) <= limit)];
    const ordinary = search(items, slots, limit);
    if (ordinary) return ordinary;
    const added = summers.filter((t) => termSortKey(t) <= limit);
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
