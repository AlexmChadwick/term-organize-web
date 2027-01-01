/** SPDX-License-Identifier: AGPL-3.0-only */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planCourseRows, removePlanCourseRow } from "./degree-logic";
import { parseDegreePlanText } from "./degree-format";
import { runDegreeAudit } from "./degree/audit";
import { requirements } from "./degree/swift-fixtures";
import { courseColorAt } from "./models";
import { emptyPreferences } from "./preferences";
import { importCreditWarning, refreshRowCredits, savedCreditWarning } from "./variable-credits";
import {
  emptyPlanFilters, emptyUserData, exportUserData, importUserData, loadUserData, mergeUserData,
  portableWatchlist, readRecentCourseUpdate, readUserStorage, saveUserData, type UserData,
} from "./user";

const storageKey = "term-organize.user.v1";
const termCode = "202730";
const key = { subject: "TEST", number: "1000" };
const other = { subject: "TEST", number: "1001" };

function fixture(): UserData {
  const data = emptyUserData();
  data.preferences = { ...data.preferences, selectedTermCode: termCode, showWeekends: true, searchLevel: "grad" };
  data.saved = [{ termCode, key, savedAt: 0 }];
  data.recents = [{ termCode, key, viewedAt: 1 }];
  data.searchHistory = ["a & b", "café"];
  data.watchlist = [{
    termCode, crn: "12345", courseKey: key, courseTitle: "Example", sectionLabel: "Lecture 01",
    addedAt: 1, lastSeatsRemaining: -1, lastWaitlistRemaining: 0, seatCapacity: 20,
    lastCheckedAt: 4, notifyOnWaitlist: false, lastNotifiedAt: null,
  }];
  data.plans = [{
    id: "schedule", name: "Example", termCode, isPrimary: false, createdAt: 1, updatedAt: 2,
    courses: [{ key, isRequired: false, excludedCRNs: ["12346"], pinnedCRN: "12345",
      colorIndex: 0, credits: 3, creditLow: 1, creditHigh: 4 }],
    selectedCRNs: ["12345"], favoriteCombinations: [["12345"], ["12346"]], manualPinsMigrated: true,
    filters: { ...emptyPlanFilters(), campus: "Boston", earliestStart: null, courseCount: 1 },
    preferences: { ...emptyPreferences(), timeOfDay: { morning: "okay" }, creditTarget: { lower: 3, upper: 12 },
      blockedTimes: [{ id: "b", days: 2, label: "Busy", start: 540, end: 600, isEnabled: false, strength: "required" }] },
  }];
  const row = { id: "done", key, label: "Example", title: "Example", credits: 3, crn: "12345" };
  data.degreePlans = [{
    id: "degree", name: "Degree", createdAt: 1, updatedAt: 2, isPrimary: true, catalogYear: 2026,
    catalogProgramPath: "example", catalogProgramTitle: "Example", concentrationID: "sample",
    completed: [row], terms: [{ id: "t", season: "summerB", year: 2027,
      courses: [{ ...row, id: "next", crn: "12346", creditLow: 1, creditHigh: 4 }] }],
    substitutions: [{ id: "sub", ruleID: "rule", ruleTitle: "Rule", createdAt: 1,
      change: { type: "countCourse", course: key, rowID: row.id }, note: "Count once" }],
    courseEquivalences: [{ id: "eq", course: key, countsAs: other, note: "Equivalent" }],
  }];
  return data;
}

function install(raw?: string) {
  const map = new Map<string, string>();
  if (raw !== undefined) map.set(storageKey, raw);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => map.set(key, value),
  });
  return map;
}

beforeEach(() => {
  vi.stubGlobal("navigator", { locks: { request: async (_name: string, write: () => unknown) => write() } });
});
afterEach(() => vi.unstubAllGlobals());

