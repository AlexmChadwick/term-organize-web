/**
 * Allow only the fields the Web planner uses. This applies equally to imported
 * backups, legacy storage, and fresh writes, including nested course rows.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { catalogKey, isCRN, isPlanId, isTermCode, plannerLabel, studentIdentities, type PlannerPrivacy } from "./privacy";
import type { SchedulePreferences } from "./preferences";
import type { DegreePlan, DegreePlanCourse } from "./requirements";
import type { AppPreferences, SchedulePlan, WatchItem } from "./user";

interface Fields { [key: string]: Rule }
type Rule = "number" | "boolean" | "text" | "id" | "key" | "crn" | "term" | Fields | [Rule];

const preferences = {
  selectedTermCode: "term", preferredCampus: "text", hasCompletedOnboarding: "boolean",
  showWeekends: "boolean", autoRefreshSeats: "boolean", backgroundRefreshEnabled: "boolean",
  calendarStartHour: "number", calendarEndHour: "number", watchlistIntervalMinutes: "number",
  notificationsEnabled: "boolean", searchLevel: "text",
} satisfies Record<keyof AppPreferences, Rule>;

const limit = { minutes: "number", strength: "text" } satisfies Fields;
const schedulePreferences = {
  timeOfDay: { earlyMorning: "text", morning: "text", midday: "text", afternoon: "text", evening: "text", night: "text" },
  earliestStart: limit, latestEnd: limit, daysOff: "number", daysOffStrength: "text", dayLayout: "text",
  maxClassesPerDay: "number", maxMinutesPerDay: "number", gaps: "text", breaks: "text",
  minimumBreakMinutes: "number", minimumBreakStrength: "text", lunch: { start: "number", end: "number", minutes: "number" },
  blockedTimes: [{ id: "id", label: "text", days: "number", start: "number", end: "number", strength: "text", isEnabled: "boolean" }],
  format: "text", formatStrength: "text", campus: "text", campusStrength: "text", seats: "text",
  preferredInstructors: ["text"], avoidedInstructors: ["text"], creditTarget: { lower: "number", upper: "number" },
} satisfies Record<keyof SchedulePreferences, Rule>;

const plan = {
  id: "id", name: "text", isPrimary: "boolean", createdAt: "number", updatedAt: "number",
} satisfies Fields;
const credits = { credits: "number", creditLow: "number", creditHigh: "number" } satisfies Fields;
const schedule = {
  ...plan, termCode: "term", manualPinsMigrated: "boolean", preferences: schedulePreferences,
  courses: [{ ...credits, key: "key", isRequired: "boolean", excludedCRNs: ["crn"], colorIndex: "number", pinnedCRN: "crn" }],
  selectedCRNs: ["crn"], favoriteCombinations: [["crn"]],
  filters: {
    earliestStart: "number", latestEnd: "number", freeDays: "number", includeHonors: "boolean",
    includeOnline: "boolean", hideFullSections: "boolean", minSeats: "number", campus: "text", courseCount: "number",
  },
} satisfies Record<keyof SchedulePlan, Rule>;

const row = {
  ...credits, creditsFromImport: "boolean", id: "id", label: "text", title: "text", key: "key", crn: "crn",
} satisfies Record<keyof DegreePlanCourse, Rule>;

const degree = {
  ...plan, program: "text", printedAt: "number", completed: [row],
  terms: [{ id: "id", season: "text", year: "number", courses: [row] }],
  catalogYear: "number", catalogProgramPath: "text", catalogProgramTitle: "text", concentrationID: "text",
  courseEquivalences: [{ id: "id", course: "key", countsAs: "key", note: "text" }],
  substitutions: [{
    id: "id", ruleID: "text", ruleTitle: "text", note: "text", approvedOn: "number", createdAt: "number",
    change: {
      type: "text", course: "key", rowID: "id",
      replacement: {
        count: "number", hours: "number", likeRuleID: "text", likeRuleTitle: "text",
        courses: ["key"], courseNumbers: { type: "text", minimum: "number" },
      },
    },
  }],
} satisfies Record<keyof DegreePlan, Rule>;

const watch = {
  termCode: "term", crn: "crn", courseKey: "key", courseTitle: "text", sectionLabel: "text",
  addedAt: "number", lastSeatsRemaining: "number", lastWaitlistRemaining: "number", seatCapacity: "number",
  lastCheckedAt: "number", notifyOnWaitlist: "boolean", lastNotifiedAt: "number",
} satisfies Record<keyof WatchItem, Rule>;

export const stored = {
  preferences, schedule, degree, watch,
  saved: { termCode: "term", key: "key", savedAt: "number" },
  recent: { termCode: "term", key: "key", viewedAt: "number" },
} satisfies Record<string, Fields>;

function select(value: unknown, rule: Rule, privacy: PlannerPrivacy, field = ""): unknown {
  if (value == null) return value;
  switch (rule) {
    case "number": return Number.isFinite(value) ? value : undefined;
    case "boolean": return typeof value === "boolean" ? value : undefined;
    case "text": return typeof value === "string" ? plannerLabel(field, value, privacy) : undefined;
    case "id": return isPlanId(value, privacy.identities) ? value : undefined;
    case "term": return isTermCode(value) ? value : undefined;
    case "crn": return isCRN(value) ? value : undefined;
    case "key": return catalogKey(value) ?? undefined;
  }
  if (Array.isArray(rule)) {
    if (!Array.isArray(value)) return undefined;
    return value.map((item) => select(item, rule[0], privacy, field)).filter((item) => item != null);
  }
  if (typeof value !== "object" || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [field, child] of Object.entries(rule)) {
    if (!Object.hasOwn(source, field)) continue;
    const next = select(source[field], child, privacy, field);
    if (next !== undefined) result[field] = next;
  }
  return result;
}

export function storedFields<T>(value: T, fields: Fields, privacy: PlannerPrivacy = {}): T {
  const identities = [...(privacy.identities ?? []), ...studentIdentities(value)];
  return select(value, fields, { ...privacy, identities }) as T;
}
