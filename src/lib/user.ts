/**
 * User data persisted in the browser.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Web port of Services/UserModels.swift. iCloud sync is omitted; export/import
 * JSON is the way to move data between browsers.
 */

import type { CourseKey, LevelBand } from "./models";
import { COURSE_PALETTE, keyId, sameKey } from "./models";
import { migrateDegreeCourse, migratePlanCourse } from "./variable-credits";
import type { SchedulePreferences } from "./preferences";
import { decodeWatchItem } from "./watch-data";
import type { DegreePlan } from "./requirements";
import { studentIdentities, type PlannerPrivacy } from "./privacy";
import { bundledSubjectCodes, catalogQuery } from "./search";
import { stored, storedFields } from "./user-fields";

export interface SavedCourse {
  termCode: string;
  key: CourseKey;
  savedAt: number;
}

export interface RecentCourse {
  termCode: string;
  key: CourseKey;
  viewedAt: number;
}

export interface PlanCourse {
  key: CourseKey;
  isRequired: boolean;
  excludedCRNs: string[];
  colorIndex: number;
  /** Manual section choice. Identity is this CRN in the plan's term. */
  pinnedCRN?: string;
  /** Chosen credits for a variable-credit course. Each row has its own value. */
  credits?: number;
  creditLow?: number | null;
  creditHigh?: number | null;
}

export interface SchedulePlan {
  id: string;
  name: string;
  termCode: string;
  courses: PlanCourse[];
  selectedCRNs: string[];
  filters: {
    earliestStart?: number | null;
    latestEnd?: number | null;
    freeDays: number;
    includeHonors: boolean;
    includeOnline: boolean;
    hideFullSections: boolean;
    minSeats: number;
    campus?: string | null;
    courseCount?: number | null;
  };
  preferences?: SchedulePreferences | null;
  favoriteCombinations: string[][];
  isPrimary: boolean;
  createdAt: number;
  updatedAt: number;
  /**
   * Set once existing selected CRNs have been copied onto `pinnedCRN`.
   * Generated weeks after that stay unpinned, so a later search can still change them.
   */
  manualPinsMigrated?: boolean;
}

export interface WatchItem {
  termCode: string;
  crn: string;
  courseKey: CourseKey;
  courseTitle: string;
  sectionLabel: string;
  addedAt: number;
  lastSeatsRemaining: number;
  lastWaitlistRemaining: number;
  seatCapacity: number;
  lastCheckedAt?: number | null;
  isMissing?: boolean;
  notifyOnWaitlist: boolean;
  lastNotifiedAt?: number | null;
}

export interface AppPreferences {
  selectedTermCode?: string | null;
  preferredCampus?: string | null;
  hasCompletedOnboarding: boolean;
  showWeekends: boolean;
  autoRefreshSeats: boolean;
  backgroundRefreshEnabled: boolean;
  calendarStartHour: number;
  calendarEndHour: number;
  /** Minutes between seat checks while the site is open. */
  watchlistIntervalMinutes: number;
  notificationsEnabled: boolean;
  /** Search level band. Omitted means all courses. */
  searchLevel?: LevelBand;
}

export interface UserData {
  version: number;
  preferences: AppPreferences;
  saved: SavedCourse[];
  recents: RecentCourse[];
  plans: SchedulePlan[];
  watchlist: WatchItem[];
  searchHistory: string[];
  degreePlans: DegreePlan[];
}

export function defaultPreferences(): AppPreferences {
  return {
    hasCompletedOnboarding: false,
    showWeekends: false,
    autoRefreshSeats: true,
    backgroundRefreshEnabled: true,
    calendarStartHour: 8,
    calendarEndHour: 21,
    watchlistIntervalMinutes: 15,
    notificationsEnabled: false,
  };
}

export function emptyUserData(): UserData {
  return {
    version: 1,
    preferences: defaultPreferences(),
    saved: [],
    recents: [],
    plans: [],
    watchlist: [],
    searchHistory: [],
    degreePlans: [],
  };
}

export function newId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function emptyPlanFilters(): SchedulePlan["filters"] {
  return { freeDays: 0, includeHonors: true, includeOnline: true, hideFullSections: false, minSeats: 0 };
}

