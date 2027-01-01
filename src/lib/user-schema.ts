/** SPDX-License-Identifier: AGPL-3.0-only */

import { z } from "zod";
import { TERM_CODE_PATTERN } from "./bundled-terms";
import { clampHour, emptyPreferences } from "./preferences";
import { MAX_COURSE_CREDITS, migrateDegreeCourse, migratePlanCourse } from "./variable-credits";

const text = z.string();
const id = text.min(1);
const number = z.number();
const bool = z.boolean();
const termCode = text.regex(TERM_CODE_PATTERN);
const strength = z.enum(["preferred", "required"]);
// Older saves and backups can contain a chosen value above the current input limit.
const courseCredits = number.min(0);
// The old credit field could save a negative value, or null after an overflow to Infinity.
// Keep such rows: a negative value becomes 0 and null becomes the missing value.
function repairCredits(value: unknown, missing: number | undefined) {
  if (value === null) return missing;
  return typeof value === "number" && value < 0 ? 0 : value;
}
const savedCredits = z.preprocess((value) => repairCredits(value, undefined), courseCredits.optional());
const degreeCredits = z.preprocess((value) => repairCredits(value, 4), courseCredits.default(4));
const creditBound = courseCredits.max(MAX_COURSE_CREDITS).nullish();
const credits = { creditLow: creditBound, creditHigh: creditBound };
function orderedCredits({ creditLow, creditHigh }: { creditLow?: number | null; creditHigh?: number | null }) {
  return creditLow == null || creditHigh == null || creditLow <= creditHigh;
}
const now = () => Date.now() / 1000;

// A malformed attempt or even a malformed semester can disappear in recovery.
// Count IDs before decoding so its substitution cannot attach to another row.
function rawCourseIds(raw: unknown): string[] {
  const ids: string[] = [];
  function collect(rows: unknown) {
    if (!Array.isArray(rows)) return;
    for (const row of rows) if (typeof row?.id === "string") ids.push(row.id);
  }
  if (raw && typeof raw === "object") {
    if ("completed" in raw) collect(raw.completed);
    if ("terms" in raw && Array.isArray(raw.terms)) {
      for (const term of raw.terms) collect(term?.courses);
    }
  }
  return ids;
}

