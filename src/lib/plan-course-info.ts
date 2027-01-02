/**
 * Browser cache of Banner catalog entries for courses the open term does not list.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * The lookup itself runs on the server (`/api/banner/course-info`). This module remembers
 * the answers and turns them into prerequisite lookups, NUpath attributes, and the
 * "counts as" questions the degree plan asks.
 */

"use client";

import { COURSE_KEY_LIMIT } from "@/lib/course-catalog-limits";
import type { CourseCatalogLookup } from "@/lib/course-catalog-lookup";
import { CourseEquivalences, equivalencesFromDeclarations } from "@/lib/equivalences";
import {
  buildDegreeEquivalencePrompts,
  decodeDismissed,
  DISMISSED_EQUIVALENCE_KEY,
  dismissPair,
  planCourseKeys,
  uniquePlanKeys,
  type DegreeEquivalencePrompts,
  rankEquivalenceSuggestions,
  type PrerequisiteEvidence,
} from "@/lib/degree/suggestions";
import type { CourseKey, Requisite } from "@/lib/models";
import { keyId, offeringTermLabel, parseCourseKey } from "@/lib/models";
import type { DegreePlan } from "@/lib/requirements";
import { useEffect, useMemo, useState } from "react";

export interface CatalogEntry {
  key: CourseKey;
  title: string;
  minCredits: number | null;
  maxCredits: number | null;
  prerequisites: Requisite | null;
  corequisites: Requisite | null;
  equivalents: CourseKey[];
  sourceTerm: string;
  isRetired: boolean | null;
  fetchedAt: number;
}

export type CatalogCourseState = "unknown" | "loading" | "found" | "notFound" | "failed";

interface CourseAnswer {
  kind: "found" | "notFound" | "failed";
  info?: CatalogEntry;
  evidence?: { at: number; value: PrerequisiteEvidence | null };
}

interface AttributeAnswer {
  type: "found" | "notFound" | "failed";
  codes?: string[];
  term?: string;
}

export interface CourseFactsRequest {
  keys: readonly CourseKey[];
  attributes: boolean;
  suggest: boolean;
}

interface Memory {
  courses: Map<string, CourseAnswer>;
  attributes: Map<string, AttributeAnswer>;
  equivalences: CourseEquivalences;
  at: Map<string, number>;
}

const memory: Memory = {
  courses: new Map(),
  attributes: new Map(),
  equivalences: CourseEquivalences.none(),
  at: new Map(),
};

const listeners = new Set<() => void>();
const invalidations = new Set<() => void>();
let generation = 0;

function notify(): void {
  generation += 1;
  for (const listener of listeners) listener();
}

/** Calls back when a prerequisite-only lookup dropped evidence because the course facts changed. */
function onEvidenceInvalidated(listener: () => void): () => void {
  invalidations.add(listener);
  return () => {
    invalidations.delete(listener);
  };
}

const COURSE_TTL = 5 * 60_000;
const RETRY_DELAY = 60_000;

function needsCourse(id: string, now: number): boolean {
  const answer = memory.courses.get(id);
  if (!answer) return true;
  const age = now - (memory.at.get(id) ?? 0);
  return age >= (answer.kind === "failed" ? RETRY_DELAY : COURSE_TTL);
}

// Prerequisite-only lookups refresh course facts without renewing suggestion evidence.
function freshEvidence(id: string, now: number) {
  const evidence = memory.courses.get(id)?.evidence;
  return evidence && now - evidence.at < COURSE_TTL ? evidence : undefined;
}

function sameFacts(previous: CourseAnswer, next: { kind: string; info?: CatalogEntry }): boolean {
  if (previous.kind !== next.kind) return false;
  const a = previous.info;
  const b = next.info;
  if (!a || !b) return a === b;
  // `fetchedAt` changes on every lookup and says nothing about the course.
  return JSON.stringify([a.title, a.minCredits, a.maxCredits, a.prerequisites, a.corequisites, a.equivalents, a.sourceTerm, a.isRetired])
    === JSON.stringify([b.title, b.minCredits, b.maxCredits, b.prerequisites, b.corequisites, b.equivalents, b.sourceTerm, b.isRetired]);
}

