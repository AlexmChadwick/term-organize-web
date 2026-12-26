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
import { userSchemas } from "./user-schema";
import type { SchedulePreferences } from "./preferences";
import type { DegreePlan } from "./requirements";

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

const STORAGE_KEY = "term-organize.user.v1";

const local = userSchemas("local", newId);
const recovery = userSchemas("recover", newId);
const portable = userSchemas("portable", newId);

export function portableWatchlist(items: WatchItem[]): WatchItem[] {
  return portable.watch.array().parse(items);
}

function portableData(raw: unknown): UserData {
  const data = portable.data.parse(raw);
  for (const plan of data.degreePlans) {
    delete plan.studentName;
    delete plan.studentID;
    delete plan.importedFrom;
  }
  return data;
}

export function exportUserData(data: UserData): string {
  return JSON.stringify(portableData(data), null, 2);
}

export function importUserData(json: string): UserData {
  const raw: unknown = JSON.parse(json);
  if (!recognized(raw) || raw.version !== 1 || !raw.preferences ||
      !Array.isArray(raw.saved) || !Array.isArray(raw.plans) || !Array.isArray(raw.watchlist)) {
    throw new Error("Unsupported backup");
  }
  return portableData(raw);
}

export function decodeDegreePlan(raw: unknown): DegreePlan | null {
  return recovery.degree.safeParse(raw).data ?? null;
}

export function mergeUserData(raw: unknown): UserData {
  return local.data.safeParse(raw).data ?? recovery.data.safeParse(raw).data ?? emptyUserData();
}

function recognized(raw: unknown): raw is Partial<UserData> {
  return !!raw && typeof raw === "object" && !Array.isArray(raw) &&
    Object.keys(emptyUserData()).some((key) => key !== "version" && Object.hasOwn(raw, key));
}

export function readUserStorage(): { data: UserData; protected: boolean } {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored == null) return { data: emptyUserData(), protected: false };
    const raw: unknown = JSON.parse(stored);
    if (recognized(raw)) {
      const decoded = local.data.safeParse(raw);
      if (decoded.success) return { data: decoded.data, protected: false };
      return { data: mergeUserData(raw), protected: true };
    }
  } catch {
    // Even a temporary read failure must not lead to saving an empty profile.
  }
  return { data: emptyUserData(), protected: true };
}

export function loadUserData(): UserData {
  return readUserStorage().data;
}

/** Only an explicit replacement may overwrite a damaged or newer save. */
export function saveUserData(data: UserData, replace = false): boolean {
  try {
    if (!replace && readUserStorage().protected) return false;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(local.data.parse(data)));
    return true;
  } catch {
    return false;
  }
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