describe("browser persistence", () => {
  it.each(["", "{", "null", "[]", "false", "{}", '{"version":2,"plans":[]}', '{"saved":"bad"}'])(
    "protects damaged and unsupported saves from startup writes (%#)", async (raw) => {
      const map = install(raw);
      expect(readUserStorage().protected).toBe(true);
      const user = loadUserData();
      expect(user).toEqual(emptyUserData());
      expect(await saveUserData(user, readUserStorage())).toBeNull();
      expect(map.get(storageKey)).toBe(raw);
      expect(await saveUserData(fixture(), readUserStorage(), true)).not.toBeNull();
      expect(loadUserData()).toEqual(fixture());
    },
  );

  it("keeps good siblings when nested records fail", async () => {
    const good = fixture();
    const degree = good.degreePlans[0]!;
    const plan = good.plans[0]!;
    const raw = JSON.stringify({
      ...good, saved: [null, { key: {} }, ...good.saved], recents: [...good.recents, false],
      watchlist: [null, ...good.watchlist], searchHistory: [...good.searchHistory, 42],
      plans: [null, { ...plan, courses: [null, ...plan.courses], favoriteCombinations: [42, ...plan.favoriteCombinations] }],
      degreePlans: [{ completed: "broken" }, { ...degree, completed: [null, ...degree.completed],
        terms: [null, { courses: {} }, ...degree.terms], substitutions: [null, ...degree.substitutions] }],
    });
    const map = install(raw);
    expect(loadUserData()).toEqual(good);
    expect(await saveUserData(good, readUserStorage())).toBeNull();
    expect(map.get(storageKey)).toBe(raw);
  });

  it("retains additive local fields through edits and fills legacy defaults", async () => {
    const map = install(JSON.stringify({ extra: 2, preferences: { extra: 3, showWeekends: true },
      plans: [{ id: "legacy", name: "Test", termCode, courses: [], extra: 4 }] }));
    const user = loadUserData();
    expect(user.plans[0]?.filters).toEqual(emptyPlanFilters());
    expect(user.preferences.calendarStartHour).toBe(8);
    user.searchHistory.push("edit");
    expect(await saveUserData(user, readUserStorage())).not.toBeNull();
    expect(JSON.parse(map.get(storageKey)!)).toMatchObject({
      version: 1, extra: 2, preferences: { extra: 3, showWeekends: true }, plans: [{ extra: 4 }], searchHistory: ["edit"],
    });
  });

  it.each([
    { credits: 128, start: 8, end: 21, expectedStart: 8, expectedEnd: 21 },
    { credits: 4, start: 8.5, end: 20.2, expectedStart: 9, expectedEnd: 20 },
    { credits: 100, start: 5, end: 1e20, expectedStart: 6, expectedEnd: 23 },
    { credits: 3_000_000_000, start: 14, end: 15, expectedStart: 12, expectedEnd: 16 },
  ])("keeps an older profile editable with $credits credits and a $start start hour", async ({
    credits, start, end, expectedStart, expectedEnd,
  }) => {
    const user = fixture();
    user.degreePlans[0]!.completed[0]!.credits = credits;
    const raw = JSON.stringify({
      ...user, preferences: { ...user.preferences, calendarStartHour: start, calendarEndHour: end },
    });
    install(raw);
    user.preferences.calendarStartHour = expectedStart;
    user.preferences.calendarEndHour = expectedEnd;
    const loaded = readUserStorage();
    expect(loaded.protected).toBe(false);
    expect(loaded.data).toEqual(user);
    expect(importUserData(raw)).toEqual(user);
    const edited = { ...loaded.data, searchHistory: ["edit"] };
    expect(await saveUserData(edited, loaded)).not.toBeNull();
    const reloaded = readUserStorage();
    expect(reloaded.protected).toBe(false);
    expect(reloaded.data).toEqual(edited);
    expect(importUserData(exportUserData(reloaded.data))).toEqual(edited);
  });

  it("preserves oversized saved credits in degree and schedule rows with catalog ranges", () => {
    const user = fixture();
    const degree = user.degreePlans[0]!.terms[0]!.courses[0]!;
    const schedule = user.plans[0]!.courses[0]!;
    degree.credits = schedule.credits = 128;
    expect(importUserData(exportUserData(user))).toEqual(user);
    expect(mergeUserData({ ...user, saved: [null, ...user.saved] })).toEqual(user);
    expect(importCreditWarning(degree)).toContain("128");
    for (const row of [degree, schedule]) {
      expect(refreshRowCredits(row, { minCredits: 2, maxCredits: 6 }).credits).toBe(128);
    }
  });

  it.each([
    { credits: "128" },
    { creditLow: -1, creditHigh: 4 }, { creditLow: 1, creditHigh: 100 },
    { creditLow: 4, creditHigh: 1 },
  ])("rejects unsafe elective credits and audits the surviving rows (%#)", async (patch) => {
    const user = fixture();
    const plan = user.degreePlans[0]!;
    Object.assign(plan.completed[0]!, patch);
    const raw = JSON.stringify(user);
    expect(() => importUserData(raw)).toThrow();
    const map = install(raw);
    const recovered = readUserStorage();
    expect(recovered.protected).toBe(true);
    const degree = recovered.data.degreePlans[0]!;
    expect(degree.completed).toEqual([]);
    expect(runDegreeAudit(degree, requirements()).generalElectives.map((use) => use.id)).toEqual(["next"]);
    expect(await saveUserData(recovered.data, recovered)).toBeNull();
    expect(map.get(storageKey)).toBe(raw);

    const schedule = fixture();
    Object.assign(schedule.plans[0]!.courses[0]!, patch);
    expect(() => importUserData(JSON.stringify(schedule))).toThrow();
  });

  it("points a fixed schedule row to Degree, where its credits can be changed", () => {
    expect(savedCreditWarning(128)).toBe("Kept 128 saved credits. Review this row. New entries are limited to 99 credits.");
    expect(savedCreditWarning(128, false)).toBe(
      "Kept 128 saved credits. Correct it in Degree, then open the semester as a schedule again. New entries are limited to 99 credits.");
    expect(savedCreditWarning(99, false)).toBeNull();
  });

  it.each([
    { saved: -4, repaired: 0 }, { saved: -0.5, repaired: 0 }, { saved: null, repaired: 4 },
  ])("keeps a degree row and a schedule row saved with $saved credits", async ({ saved, repaired }) => {
    const user = fixture();
    const degree = user.degreePlans[0]!;
    const schedule = user.plans[0]!.courses[0]!;
    degree.completed[0]!.credits = repaired;
    schedule.credits = repaired === 4 ? undefined : repaired;
    schedule.creditLow = schedule.creditHigh = undefined;
    const written = structuredClone(user);
    written.degreePlans[0]!.completed[0]!.credits = saved as number;
    written.plans[0]!.courses[0]!.credits = saved as number;
    const raw = JSON.stringify(written);
    const map = install(raw);

    const loaded = readUserStorage();
    expect(loaded.protected).toBe(false);
    expect(loaded.data).toEqual(user);
    expect(importUserData(raw)).toEqual(user);
    expect(exportUserData(loaded.data)).toBe(exportUserData(user));

    const edited = { ...loaded.data, searchHistory: ["edit"] };
    expect(await saveUserData(edited, loaded)).not.toBeNull();
    expect(map.get(storageKey)).not.toBe(raw);
    const reloaded = readUserStorage();
    expect(reloaded.protected).toBe(false);
    expect(reloaded.data).toEqual(edited);
    expect(importUserData(exportUserData(reloaded.data))).toEqual(edited);
    expect(reloaded.data.degreePlans[0]!.completed).toHaveLength(1);
    expect(reloaded.data.degreePlans[0]!.completed[0]!.credits).toBe(repaired);
  });

  it("skips oversized rows on a new View Plan import", async () => {
    install();
    const lines = ["Transfer Credit (99.0 Hours) Example", "Transfer Credit (100.0 Hours) Example", "Total (128.0 Hours)"];
    const { plan, skippedLines } = parseDegreePlanText(["Plan Name: Sample", ...lines].join("\n"));
    const user = { ...emptyUserData(), degreePlans: [plan] };
    expect(await saveUserData(user, readUserStorage())).not.toBeNull();
    expect(skippedLines).toEqual(lines.slice(1));
    expect(importUserData(exportUserData(loadUserData())).degreePlans[0]?.completed).toMatchObject([
      { label: "Transfer Credit", credits: 99 },
    ]);
  });

  it("preserves printed hours outside the catalog range in JSON backups", () => {
    const user = fixture();
    const row = user.degreePlans[0]!.terms[0]!.courses[0]!;
    row.credits = 1.5;
    row.creditsFromImport = true;
    expect(importUserData(exportUserData(user))).toEqual(user);
  });

  it("keeps fractional and boundary credits without a variable range", () => {
    for (const credits of [0, 0.5, 99]) {
      const user = fixture();
      user.degreePlans[0]!.completed[0]!.credits = credits;
      expect(importUserData(JSON.stringify(user))).toEqual(user);
    }
  });

  it("rejects a fractional palette index and recovers the course without replacing the original", async () => {
    const user = fixture();
    user.plans[0]!.courses[0]!.colorIndex = 0.5;
    const raw = JSON.stringify(user);
    expect(() => importUserData(raw)).toThrow();
    const map = install(raw);
    const recovered = readUserStorage();
    expect(recovered.protected).toBe(true);
    expect(recovered.data).toEqual(fixture());
    const course = recovered.data.plans[0]!.courses[0]!;
    expect(courseColorAt(course.colorIndex).stroke).toBeTruthy();
    expect(importUserData(exportUserData(recovered.data))).toEqual(fixture());
    expect(await saveUserData(recovered.data, recovered)).toBeNull();
    expect(map.get(storageKey)).toBe(raw);
  });

  it.each(["completed", "terms"] as const)("treats a legacy null %s list as empty without losing siblings", (field) => {
    const user = fixture();
    const degree = user.degreePlans[0]!;
    const legacy = { ...user, degreePlans: [{ ...degree, [field]: null }] };
    const expected = { ...user, degreePlans: [{ ...degree, [field]: [] }] };
    install(JSON.stringify(legacy));
    expect(readUserStorage()).toMatchObject({ data: expected, protected: false });
    expect(importUserData(JSON.stringify(legacy))).toEqual(expected);
    expect(mergeUserData({ ...legacy, saved: [null, ...user.saved] })).toEqual(expected);
  });

  it.each(["plans", "degreePlans"] as const)("rejects duplicate IDs in %s and protects the original save", async (field) => {
    const user = fixture();
    const first = user[field][0]!;
    const raw = JSON.stringify({ ...user, [field]: [first, { ...first, name: "Another plan" }] });
    expect(() => importUserData(raw)).toThrow(/unique/);
    const map = install(raw);
    const recovered = readUserStorage();
    expect(recovered.protected).toBe(true);
    expect(recovered.data[field].map((plan) => plan.name)).toEqual([first.name, "Another plan"]);
    expect(recovered.data[field][1]?.id).not.toBe(first.id);
    expect(importUserData(exportUserData(recovered.data))).toEqual(recovered.data);
    expect(await saveUserData(recovered.data, recovered)).toBeNull();
    expect(map.get(storageKey)).toBe(raw);
  });

  it.each(["semesters", "completed and planned", "two semesters", "same semester"] as const)(
    "rejects duplicate IDs in a degree (%s) and keeps each recovered item independent", async (scenario) => {
      const user = fixture();
      const degree = user.degreePlans[0]!;
      const term = degree.terms[0]!;
      const row = term.courses[0]!;
      if (scenario === "semesters") degree.terms.push({ ...term, season: "fall", courses: [] });
      if (scenario === "completed and planned") row.id = degree.completed[0]!.id;
      if (scenario === "two semesters") degree.terms.push({ ...term, id: "fall", season: "fall" });
      if (scenario === "same semester") term.courses.push({ ...row });
      const raw = JSON.stringify(user);
      expect(() => importUserData(raw)).toThrow(/unique/);
      const map = install(raw);
      const recovered = readUserStorage();
      expect(recovered.protected).toBe(true);
      const plan = recovered.data.degreePlans[0]!;
      expect(plan.terms.map((item) => item.season)).toEqual(degree.terms.map((item) => item.season));
      expect(new Set(plan.terms.map((item) => item.id)).size).toBe(plan.terms.length);
      const rows = planCourseRows(plan);
      expect(rows.map((item) => item.crn)).toEqual(planCourseRows(degree).map((item) => item.crn));
      for (const item of rows) {
        expect(planCourseRows(removePlanCourseRow(plan, item.id))).toEqual(rows.filter((other) => other !== item));
      }
      const change = plan.substitutions[0]!.change;
      expect(change).toEqual(degree.substitutions[0]!.change);
      expect(rows.some((item) => item.id === "done")).toBe(scenario !== "completed and planned");
      expect(importUserData(exportUserData(recovered.data))).toEqual(recovered.data);
      expect(await saveUserData(recovered.data, recovered)).toBeNull();
      expect(map.get(storageKey)).toBe(raw);
    },
  );

  it.each(["substitutions", "courseEquivalences"] as const)(
    "rejects duplicate %s IDs and keeps both exceptions in protected recovery", async (field) => {
      const user = fixture();
      const plan = user.degreePlans[0]!;
      if (field === "substitutions") {
        plan.substitutions.push({ ...plan.substitutions[0]!, ruleID: "another" });
      } else {
        plan.courseEquivalences.push({ ...plan.courseEquivalences[0]!, course: other, countsAs: key });
      }
      const raw = JSON.stringify(user);
      expect(() => importUserData(raw)).toThrow(/unique/);
      const map = install(raw);
      const recovered = readUserStorage();
      expect(recovered.protected).toBe(true);
      const entries = recovered.data.degreePlans[0]![field];
      expect(entries).toHaveLength(2);
      expect(new Set(entries.map((item) => item.id)).size).toBe(2);
      expect(importUserData(exportUserData(recovered.data))).toEqual(recovered.data);
      expect(await saveUserData(recovered.data, recovered)).toBeNull();
      expect(map.get(storageKey)).toBe(raw);
    },
  );

  it("allows ID reuse across degrees and between exception collections", () => {
    const user = fixture();
    user.degreePlans[0]!.courseEquivalences[0]!.id = user.degreePlans[0]!.substitutions[0]!.id;
    user.degreePlans.push({ ...user.degreePlans[0]!, id: "other" });
    expect(importUserData(JSON.stringify(user))).toEqual(user);
  });

  it("allows a degree and a schedule to share an ID", () => {
    const user = fixture();
    user.degreePlans[0]!.id = user.plans[0]!.id;
    expect(importUserData(JSON.stringify(user))).toEqual(user);
  });

  it("adopts only recent courses and preserves the watchlist revision", async () => {
    const map = install();
    const first = (await saveUserData(fixture(), readUserStorage()))!;
    const next = { ...first.data, recents: [{ termCode, key: other, viewedAt: 2 }] };
    const saved = (await saveUserData(next, first))!;
    const update = readRecentCourseUpdate(first);
    expect(update).toEqual(saved);
    expect(update?.data.watchlist).toBe(first.data.watchlist);

    for (const change of [{ plans: [] }, { extra: true }, { version: 2 }, { recents: [null] }]) {
      map.set(storageKey, JSON.stringify({ ...JSON.parse(saved.revision!), ...change }));
      expect(readRecentCourseUpdate(first)).toBeNull();
    }
    map.clear();
    expect(readRecentCourseUpdate(first)).toBeNull();
  });

  it("checks the last successful revision before writing, even before a storage event arrives", async () => {
    const map = install();
    const first = readUserStorage();
    const saved = (await saveUserData(fixture(), first))!;
    expect(await saveUserData(emptyUserData(), first)).toBeNull();
    const imported = (await saveUserData(emptyUserData(), saved, true))!;
    expect(await saveUserData(fixture(), saved)).toBeNull();
    expect(await saveUserData(fixture(), saved, true)).toBeNull();
    expect(map.get(storageKey)).toBe(imported.revision);
    map.clear();
    expect(await saveUserData(fixture(), imported)).toBeNull();
    expect(map.has(storageKey)).toBe(false);
  });

  it("checks the revision inside the lock when an erase and stale autosave overlap", async () => {
    const original = JSON.stringify(fixture());
    const map = install(original);
    const first = readUserStorage();
    const second = readUserStorage();
    const queued: Array<() => void> = [];
    const request = vi.fn((_name: string, write: () => unknown) =>
      new Promise((resolve) => queued.push(() => resolve(write()))));
    vi.stubGlobal("navigator", { locks: { request } });
    const erase = saveUserData(emptyUserData(), first, true);
    second.data.searchHistory.push("unsaved");
    const edit = saveUserData(second.data, second);
    expect(request.mock.calls.map(([name]) => name)).toEqual([storageKey, storageKey]);
    expect(map.get(storageKey)).toBe(original);
    queued.shift()!();
    const saved = await erase;
    expect(saved?.data).toEqual(emptyUserData());
    queued.shift()!();
    expect(await edit).toBeNull();
    expect(map.get(storageKey)).toBe(saved?.revision);
  });

  it("leaves stored bytes alone when the browser cannot grant a lock", async () => {
    const original = JSON.stringify(fixture());
    const map = install(original);
    for (const locks of [undefined, { request: async () => { throw new Error("denied"); } }]) {
      vi.stubGlobal("navigator", { locks });
      expect(await saveUserData(emptyUserData(), readUserStorage(), true)).toBeNull();
      expect(map.get(storageKey)).toBe(original);
    }
  });

  it("handles missing storage, read denial and quota errors", async () => {
    const fail = () => { throw new Error("unavailable"); };
    for (const storage of [undefined, { getItem: fail }, { getItem: () => null, setItem: fail }]) {
      vi.stubGlobal("localStorage", storage);
      expect(readUserStorage().protected).toBe(storage == null || storage.getItem === fail);
      expect(loadUserData()).toEqual(emptyUserData());
      expect(await saveUserData(fixture(), readUserStorage())).toBeNull();
    }
  });

  it("falls back on invalid preference types", () => {
    expect(mergeUserData({ preferences: { selectedTermCode: termCode, showWeekends: 1 } }).preferences)
      .toEqual({ ...emptyUserData().preferences, selectedTermCode: termCode });
    for (const preferences of [{ selectedTermCode: {} }, { calendarEndHour: "20" }, { showWeekends: "false" }]) {
      expect(mergeUserData({ preferences }).preferences).toEqual(emptyUserData().preferences);
    }
  });
});