function nextEvidenceDelay(keys: readonly CourseKey[], startedAt: number): number {
  const now = Date.now();
  let delay = COURSE_TTL;
  for (const key of keys) {
    const evidence = memory.courses.get(keyId(key))?.evidence;
    const expiresAt = evidence ? evidence.at + COURSE_TTL : 0;
    // Retry missing answers later. A cache hit can expire while another course loads.
    delay = Math.min(delay, expiresAt > startedAt ? expiresAt - now : RETRY_DELAY);
  }
  return Math.max(0, delay);
}

export function factsSignature(request: CourseFactsRequest): string {
  return JSON.stringify({
    keys: uniquePlanKeys(request.keys).map(keyId).sort(),
    attributes: request.attributes,
    suggest: request.suggest,
  });
}

const inflight = new Map<string, Promise<CourseFactsSnapshot>>();
const loadingIds = new Set<string>();

export interface CourseFactsSnapshot {
  tick: number;
  requisite(key: CourseKey): Requisite | null | undefined;
  state(key: CourseKey): CatalogCourseState;
  info(key: CourseKey): CatalogEntry | null;
  /** True only when an older catalog lists the course. Null when Banner has not said. */
  isRetired(key: CourseKey): boolean | null;
  retiredNote(key: CourseKey): string | null;
  attribute(key: CourseKey): AttributeAnswer | null;
  equivalences: CourseEquivalences;
  hasSuggestionAnswer(key: CourseKey): boolean;
  evidence(key: CourseKey): PrerequisiteEvidence | null;
  suggestionTitle(key: CourseKey): string | undefined;
  dismissed: ReadonlySet<string>;
  dismiss(course: CourseKey, countsAs: CourseKey): void;
}

function dismissedSet(): Set<string> {
  if (typeof localStorage === "undefined") return new Set();
  return decodeDismissed(localStorage.getItem(DISMISSED_EQUIVALENCE_KEY) ?? "");
}

export function snapshotCourseFacts(pending: ReadonlySet<string> = new Set()): CourseFactsSnapshot {
  const tick = generation;
  return {
    tick,
    requisite(key) {
      const answer = memory.courses.get(keyId(key));
      if (!answer || answer.kind !== "found" || !answer.info) return undefined;
      return answer.info.prerequisites;
    },
    state(key) {
      const id = keyId(key);
      const answer = memory.courses.get(id);
      if (answer?.kind === "found" && answer.info) return "found";
      if (answer?.kind === "notFound") return "notFound";
      if (answer?.kind === "failed") return "failed";
      if (pending.has(id) || loadingIds.has(id)) return "loading";
      return "unknown";
    },
    info(key) {
      const answer = memory.courses.get(keyId(key));
      return answer?.kind === "found" ? (answer.info ?? null) : null;
    },
    isRetired(key) {
      const answer = memory.courses.get(keyId(key));
      if (!answer || answer.kind !== "found" || !answer.info) return null;
      return answer.info.isRetired === true;
    },
    retiredNote(key) {
      const answer = memory.courses.get(keyId(key));
      if (!answer || answer.kind !== "found" || answer.info?.isRetired !== true) return null;
      return `No longer offered; last listed ${offeringTermLabel(answer.info.sourceTerm)}`;
    },
    attribute(key) {
      return memory.attributes.get(keyId(key)) ?? null;
    },
    equivalences: memory.equivalences,
    // Age triggers a lookup. Keep the last ranking until a response replaces or invalidates it.
    hasSuggestionAnswer(key) {
      // A null value is a complete answer and still supplies a title for other courses.
      return memory.courses.get(keyId(key))?.evidence !== undefined;
    },
    evidence(key) {
      return memory.courses.get(keyId(key))?.evidence?.value ?? null;
    },
    suggestionTitle(key) {
      const answer = memory.courses.get(keyId(key));
      return answer?.evidence ? answer.info?.title : undefined;
    },
    dismissed: dismissedSet(),
    dismiss(course, countsAs) {
      if (typeof localStorage === "undefined") return;
      const raw = localStorage.getItem(DISMISSED_EQUIVALENCE_KEY) ?? "";
      localStorage.setItem(DISMISSED_EQUIVALENCE_KEY, dismissPair(course, countsAs, raw));
      notify();
    },
  };
}

