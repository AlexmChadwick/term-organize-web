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

import { COURSE_INFO_BATCH_SIZE, type CatalogAttributeAnswer, type CatalogCourseAnswer, type CourseCatalogLookup } from "./course-info-api";
import { CourseEquivalences, equivalencesFromDeclarations } from "@/lib/equivalences";
import {
  buildDegreeEquivalencePrompts,
  decodeDismissed,
  DISMISSED_EQUIVALENCE_KEY,
  dismissPair,
  planCourseKeys,
  TITLE_COMPARISON_LIMIT,
  uniquePlanKeys,
  type DegreeEquivalencePrompts,
  rankEquivalenceSuggestions,
  type PrerequisiteEvidence,
} from "@/lib/degree/suggestions";
import type { CourseKey, Requisite } from "@/lib/models";
import { keyId, offeringTermLabel, parseCourseKey } from "@/lib/models";
import { catalogKey } from "@/lib/privacy";
import type { DegreePlan } from "@/lib/requirements";
import { useEffect, useMemo, useState } from "react";

export type CatalogEntry = NonNullable<CatalogCourseAnswer["info"]>;
export type CatalogCourseState = "unknown" | "loading" | CatalogCourseAnswer["kind"];
type CourseAnswer = Omit<CatalogCourseAnswer, "id">;
type AttributeAnswer = Omit<CatalogAttributeAnswer, "id">;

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
    keys: uniquePlanKeys(request.keys.map(catalogKey)),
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
  if (running) return running;
  const job = loadCourseFactsOnce(request).finally(() => {
    inflight.delete(signature);
  });
  inflight.set(signature, job);
  return job;
}

async function loadCourseFactsOnce(request: CourseFactsRequest): Promise<CourseFactsSnapshot> {
  const now = Date.now();
  const missing = uniquePlanKeys(request.keys.map(catalogKey)).filter((key) => {
    const id = keyId(key);
    return needsCourse(id, now)
      || (request.suggest && memory.courses.get(id)?.evidence === undefined)
      || (request.attributes && !memory.attributes.has(id));
  });
  if (!missing.length) return snapshotCourseFacts();

  for (const key of missing) loadingIds.add(keyId(key));
  notify();
  // The server queues Banner lookups. Publish each batch as it finishes and
  // keep later keys pending even if an earlier request fails.
  for (let offset = 0; offset < missing.length; offset += COURSE_INFO_BATCH_SIZE) {
    const keys = missing.slice(offset, offset + COURSE_INFO_BATCH_SIZE);
    await loadCourseBatch({ ...request, keys });
    for (const key of keys) loadingIds.delete(keyId(key));
    notify();
  }
  return snapshotCourseFacts();
}

async function loadCourseBatch(request: CourseFactsRequest): Promise<void> {
  const courses = new Map<string, CatalogCourseAnswer>();
  const attributes = new Map<string, CatalogAttributeAnswer>();
  try {
    const res = await fetch("/api/banner/course-info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: factsSignature(request),
    });
    if (res.ok) {
      const body: CourseCatalogLookup = await res.json();
      for (const course of body.courses) courses.set(course.id, course);
      if (request.attributes) {
        for (const attribute of body.attributes ?? []) attributes.set(attribute.id, attribute);
      }
      if (body.equivalences?.length) {
        memory.equivalenceGroups = new CourseEquivalences([...memory.equivalenceGroups, ...body.equivalences]).groups;
      }
    }
  } catch {
    // Missing answers below are retryable failures, even for a partial response.
  }


  const stamp = Date.now();
  for (const key of request.keys) {
    const id = keyId(key);
    const course = courses.get(id);
    const evidence = request.suggest ? course?.evidence ?? null : memory.courses.get(id)?.evidence;
    memory.courses.set(id, { kind: course?.kind ?? "failed", info: course?.info, evidence });
    memory.at.set(id, stamp);
    if (request.attributes && !attributes.has(id)) memory.attributes.set(id, { type: "failed" });
  }
  // Banner can also return attributes for equivalent courses outside this batch.
  for (const [id, attribute] of attributes) memory.attributes.set(id, attribute);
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
  const programKeys = uniquePlanKeys(Object.keys(catalogTitles).map((code) => catalogKey(parseCourseKey(code))));
  const titleCandidates = [
    ...planKeys.slice(0, TITLE_COMPARISON_LIMIT),
    ...programKeys.slice(0, TITLE_COMPARISON_LIMIT),
  ];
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