export function nextColorIndex(plan: SchedulePlan): number {
  const used = new Set(plan.courses.map((c) => c.colorIndex));
  for (let i = 0; i < COURSE_PALETTE.length; i++) if (!used.has(i)) return i;
  return plan.courses.length % COURSE_PALETTE.length;
}

export function watchId(item: Pick<WatchItem, "termCode" | "crn">): string {
  return `${item.termCode}|${item.crn}`;
}

export function savedId(item: Pick<SavedCourse, "termCode" | "key">): string {
  return `${item.termCode}|${keyId(item.key)}`;
}

export const STORAGE_KEY = "term-organize.user.v1";
const SUBJECTS_KEY = "term-organize.catalog-subjects.v1";
const EXTRA_SUBJECT_LIMIT = 256;

function extraSubject(code: unknown): code is string {
  return typeof code === "string" && /^[A-Z]{2,5}$/.test(code) && !bundledSubjectCodes.has(code);
}

function downloadedSubjects(): string[] {
  try {
    const raw = typeof localStorage !== "undefined" && localStorage.getItem(SUBJECTS_KEY);
    const codes: unknown = raw && JSON.parse(raw);
    return Array.isArray(codes) ? codes.slice(-EXTRA_SUBJECT_LIMIT).filter(extraSubject) : [];
  } catch {
    return [];
  }
}

/** Only a loaded catalog can extend the subject list. Backups and queries cannot add codes. */
export function rememberCatalogSubjects(codes: Iterable<string>) {
  const extra = new Set(downloadedSubjects());
  const previous = extra.size;
  for (const code of codes) {
    if (extraSubject(code)) extra.add(code);
  }
  if (extra.size === previous) return;
  try {
    localStorage.setItem(SUBJECTS_KEY, JSON.stringify([...extra].slice(-EXTRA_SUBJECT_LIMIT)));
  } catch {
    // Searches still work if the browser cannot cache additional subject codes.
  }
}

/** Reading is side-effect free so the app can show omissions before saving the filtered copy. */
export function loadUserData(removed?: Set<string>): UserData {
  if (typeof localStorage === "undefined") return emptyUserData();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyUserData();
    return mergeUserData(JSON.parse(raw), removed);
  } catch {
    return emptyUserData();
  }
}

export function saveUserData(data: UserData, removed?: Set<string>): UserData {
  const saved = mergeUserData(data, removed);
  if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  return saved;
}

export function serializeUserData(data: UserData, space?: number, removed?: Set<string>): string {
  return JSON.stringify(mergeUserData(data, removed), null, space);
}

/**
 * Degree-plan decode matching `DegreePlan.init(from:)`.
 * A present `completed` or `terms` value that is not an array fails the whole plan
 * (the entry is skipped). Missing substitutions and equivalences become empty lists.
 * A missing catalog year stays unset.
 */
export function decodeDegreePlan(raw: unknown, privacy: PlannerPrivacy = {}): DegreePlan | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as DegreePlan;
  if (source.completed != null && !Array.isArray(source.completed)) return null;
  if (source.terms != null && !Array.isArray(source.terms)) return null;
  if (source.catalogYear != null && typeof source.catalogYear !== "number") return null;
  const plan = storedFields(source, stored.degree, privacy);
  if (!plan.name) plan.name = "Degree Plan";
  if (typeof plan.id !== "string") plan.id = newId();
  if (!Array.isArray(plan.completed)) plan.completed = [];
  if (!Array.isArray(plan.terms)) plan.terms = [];
  if (typeof plan.isPrimary !== "boolean") plan.isPrimary = false;
  if (typeof plan.createdAt !== "number") plan.createdAt = Date.now() / 1000;
  if (typeof plan.updatedAt !== "number") plan.updatedAt = Date.now() / 1000;
  if (!Array.isArray(plan.substitutions)) plan.substitutions = [];
  if (!Array.isArray(plan.courseEquivalences)) plan.courseEquivalences = [];
  const rows = (courses: DegreePlan["completed"]) => courses.map((course) =>
    migrateDegreeCourse({ ...course, key: course.key ?? null, id: course.id || newId(), title: course.title ?? "", label: course.label || "Course" }),
  );
  plan.completed = rows(plan.completed);
  plan.terms = plan.terms.filter((term) => term.season && Array.isArray(term.courses))
    .map((term) => ({ ...term, id: term.id || newId(), courses: rows(term.courses) }));
  plan.courseEquivalences = plan.courseEquivalences.filter((pair) => pair.course && pair.countsAs);
  plan.substitutions = plan.substitutions.filter(({ change }) =>
    change?.type === "waive" || (change?.type === "countCourse" && change.course)
      || (change?.type === "replace" && change.replacement?.courses),
  );
  return plan;
}