// Local saves retain additive fields. Portable files and push requests use
// only known fields. Recovery skips bad rows, while import fails atomically.
export function userSchemas(mode: "local" | "recover" | "portable", newId: () => string) {
  function object<T extends z.ZodRawShape>(shape: T) {
    return mode === "local" ? z.looseObject(shape) : z.object(shape);
  }
  const recovering = mode === "recover";
  function rows<T>(schema: z.ZodType<T>) {
    const list = z.array(schema);
    if (!recovering) return list;
    return z.array(z.unknown()).transform((items) => items.flatMap((item) => {
      const row = schema.safeParse(item);
      return row.success ? [row.data] : [];
    }));
  }
  function collection<T>(schema: z.ZodType<T>) {
    const list = rows(schema).default([]);
    return recovering ? list.catch([]) : list;
  }
  function degreeRows<T>(schema: z.ZodType<T>) {
    return rows(schema).nullish().transform((items) => items ?? []);
  }
  function checkDegreeIds(items: { id: string }[], label: string, ctx: z.RefinementCtx, ids = items.map((item) => item.id)) {
    const used = new Set<string>();
    const duplicates = new Set<string>();
    for (const id of ids) {
      if (used.has(id)) duplicates.add(id);
      used.add(id);
    }
    if (!duplicates.size) return;
    if (!recovering) {
      ctx.addIssue({ code: "custom", message: `${label} IDs must be unique within a degree.` });
      return;
    }
    // Retire the ambiguous ID entirely. An existing substitution stays unmatched
    // instead of silently counting whichever course happened to appear first.
    for (const item of items) {
      if (!duplicates.has(item.id)) continue;
      do { item.id = newId(); } while (used.has(item.id));
      used.add(item.id);
    }
  }
  function planCollection<T extends { id: string }>(schema: z.ZodType<T>) {
    const list = collection(schema);
    if (!recovering) {
      return list.refine((items) => new Set(items.map((item) => item.id)).size === items.length,
        "Plan IDs must be unique within each collection.");
    }
    // Keep both plans editable and exportable in recovery. The original stays protected.
    return list.transform((items) => {
      const seen = new Set<string>();
      return items.map((item) => {
        if (seen.has(item.id)) return { ...item, id: newId() };
        seen.add(item.id);
        return item;
      });
    });
  }

  const key = object({ subject: id, number: id });
  const time = object({ minutes: number, strength });
  const schedulePreferences = object({
    timeOfDay: z.partialRecord(z.enum(["earlyMorning", "morning", "midday", "afternoon", "evening", "night"]),
      z.enum(["avoid", "okay", "prefer"])),
    earliestStart: time.nullish(), latestEnd: time.nullish(), daysOff: number, daysOffStrength: strength,
    dayLayout: z.enum(["noPreference", "fewerDays", "spreadOut"]),
    maxClassesPerDay: number.nullish(), maxMinutesPerDay: number.nullish(),
    gaps: z.enum(["compact", "noPreference", "fine"]), breaks: z.enum(["fine", "avoidBackToBack", "atLeast"]),
    minimumBreakMinutes: number, minimumBreakStrength: strength,
    lunch: object({ start: number, end: number, minutes: number }).nullish(),
    blockedTimes: collection(object({ id, label: text, days: number, start: number, end: number, strength, isEnabled: bool })),
    format: z.enum(["noPreference", "inPerson", "hybrid", "online"]), formatStrength: strength,
    campus: text.nullish(), campusStrength: strength, seats: z.enum(["any", "waitlistOK", "openOnly"]),
    preferredInstructors: collection(text), avoidedInstructors: collection(text),
    creditTarget: object({ lower: number, upper: number }).nullish(),
  }).partial().transform((value) => ({ ...emptyPreferences(), ...value }));
  const filters = object({
    earliestStart: number.nullish(), latestEnd: number.nullish(), freeDays: number.default(0),
    includeHonors: bool.default(true), includeOnline: bool.default(true), hideFullSections: bool.default(false),
    minSeats: number.default(0), campus: text.nullish(), courseCount: number.nullish(),
  });
  const colorIndex = number.int().default(0);
  const plan = object({
    id, name: text, termCode,
    courses: rows(object({
      key, isRequired: bool.default(true), excludedCRNs: collection(text),
      colorIndex: recovering ? colorIndex.catch(0) : colorIndex,
      pinnedCRN: text.optional(), credits: savedCredits, ...credits,
    }).refine(orderedCredits).transform(migratePlanCourse)),
    selectedCRNs: collection(text), filters: filters.prefault({}),
    preferences: (recovering ? schedulePreferences.catch(emptyPreferences) : schedulePreferences).nullish(),
    favoriteCombinations: collection(z.array(text)), manualPinsMigrated: bool.optional(),
    isPrimary: bool.default(false), createdAt: number.default(Date.now), updatedAt: number.default(Date.now),
  });

  const course = object({
    id, key: key.nullish(), label: text, title: text, credits: degreeCredits, ...credits, crn: text.nullish(),
    creditsFromImport: bool.optional(),
  }).refine(orderedCredits).transform(migrateDegreeCourse);
  const replacement = object({
    count: number.nullish(), hours: number.nullish(), likeRuleID: text.nullish(), likeRuleTitle: text.nullish(),
    courses: z.array(key), courseNumbers: z.union([
      object({ type: z.literal("sameAsRequirement") }), object({ type: z.literal("anyNumber") }),
      object({ type: z.literal("atLeast"), minimum: number }),
    ]).nullish(),
  });
  const substitution = object({
    id, ruleID: text, ruleTitle: text, note: text, approvedOn: number.nullish(), createdAt: number,
    change: z.union([
      object({ type: z.literal("waive") }), object({ type: z.literal("replace"), replacement }),
      object({ type: z.literal("countCourse"), course: key, rowID: text.nullish() }),
    ]),
  });
  const degreeFields = object({
    id: id.default(newId), name: text.default("Degree Plan"), program: text.nullish(),
    studentName: text.nullish(), studentID: text.nullish(), importedFrom: text.nullish(), printedAt: number.nullish(),
    completed: degreeRows(course),
    terms: degreeRows(object({
      id, season: z.enum(["winter", "spring", "summerA", "summerFull", "summerB", "fall"]),
      year: number, courses: rows(course),
    })),
    isPrimary: bool.default(false), createdAt: number.default(now), updatedAt: number.default(now),
    catalogYear: number.nullish(), catalogProgramPath: text.nullish(), catalogProgramTitle: text.nullish(),
    concentrationID: text.nullish(), substitutions: collection(substitution),
    courseEquivalences: collection(object({ id, course: key, countsAs: key, note: text })),
  });
  const degree = z.preprocess(
    (raw) => ({ plan: raw, rowIds: recovering ? rawCourseIds(raw) : undefined }),
    z.object({ plan: degreeFields, rowIds: z.array(text).optional() }),
  ).transform(({ plan, rowIds }, ctx) => {
    checkDegreeIds(plan.terms, "Semester", ctx);
    checkDegreeIds(plan.substitutions, "Substitution", ctx);
    checkDegreeIds(plan.courseEquivalences, "Course equivalence", ctx);
    checkDegreeIds([...plan.completed, ...plan.terms.flatMap((term) => term.courses)], "Course row", ctx, rowIds);
    return plan;
  });
  const watch = object({
    termCode, crn: id, courseKey: key, courseTitle: text, sectionLabel: text, addedAt: number,
    lastSeatsRemaining: number, lastWaitlistRemaining: number, seatCapacity: number,
    lastCheckedAt: number.nullish(), notifyOnWaitlist: bool, lastNotifiedAt: number.nullish(),
  });
  const preferenceFields = object({
    selectedTermCode: termCode.nullish(), preferredCampus: text.nullish(),
    hasCompletedOnboarding: bool.default(false), showWeekends: bool.default(false),
    autoRefreshSeats: bool.default(true), backgroundRefreshEnabled: bool.default(true),
    calendarStartHour: number.transform((hour) => clampHour(hour, 6, 12)).default(8),
    calendarEndHour: number.transform((hour) => clampHour(hour, 16, 23)).default(21),
    watchlistIntervalMinutes: number.min(1).max(120).default(15), notificationsEnabled: bool.default(false),
    searchLevel: z.enum(["all", "undergrad", "grad"]).optional(),
  });
  const preferences = preferenceFields.prefault({});
  const data = object({
    version: z.literal(1).default(1),
    preferences: recovering ? preferences.catch(({ input }) => {
      // Preserve valid choices even when a single preference is malformed.
      if (!input || typeof input !== "object") return preferences.parse({});
      const valid = Object.entries(input).filter(([name, value]) => {
        if (!Object.hasOwn(preferenceFields.shape, name)) return false;
        return preferenceFields.shape[name as keyof typeof preferenceFields.shape].safeParse(value).success;
      });
      return preferences.parse(Object.fromEntries(valid));
    }) : preferences,
    saved: collection(object({ termCode, key, savedAt: number })),
    recents: collection(object({ termCode, key, viewedAt: number })),
    plans: planCollection(plan), watchlist: collection(watch), searchHistory: collection(text), degreePlans: planCollection(degree),
  });
  return { data, degree, watch };
}