const emptyPending = new Set<string>();

/** Drops a failed answer so the next load asks Banner again. */
export function retryCourseFacts(request: CourseFactsRequest): Promise<CourseFactsSnapshot> {
  for (const key of request.keys) {
    const id = keyId(key);
    if (memory.courses.get(id)?.kind === "failed") {
      memory.courses.delete(id);
      memory.at.delete(id);
    }
  }
  return loadCourseFacts(request);
}

export function loadCourseFacts(request: CourseFactsRequest): Promise<CourseFactsSnapshot> {
  const signature = factsSignature(request);
  const running = inflight.get(signature);
  if (running) return running;
  const job = loadCourseFactsOnce(request).finally(() => {
    inflight.delete(signature);
  });
  inflight.set(signature, job);
  return job;
}

async function fetchCourseBatch({ keys, attributes, suggest }: CourseFactsRequest): Promise<CourseCatalogLookup> {
  // Imported keys may have extra properties. Only send the two catalog fields.
  const res = await fetch("/api/banner/course-info", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      keys: keys.map(({ subject, number }) => ({ subject, number })),
      attributes,
      suggest,
    }),
  });
  if (!res.ok) throw new Error("Banner's course catalog did not answer.");
  return res.json();
}

async function loadCourseFactsOnce(request: CourseFactsRequest): Promise<CourseFactsSnapshot> {
  const now = Date.now();
  const missing = uniquePlanKeys(request.keys).filter((key) => {
    const id = keyId(key);
    return needsCourse(id, now)
      || (request.suggest && !freshEvidence(id, now))
      || (request.attributes && !memory.attributes.has(id));
  });
  if (!missing.length) return snapshotCourseFacts();

  for (const key of missing) loadingIds.add(keyId(key));
  notify();
  try {
    const batches: CourseCatalogLookup[] = [];
    for (let i = 0; i < missing.length; i += COURSE_KEY_LIMIT) {
      const keys = missing.slice(i, i + COURSE_KEY_LIMIT);
      try {
        batches.push(await fetchCourseBatch({ ...request, keys }));
      } catch {
        batches.push({
          courses: keys.map((key) => ({ id: keyId(key), kind: "failed" })),
          attributes: [],
          equivalences: [],
        });
      }
    }

    const complete = batches.every((body) => body.courses?.every((course) => course.kind !== "failed"));
    const stamp = Date.now();
    let invalidated = false;
    for (const body of batches) {
      for (const course of body.courses ?? []) {
        const previous = memory.courses.get(course.id);
        if (course.kind === "failed" && previous && previous.kind !== "failed") {
          // Keep the last successful facts and timestamp. A suggestion lookup retries its own evidence.
          // A prerequisite-only lookup says nothing about evidence, so it leaves it alone.
          if (request.suggest) previous.evidence = undefined;
          continue;
        }
        // A missing title can change every ranking. Keep successful facts, but
        // leave evidence undefined so the next suggestion lookup retries.
        let evidence: CourseAnswer["evidence"];
        if (request.suggest) {
          evidence = complete && course.evidence !== undefined ? { at: stamp, value: course.evidence } : undefined;
        } else if (previous?.evidence && sameFacts(previous, course)) {
          // Same facts: keep the evidence and its timestamp, so an old ranking is not renewed.
          evidence = previous.evidence;
        } else {
          evidence = undefined;
          invalidated ||= previous?.evidence !== undefined;
        }
        memory.courses.set(course.id, { kind: course.kind, info: course.info, evidence });
        memory.at.set(course.id, stamp);
      }
      if (request.attributes) {
        for (const attribute of body.attributes ?? []) memory.attributes.set(attribute.id, attribute);
      }
    }
    // Public groups can satisfy the audit even while suggestion rankings are incomplete.
    const groups = new CourseEquivalences(batches.flatMap((body) => body.equivalences ?? []));
    memory.equivalences = complete ? groups : memory.equivalences.merging(groups);
    if (invalidated) for (const listener of [...invalidations]) listener();
  } finally {
    for (const key of missing) loadingIds.delete(keyId(key));
  }
  notify();
  return snapshotCourseFacts();
}