describe("Settings JSON", () => {
  it("round trips all collections through storage and two portable transfers", async () => {
    const expected = fixture();
    install();
    expect(await saveUserData(expected, readUserStorage())).not.toBeNull();
    const json = exportUserData(loadUserData());
    const imported = importUserData(json);
    expect(imported).toEqual(expected);
    expect(exportUserData(imported)).toBe(json);
    expect(await saveUserData(imported, readUserStorage())).not.toBeNull();
    expect(loadUserData()).toEqual(expected);
  });

  it("migrates older backups without optional collections or pins", () => {
    const legacy = fixture();
    delete legacy.plans[0]!.manualPinsMigrated;
    delete legacy.plans[0]!.preferences;
    const imported = importUserData(JSON.stringify({ ...legacy, degreePlans: undefined, searchHistory: undefined }));
    expect(imported).toEqual({ ...legacy, degreePlans: [], searchHistory: [] });
  });

  it("leaves the old save untouched when a valid replacement exceeds quota", async () => {
    const original = JSON.stringify(fixture());
    vi.stubGlobal("localStorage", {
      getItem: () => original,
      setItem: () => { throw new Error("full"); },
    });
    expect(await saveUserData(importUserData(exportUserData(emptyUserData())), readUserStorage(), true)).toBeNull();
    expect(loadUserData()).toEqual(fixture());
  });

  it("keeps private metadata local and strips unknown nested fields from backups and alerts", async () => {
    const user = fixture();
    Object.assign(user, { catalog: "private" });
    Object.assign(user.preferences, { subscription: "private" });
    Object.assign(user.degreePlans[0]!, { studentName: "private", studentID: "private", importedFrom: "private" });
    Object.assign(user.watchlist[0]!, { extra: "private", courseKey: { ...key, extra: "private" } });
    install();
    expect(await saveUserData(user, readUserStorage())).not.toBeNull();
    const local = loadUserData();
    expect(exportUserData(local)).not.toContain("private");
    expect(importUserData(JSON.stringify(local))).toEqual(fixture());
    expect(portableWatchlist(local.watchlist)).toEqual(fixture().watchlist);
    expect(local).toEqual(user);
    expect(loadUserData()).toEqual(user);
  });

  it.each(["{", "null", "[]", "{}", '{"version":1,"plans":[]}',
    JSON.stringify({ ...fixture(), version: 2 }),
    JSON.stringify({ ...fixture(), plans: [null] }),
    JSON.stringify({ ...fixture(), degreePlans: [{ terms: [{ courses: null }] }] }),
    JSON.stringify({ ...fixture(), saved: [fixture().saved[0], false] }),
  ])("rejects incomplete, newer or malformed imports (%#)", (input) => {
    expect(() => importUserData(input)).toThrow();
  });
});
