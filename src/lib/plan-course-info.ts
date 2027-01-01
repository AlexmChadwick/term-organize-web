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

import { COURSE_INFO_LIMIT } from "./banner-limits";
import { CourseEquivalences, equivalencesFromDeclarations } from "@/lib/equivalences";
import {
  buildDegreeEquivalencePrompts,
  decodeDismissed,
  DISMISSED_EQUIVALENCE_KEY,
  dismissPair,
  planCourseKeys,
  type DegreeEquivalencePrompts,
  rankEquivalenceSuggestions,
  type PrerequisiteEvidence,
} from "@/lib/degree/suggestions";
import type { CourseKey, Requisite } from "@/lib/models";
import { keyId, offeringTermLabel, parseCourseKey } from "@/lib/models";
import { catalogKey } from "@/lib/privacy";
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
  evidence?: PrerequisiteEvidence | null;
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
  equivalenceGroups: CourseKey[][];
  at: Map<string, number>;
}

const memory: Memory = {
  courses: new Map(),
  attributes: new Map(),
  equivalenceGroups: [],
  at: new Map(),
};

const listeners = new Set<() => void>();
let generation = 0;

function notify(): void {
  generation += 1;
  for (const listener of listeners) listener();
}

function needsCourse(id: string, now: number): boolean {
  const answer = memory.courses.get(id);
  if (!answer) return true;
  const age = now - (memory.at.get(id) ?? 0);
  if (answer.kind === "failed") return age > 60_000;
  return age > 5 * 60_000;
}

export function factsSignature(request: CourseFactsRequest): string {
  return JSON.stringify({
    keys: request.keys.map((key) => keyId(key)).sort(),
    attributes: request.attributes,
    suggest: request.suggest,
  });
}

const inflight = new Map<string, { controller: AbortController; job: Promise<CourseFactsSnapshot> }>();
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
  evidence(key: CourseKey): PrerequisiteEvidence | null;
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
    equivalences: new CourseEquivalences(memory.equivalenceGroups),
    evidence(key) {
      return memory.courses.get(keyId(key))?.evidence ?? null;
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
  const signature = factsSignature(request);
  inflight.get(signature)?.controller.abort();
  inflight.delete(signature);
  for (const key of request.keys) {
    const id = keyId(key);
    if (request.attributes && memory.attributes.get(id)?.type === "failed") memory.attributes.delete(id);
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
  if (running) return running.job;
  const controller = new AbortController();
  const job = loadCourseFactsOnce(request, controller.signal).finally(() => {
    if (!controller.signal.aborted) inflight.delete(signature);
  });
  inflight.set(signature, { controller, job });
  return job;
}

async function loadCourseFactsOnce(request: CourseFactsRequest, signal: AbortSignal): Promise<CourseFactsSnapshot> {
  const now = Date.now();
  const missing = request.keys.flatMap((key) => catalogKey(key) ?? []).filter((key) => {
    const id = keyId(key);
    return needsCourse(id, now)
      || (request.suggest && memory.courses.get(id)?.evidence === undefined)
      || (request.attributes && !memory.attributes.has(id));
  });
  if (!missing.length) return snapshotCourseFacts();

  for (const key of missing) loadingIds.add(keyId(key));
  notify();
  const batches = [];
  const failedBatchIds = new Set<string>();
  for (let start = 0; start < missing.length; start += COURSE_INFO_LIMIT) {
    const keys = missing.slice(start, start + COURSE_INFO_LIMIT);
    const body = await fetchCourseBatch({ ...request, keys }, signal).catch(() => null);
    if (signal.aborted) return snapshotCourseFacts();
    if (body) {
      batches.push(body);
    } else {
      for (const key of keys) failedBatchIds.add(keyId(key));
    }
  }

  const answered = new Set<string>();
  const stamp = Date.now();
  for (const body of batches) {
    for (const course of body.courses) {
      if (!course || !["found", "notFound", "failed"].includes(course.kind) || (course.kind === "found" && !course.info)) continue;
      answered.add(course.id);
      const evidence = request.suggest ? course.evidence ?? null : memory.courses.get(course.id)?.evidence;
      memory.courses.set(course.id, { kind: course.kind, info: course.info, evidence });
      memory.at.set(course.id, stamp);
    }
    if (request.attributes && Array.isArray(body.attributes)) {
      for (const attribute of body.attributes) {
        if (!attribute || !["found", "notFound", "failed"].includes(attribute.type)) continue;
        if (attribute.type === "found" && !Array.isArray(attribute.codes)) continue;
        memory.attributes.set(attribute.id, attribute);
      }
    }
  }
  const groups = batches.flatMap((batch) => batch.equivalences ?? []);
  if (batches.some((batch) => batch.equivalences)) memory.equivalenceGroups = groups;
  for (const key of missing) {
    const id = keyId(key);
    loadingIds.delete(id);
    // A cached course can still be waiting for its first usable NUpath answer.
    if (request.attributes && !memory.attributes.has(id)) memory.attributes.set(id, { type: "failed" });
    if (answered.has(id)) continue;
    // Keep stale answers and their original timestamps only when the whole batch failed.
    const cached = memory.courses.get(id);
    if (failedBatchIds.has(id) && cached && cached.kind !== "failed") continue;
    memory.courses.set(id, { kind: "failed" });
    memory.at.set(id, stamp);
  }
  notify();
  return snapshotCourseFacts();
}

async function fetchCourseBatch({ keys, attributes, suggest }: CourseFactsRequest, signal: AbortSignal) {
  const res = await fetch("/api/banner/course-info", {
    signal,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      keys: keys.map(({ subject, number }) => ({ subject, number })),
      attributes,
      suggest,
    }),
  });
  if (!res.ok) return null;
  const body = await res.json() as {
    courses: (CourseAnswer & { id: string })[];
    attributes?: (AttributeAnswer & { id: string })[];
    equivalences?: CourseKey[][];
  };
  return Array.isArray(body?.courses) ? body : null;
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
    let cancel = false;
    const timer = window.setTimeout(() => {
      void loadCourseFacts(request).finally(() => {
        if (!cancel) setTick((value) => value + 1);
      });
    }, 250);
    return () => {
      cancel = true;
      window.clearTimeout(timer);
    };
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
      const evidence = facts.evidence(retired);
      if (!evidence) return [];
      return rankEquivalenceSuggestions(evidence, {
        retired,
        known,
        titleCandidates,
        title: (key) => catalogTitles[keyId(key)]?.trim() || facts.info(key)?.title.trim() || titles.get(keyId(key)),
      });
    },
  });
}