export function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/**
 * Loads the request, then reloads suggestion evidence when it expires, when a retry is due
 * or when a prerequisite-only lookup dropped it. Returns a function that stops all of that.
 */
export function keepFactsFresh(request: CourseFactsRequest, onLoaded: () => void): () => void {
  let cancel = false;
  let running = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    const startedAt = Date.now();
    running = true;
    again = false;
    void loadCourseFacts(request).finally(() => {
      running = false;
      if (cancel) return;
      onLoaded();
      if (request.suggest && request.keys.length) {
        timer = setTimeout(refresh, again ? 0 : nextEvidenceDelay(request.keys, startedAt));
      }
    });
  };
  timer = setTimeout(refresh, 250);
  const stopListening = request.suggest
    ? onEvidenceInvalidated(() => {
      if (running) {
        // The running lookup may have started before the evidence was dropped.
        again = true;
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(refresh, 0);
    })
    : () => {};
  return () => {
    cancel = true;
    clearTimeout(timer);
    stopListening();
  };
}

/** The degree plan's catalog facts. A null request reads whatever is already cached. */
export function useCourseFacts(request: CourseFactsRequest | null): CourseFactsSnapshot {
  const signature = request ? factsSignature(request) : "";
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const onChange = () => setTick((value) => value + 1);
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, []);
  useEffect(() => {
    if (!request || !signature) return;
    return keepFactsFresh(request, () => setTick((value) => value + 1));
    // The signature is the request. A new object with the same courses does not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
  // `tick` changes when the shared cache does. The snapshot reads that cache.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => snapshotCourseFacts(emptyPending), [tick]);
}

export function promptsForPlan(options: {
  plan: DegreePlan;
  listed: readonly CourseKey[];
  facts: CourseFactsSnapshot;
  catalogTitles?: Readonly<Record<string, string>>;
}): DegreeEquivalencePrompts {
  const { plan, facts, catalogTitles = {} } = options;
  const planKeys = planCourseKeys(plan);
  // A new plan course can outrank a cached match for any retired course.
  const titlesReady = planKeys.every(facts.hasSuggestionAnswer);
  const eligible = new Set([...planKeys, ...options.listed].map(keyId));
  const known = facts.equivalences.merging(equivalencesFromDeclarations(plan.courseEquivalences));
  const titles = new Map<string, string>();
  for (const row of [...plan.completed, ...plan.terms.flatMap((term) => term.courses)]) {
    if (row.key && row.title.trim() && !titles.has(keyId(row.key))) titles.set(keyId(row.key), row.title);
  }
  const titleCandidates = [...planKeys, ...Object.keys(catalogTitles).flatMap((code) => parseCourseKey(code) ?? [])];
  return buildDegreeEquivalencePrompts({
    planKeys,
    listed: options.listed,
    eligible,
    dismissed: facts.dismissed,
    suggestions(retired) {
      if (!titlesReady) return [];
      const evidence = facts.evidence(retired);
      if (!evidence) return [];
      return rankEquivalenceSuggestions(evidence, {
        retired,
        known,
        titleCandidates,
        title: (key) => catalogTitles[keyId(key)]?.trim() || facts.suggestionTitle(key)?.trim() || titles.get(keyId(key)),
      });
    },
  });
}
