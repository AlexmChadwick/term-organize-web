/**
 * Semester-move suggestions for a degree plan, using offering history.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Port of Logic/Schedule/ScheduleReorderSuggestions.swift. The first request asks when the
 * blocking courses are taught. Later semesters are looked up only when a simple move is not enough.
 */

import {
  OfferingHistory,
  applyReorderSuggestion,
  reorderSuggestions,
  type PrerequisiteLookup,
  type ReorderSuggestion,
} from "@/lib/degree/reordering";
import { CourseEquivalences } from "@/lib/equivalences";
import type { CourseKey } from "@/lib/models";
import { keyId, sameKey } from "@/lib/models";
import { sortPlanTerms, type DegreePlan, type DegreePlanTerm } from "@/lib/requirements";
import { applyCourseMoves, type SectionCatalog } from "@/lib/schedule/pins";
import type { SchedulePlan } from "@/lib/user";

export interface MoveOption {
  id: string;
  title: string;
  reasons: string[];
  addsSemester: boolean;
  movedAway: CourseKey[];
  /** Parallel to `movedAway`. A CRN names the pinned entry to take out of the schedule. */
  movedAwayCRNs?: (string | null)[];
  movedIn: CourseKey[];
  suggestion: ReorderSuggestion;
  appliedText: string;
}

const historyCache = new Map<string, { at: number; history: OfferingHistory }>();

export async function fetchOfferingHistory(keys: readonly CourseKey[]): Promise<OfferingHistory> {
  const ids = [...new Set(keys.map((key) => keyId(key)))].sort();
  if (!ids.length) return OfferingHistory.empty();
  const cacheKey = ids.join("|");
  const hit = historyCache.get(cacheKey);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.history;
  try {
    const res = await fetch("/api/banner/offerings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keys: ids }),
    });
    if (!res.ok) return OfferingHistory.empty();
    const history = OfferingHistory.fromJSON(await res.json());
    historyCache.set(cacheKey, { at: Date.now(), history });
    return history;
  } catch {
    return OfferingHistory.empty();
  }
}

function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function reorderOption(suggestion: ReorderSuggestion, originID: string): MoveOption {
  const away = suggestion.moves.filter((move) => move.from === originID);
  const movedAway = away.map((move) => move.course);
  const movedAwayCRNs = away.map((move) => move.crn?.trim() || null);
  const movedIn = suggestion.moves.filter((move) => move.to === originID).map((move) => move.course);
  return {
    id: suggestion.id,
    title: suggestion.title,
    reasons: suggestion.reasons,
    addsSemester: suggestion.addsSemester != null,
    movedAway,
    movedAwayCRNs,
    movedIn,
    suggestion,
    appliedText: suggestion.title.startsWith("Move ") ? `Moved ${suggestion.title.slice("Move ".length)}` : "Updated your degree plan",
  };
}

/** Preview the same immutable edit that the schedule screen will save. */
export function previewScheduleMove(
  plan: SchedulePlan,
  option: MoveOption,
  catalog: SectionCatalog,
) {
  const next = applyCourseMoves(plan, option.movedAway, option.movedIn, catalog, option.movedAwayCRNs);
  // Unchanged rows retain their identity even when two entries share a course number.
  const removed = plan.courses.filter((row) => !next.courses.includes(row));
  const added = next.courses.filter((row) => !plan.courses.includes(row));
  const warnings: string[] = [];
  for (const row of removed) {
    const crn = row.pinnedCRN;
    if (!crn) continue;
    const section = catalog.sectionByCRN(crn);
    if (!section || sameKey(section, row.key)) continue;
    if (plan.selectedCRNs.includes(crn) && !next.selectedCRNs.includes(crn)) {
      warnings.push(`CRN ${crn} now belongs to ${keyId(section)}. It will be removed from the selected sections.`);
    } else if (next.courses.some((other) => sameKey(section, other.key))) {
      warnings.push(`CRN ${crn} now belongs to ${keyId(section)}. Its selection and favorites stay unchanged.`);
    }
  }
  const lostFavorites = plan.favoriteCombinations.length - next.favoriteCombinations.length;
  if (lostFavorites) warnings.push(lostFavorites === 1 ? "Removes 1 favorite combination." : `Removes ${lostFavorites} favorite combinations.`);
  option.movedAway.forEach((key, index) => {
    const crn = option.movedAwayCRNs?.[index];
    if (!crn || removed.some((row) => sameKey(row.key, key) && row.pinnedCRN === crn)) return;
    const pins = next.courses.flatMap((row) => sameKey(row.key, key) && row.pinnedCRN ? [`CRN ${row.pinnedCRN}`] : []);
    const kept = pins.length ? ` The schedule keeps ${listNames(pins)}.` : "";
    warnings.push(`${keyId(key)} (CRN ${crn}) has no matching pin on this schedule.${kept}`);
  });
  const parts: string[] = [];
  if (removed.length) {
    const names = removed.map((row) => row.pinnedCRN ? `${keyId(row.key)} (CRN ${row.pinnedCRN})` : keyId(row.key));
    parts.push(`${listNames(names)} ${removed.length === 1 ? "comes" : "come"} out of this schedule.`);
  }
  if (added.length) {
    parts.push(`${listNames(added.map((row) => keyId(row.key)))} will be added to this schedule.`);
  }
  return { next, effect: parts.join(" ") || "This schedule stays unchanged.", warnings };
}

export async function loadSemesterMoves(options: {
  plan: DegreePlan;
  termID: string;
  blocking: readonly CourseKey[];
  prerequisites: PrerequisiteLookup | Promise<PrerequisiteLookup>;
  equivalences?: CourseEquivalences | Promise<CourseEquivalences>;
}): Promise<{ options: MoveOption[]; historyKnown: boolean }> {
  const plan = structuredClone(options.plan);
  sortPlanTerms(plan);
  const originIndex = plan.terms.findIndex((term) => term.id === options.termID);
  const origin = plan.terms[originIndex];
  if (!origin) return { options: [], historyKnown: true };
  const inSemester = new Set(origin.courses.flatMap((course) => (course.key ? [keyId(course.key)] : [])));
  const candidates = options.blocking.filter((key) => inSemester.has(keyId(key)));
  if (!candidates.length) return { options: [], historyKnown: true };

  const historyPromise = fetchOfferingHistory(candidates);
  const [prerequisites, equivalences, historyStart] = await Promise.all([
    Promise.resolve(options.prerequisites),
    Promise.resolve(options.equivalences ?? CourseEquivalences.none()),
    historyPromise,
  ]);
  let history = historyStart;
  const later = plan.terms.slice(originIndex + 1).flatMap((term) => term.courses.flatMap((course) => (course.key ? [course.key] : [])));
  const ask = (known: OfferingHistory) =>
    reorderSuggestions({
      plan: options.plan,
      termID: options.termID,
      blocking: candidates,
      history: known,
      prerequisites,
      equivalences,
    });
  let found = ask(history);
  if (found.some((suggestion) => suggestion.moves.length === 1)) found = found.filter((suggestion) => suggestion.moves.length === 1);
  else if (later.length) {
    history = history.merging(await fetchOfferingHistory(later));
    found = ask(history);
  }
  return { options: found.map((suggestion) => reorderOption(suggestion, origin.id)), historyKnown: history.checkedTerms.length > 0 };
}

export function applyMoveToPlan(suggestion: ReorderSuggestion, plan: DegreePlan): DegreePlan {
  const next = structuredClone(plan);
  applyReorderSuggestion(suggestion, next);
  return next;
}

export type { DegreePlanTerm };
