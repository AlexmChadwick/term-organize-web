/**
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { LiveCourse } from "./banner-server";
import { CatalogIndex } from "./catalog-index";
import { keyId, type Course, type CourseKey, type CourseSection, type TermCatalog } from "./models";
import { mergeRefreshedSections } from "./schedule/pins";
import type { SchedulePlan } from "./user";

type CourseUpdate = LiveCourse & { sources?: readonly LiveCourse[] };
export type CourseUpdates = ReadonlyMap<string, CourseUpdate>;

export interface CatalogState {
  index: CatalogIndex | null;
  liveByTerm: ReadonlyMap<string, CourseUpdates>;
}

/** True when an earlier state already confirmed the corequisites, as a tree or as none. */
function confirmedCoreqs(course: Pick<Course, "coreqs" | "detailsLoaded" | "pendingRequisites">): boolean {
  // A pending state records which reads failed, even while the prerequisite is unread.
  if (course.coreqs != null) return true;
  return course.pendingRequisites ? !course.pendingRequisites.coreqs : course.detailsLoaded;
}

/**
 * A live patch whose corequisite read failed must not mark a course pending when the
 * earlier state already confirmed its corequisites. Drop the coreqs flag and keep any
 * pending prerequisite CRNs; send null when none remain, which also clears CRNs that
 * this read has since answered. Other patches apply unchanged.
 */
function keepConfirmedCoreqs(patch: Partial<Course>, confirmed: boolean): Partial<Course> {
  const pending = patch.pendingRequisites;
  if (!confirmed || !pending?.coreqs) return patch;
  return { ...patch, pendingRequisites: pending.prereqCRNs.length ? { prereqCRNs: pending.prereqCRNs, coreqs: false } : null };
}

type CatalogAction =
  | { type: "loading" }
  | { type: "snapshot"; catalog: TermCatalog; plans: readonly SchedulePlan[]; beforeRebuild?: CourseUpdates }
  | { type: "live"; term: string; key: CourseKey; live: LiveCourse; plans: readonly SchedulePlan[] };

function pinsFor(plans: readonly SchedulePlan[], term: string, id: string): string[] {
  return plans.flatMap((plan) => {
    if (plan.termCode !== term) return [];
    const pinned = plan.courses.flatMap((course) => course.pinnedCRN && keyId(course.key) === id ? [course.pinnedCRN] : []);
    // mergeRefreshedSections only retains selected CRNs from this course.
    return [...pinned, ...plan.selectedCRNs];
  });
}

/**
 * Keep the original fetch time of omitted details, including confirmed removals.
 * Only responses that still supply a field or a pinned section need to survive.
 */
function combineUpdates(sources: readonly LiveCourse[], pins: string[]): CourseUpdate {
  const latest = sources.at(-1)!;
  if (sources.length === 1) return latest;
  const active = new Set([...pins, ...latest.sections.map((section) => section.crn)]);
  const owners = new Map<string, LiveCourse>();
  let sections: CourseSection[] = [];
  const coursePatch: LiveCourse["coursePatch"] = {};
  for (const source of sources) {
    // A patch only carries a coreqs key when that read succeeded, so an earlier
    // source with one has confirmed the corequisites.
    const confirmed = Object.prototype.hasOwnProperty.call(coursePatch, "coreqs");
    Object.assign(coursePatch, keepConfirmedCoreqs(source.coursePatch, confirmed));
    for (const field of Object.keys(source.coursePatch)) owners.set(field, source);
    sections = mergeRefreshedSections(sections, source.sections, pins);
    for (const section of source.sections) {
      if (!active.has(section.crn)) continue;
      if (pins.includes(section.crn)) owners.set(`pin:${section.crn}`, source);
      if (section.prereqs || section.prereqsLoaded) owners.set(`rule:${section.crn}`, source);
      if (section.restrictions != null) owners.set(`restrictions:${section.crn}`, source);
    }
  }
  const needed = new Set(owners.values()).add(latest);
  if (needed.size === 1) return latest;
  return { fetchedAt: latest.fetchedAt, coursePatch, sections, sources: sources.filter((source) => needed.has(source)) };
}

/** Apply all matching updates before normalizing subjects and building reverse links once. */
function buildIndex(catalog: TermCatalog, updates: CourseUpdates | undefined, plans: readonly SchedulePlan[]): CatalogIndex {
  if (!updates?.size) return CatalogIndex.build(catalog);
  const courses = catalog.courses.map((course) => {
    const update = updates.get(keyId(course));
    if (!update) return course;
    return { ...course, ...keepConfirmedCoreqs(update.coursePatch, confirmedCoreqs(course)) };
  });
  const previous = new Map<string, CourseSection[]>();
  const sections: CourseSection[] = [];
  for (const section of catalog.sections) {
    const id = keyId(section);
    if (!updates.has(id)) {
      sections.push(section);
      continue;
    }
    const list = previous.get(id) ?? [];
    list.push(section);
    previous.set(id, list);
  }
  for (const [id, live] of updates) {
    const pins = pinsFor(plans, catalog.term.code, id);
    sections.push(...mergeRefreshedSections(previous.get(id) ?? [], live.sections, pins));
  }
  return CatalogIndex.build({ ...catalog, courses, sections });
}

export function applyLiveCourse(index: CatalogIndex, term: string, key: CourseKey, live: LiveCourse, plans: readonly SchedulePlan[]): CatalogIndex {
  if (index.catalog.term.code !== term || live.fetchedAt < index.catalog.sectionsUpdatedAt) return index;
  return buildIndex(index.catalog, new Map([[keyId(key), live]]), plans);
}

/** A snapshot can arrive before or after a course refresh, including during a detail fill. */
export function catalogReducer(state: CatalogState, action: CatalogAction): CatalogState {
  if (action.type === "loading") return { ...state, index: null };
  if (action.type === "snapshot") {
    const { catalog, plans, beforeRebuild } = action;
    const term = catalog.term.code;
    const liveByTerm = new Map(state.liveByTerm);
    // Detail fills keep the section timestamp. A newer build can also come
    // from another session or a rebuild that finished after a term switch.
    const updates = new Map(liveByTerm.get(term));
    for (const [id, live] of updates) {
      if (live.fetchedAt < catalog.sectionsUpdatedAt || beforeRebuild?.get(id) === live) {
        updates.delete(id);
      } else if (live.sources && live.sources[0]!.fetchedAt < catalog.sectionsUpdatedAt) {
        const current = live.sources.filter((source) => source.fetchedAt >= catalog.sectionsUpdatedAt);
        updates.set(id, combineUpdates(current, pinsFor(plans, term, id)));
      }
    }
    if (updates.size) liveByTerm.set(term, updates);
    else liveByTerm.delete(term);
    return { liveByTerm, index: buildIndex(catalog, updates, plans) };
  }

  const { term, key, live, plans } = action;
  const id = keyId(key);
  const catalog = state.index?.catalog;
  if (catalog?.term.code === term && live.fetchedAt < catalog.sectionsUpdatedAt) return state;
  const updates = new Map(state.liveByTerm.get(term));
  const previous = updates.get(id);
  if (previous && live.fetchedAt < previous.fetchedAt) return state;
  updates.set(id, previous
    ? combineUpdates([...(previous.sources ?? [previous]), live], pinsFor(plans, term, id))
    : live);
  return {
    index: state.index && applyLiveCourse(state.index, term, key, live, plans),
    liveByTerm: new Map(state.liveByTerm).set(term, updates),
  };
}