/** Tolerant merge: unknown or broken entries are skipped. */
export function mergeUserData(raw: unknown, removed?: Set<string>): UserData {
  const base = emptyUserData();
  if (!raw || typeof raw !== "object") return base;
  const o = raw as Partial<UserData>;
  // Read legacy identity headers before decodeWatchItem discards non-planner fields.
  const privacy = {
    identities: [o, ...arrayOf(o.degreePlans), ...arrayOf(o.watchlist)].flatMap(studentIdentities),
    removed,
  };
  base.version = typeof o.version === "number" ? o.version : 1;
  if (o.preferences && typeof o.preferences === "object") {
    base.preferences = { ...base.preferences, ...storedFields(o.preferences, stored.preferences, privacy) };
  }
  base.saved = arrayOf<SavedCourse>(o.saved).map((item) => storedFields(item, stored.saved, privacy))
    .filter((item) => item?.termCode && item.key);
  base.recents = arrayOf<RecentCourse>(o.recents).map((item) => storedFields(item, stored.recent, privacy))
    .filter((item) => item?.termCode && item.key);
  base.plans = arrayOf<SchedulePlan>(o.plans).map((plan) => storedFields(plan, stored.schedule, privacy))
    .filter((plan) => plan?.termCode && Array.isArray(plan.courses))
    .map((plan) => ({
      ...plan, id: plan.id || newId(), name: plan.name || "My schedule",
      // Older local schedules predate the metadata required in a complete v1 export.
      isPrimary: plan.isPrimary ?? false,
      createdAt: plan.createdAt ?? plan.updatedAt ?? Date.now(),
      updatedAt: plan.updatedAt ?? plan.createdAt ?? Date.now(),
      filters: { ...emptyPlanFilters(), ...plan.filters },
      courses: plan.courses.filter((course) => course.key).map((course) =>
        migratePlanCourse({ ...course, excludedCRNs: course.excludedCRNs ?? [] })),
      selectedCRNs: plan.selectedCRNs ?? [], favoriteCombinations: plan.favoriteCombinations ?? [],
    }));
  base.watchlist = arrayOf(o.watchlist).flatMap((item) => {
    const watch = decodeWatchItem(item);
    return watch ? [storedFields(watch, stored.watch, privacy)] : [];
  });
  const history = arrayOf(o.searchHistory);
  if (history.length) {
    const subjects = new Set([...bundledSubjectCodes, ...downloadedSubjects()]);
    base.searchHistory = history.map((item) => catalogQuery(item, subjects)).filter(Boolean).slice(0, 12);
  }
  base.degreePlans = arrayOf(o.degreePlans).flatMap((plan) => {
    const decoded = decodeDegreePlan(plan, privacy);
    return decoded ? [decoded] : [];
  });
  return base;
}

function arrayOf<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export function keepOnePrimaryPlan(plans: SchedulePlan[], termCode: string, primaryId: string): SchedulePlan[] {
  return plans.map((p) => (p.termCode === termCode ? { ...p, isPrimary: p.id === primaryId } : p));
}

export function keepOnePrimaryDegree(plans: DegreePlan[], primaryId: string): DegreePlan[] {
  return plans.map((p) => ({ ...p, isPrimary: p.id === primaryId }));
}

/** Whether a plan for this term holds the course, or the given section when `crn` is set. */
export function courseIsInSchedule(data: UserData, termCode: string, key: CourseKey, crn?: string): boolean {
  const termPlans = data.plans.filter((plan) => plan.termCode === termCode);
  if (crn != null) return termPlans.some((plan) => plan.selectedCRNs.includes(crn));
  return termPlans.some((plan) => plan.courses.some((course) => sameKey(course.key, key)));
}
