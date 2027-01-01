/** SPDX-License-Identifier: AGPL-3.0-only */

import type { SchedulePreferences } from "./preferences";
import type { DegreePlan, DegreePlanCourse, RequirementSubstitution } from "./requirements";
import { mergeUserData, type AppPreferences, type PlanCourse, type SchedulePlan, type UserData } from "./user";
import { catalogKey } from "./privacy";
import { decodeWatchItem } from "./watch-data";

type Check = (value: unknown) => boolean;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Check every field the web exporter writes. New optional fields can be absent in older v1 files.
function shape<T = Record<string, unknown>>(fields: Record<keyof T, Check>): Check {
  const entries = Object.entries<Check>(fields);
  return (value) => isObject(value) && entries.every(([key, check]) => check(value[key]));
}

const list = (check: Check): Check => (value) => Array.isArray(value) && value.every(check);
const optional = (check: Check): Check => (value) => value === undefined || check(value);
const nullable = (check: Check): Check => (value) => value == null || check(value);
const oneOf = (...values: string[]): Check => (value) => typeof value === "string" && values.includes(value);
const text: Check = (value) => typeof value === "string";
const id: Check = (value) => typeof value === "string" && value.trim().length > 0;
const bool: Check = (value) => typeof value === "boolean";
const number = Number.isFinite;
const between = (min: number, max: number): Check => (value) => typeof value === "number" && value >= min && value <= max;
const termCode: Check = (value) => typeof value === "string" && /^\d{6}$/.test(value);
const crn: Check = (value) => typeof value === "string" && /^\d{5}$/.test(value);
const courseKey: Check = (value) => catalogKey(value) !== null;
// Older degree rows can have a free-form label parsed as a key. Keep their row data.
// mergeUserData projects unsupported keys to null before the plan is opened.
const legacyDegreeKey = shape({
  subject: (value) => typeof value === "string" && /^[A-Z]+$/.test(value),
  number: (value) => typeof value === "string" && /^[A-Z0-9]+$/.test(value),
});

const preferences = shape<AppPreferences>({
  selectedTermCode: nullable(termCode), preferredCampus: nullable(text), hasCompletedOnboarding: bool,
  showWeekends: bool, autoRefreshSeats: bool, backgroundRefreshEnabled: bool, notificationsEnabled: bool,
  calendarStartHour: between(6, 12), calendarEndHour: between(16, 23), watchlistIntervalMinutes: between(1, 120),
  searchLevel: optional(oneOf("all", "undergrad", "grad")),
});

const strength = oneOf("preferred", "required");
const timeLimit = nullable(shape({ minutes: number, strength }));
const schedulePreferences = shape<SchedulePreferences>({
  timeOfDay: (value) => isObject(value) && Object.values(value).every(oneOf("avoid", "okay", "prefer")),
  earliestStart: timeLimit, latestEnd: timeLimit, daysOff: number, daysOffStrength: strength,
  dayLayout: oneOf("noPreference", "fewerDays", "spreadOut"),
  maxClassesPerDay: nullable(number), maxMinutesPerDay: nullable(number),
  gaps: oneOf("compact", "noPreference", "fine"), breaks: oneOf("fine", "avoidBackToBack", "atLeast"),
  minimumBreakMinutes: number, minimumBreakStrength: strength,
  lunch: nullable(shape({ start: number, end: number, minutes: number })),
  blockedTimes: list(shape({ id, label: text, days: number, start: number, end: number, strength, isEnabled: bool })),
  format: oneOf("noPreference", "inPerson", "hybrid", "online"), formatStrength: strength,
  campus: nullable(text), campusStrength: strength, seats: oneOf("any", "waitlistOK", "openOnly"),
  preferredInstructors: list(text), avoidedInstructors: list(text),
  creditTarget: nullable(shape({ lower: number, upper: number })),
});

const planFields = { id, name: text, isPrimary: bool, createdAt: number, updatedAt: number };
const creditRange = { creditLow: nullable(number), creditHigh: nullable(number) };
const schedule = shape<SchedulePlan>({
  ...planFields, termCode, selectedCRNs: list(crn), favoriteCombinations: list(list(crn)),
  manualPinsMigrated: optional(bool), preferences: nullable(schedulePreferences),
  courses: list(shape<PlanCourse>({
    key: courseKey, isRequired: bool, excludedCRNs: list(crn), colorIndex: Number.isInteger,
    pinnedCRN: optional(crn), credits: optional(number), ...creditRange,
  })),
  filters: shape<SchedulePlan["filters"]>({
    earliestStart: nullable(number), latestEnd: nullable(number), freeDays: number, includeHonors: bool,
    includeOnline: bool, hideFullSections: bool, minSeats: number, campus: nullable(text), courseCount: nullable(number),
  }),
});

const degreeCourse = shape<DegreePlanCourse>({
  id, key: nullable(legacyDegreeKey), label: text, title: text, credits: number,
  creditsFromImport: optional(bool), ...creditRange, crn: nullable(crn),
});
const replacement = shape({
  count: nullable(number), hours: nullable(number), likeRuleID: nullable(text), likeRuleTitle: nullable(text),
  courses: list(courseKey),
  courseNumbers: nullable((limit) => isObject(limit) && (limit.type === "anyNumber" ||
    limit.type === "sameAsRequirement" || (limit.type === "atLeast" && number(limit.minimum)))),
});
const substitution = shape<RequirementSubstitution>({
  id, ruleID: text, ruleTitle: text, note: text, approvedOn: nullable(number), createdAt: number,
  change: (value) => isObject(value) && (value.type === "waive" ||
    (value.type === "countCourse" && courseKey(value.course) && nullable(id)(value.rowID)) ||
    (value.type === "replace" && replacement(value.replacement))),
});
const degreePlan = shape<DegreePlan>({
  ...planFields, program: nullable(text),
  completed: list(degreeCourse),
  terms: list(shape({
    id, season: oneOf("winter", "spring", "summerA", "summerFull", "summerB", "fall"),
    year: Number.isInteger, courses: list(degreeCourse),
  })),
  printedAt: nullable(number), catalogYear: nullable(number),
  catalogProgramPath: nullable(text), catalogProgramTitle: nullable(text), concentrationID: nullable(text),
  substitutions: optional(list(substitution)),
  courseEquivalences: optional(list(shape({ id, course: courseKey, countsAs: courseKey, note: text }))),
});

const backup = shape<UserData>({
  version: (value) => value === 1, preferences,
  saved: list(shape({ termCode, key: courseKey, savedAt: number })),
  recents: list(shape({ termCode, key: courseKey, viewedAt: number })),
  plans: list(schedule), degreePlans: list(degreePlan), searchHistory: list(text),
  watchlist: list((value) => decodeWatchItem(value) !== null),
});

/** File imports replace all collections at once. Reject partial data before applying storage migrations. */
export function decodeBackup(value: unknown): UserData | null {
  return backup(value) ? mergeUserData(value) : null;
}
