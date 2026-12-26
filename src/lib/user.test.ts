/** SPDX-License-Identifier: AGPL-3.0-only */

import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyPreferences } from "./preferences";
import {
  emptyPlanFilters, emptyUserData, loadUserData, mergeUserData,
  saveUserData, type UserData,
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

afterEach(() => vi.unstubAllGlobals());

describe("browser persistence", () => {
  it.each(["", "{", "null", "[]", "false", "{}", '{"version":2,"plans":[]}', '{"saved":"bad"}'])(
    "protects damaged and unsupported saves from startup writes (%#)", (raw) => {
      const map = install(raw);
      const user = loadUserData();
      expect(user).toEqual(emptyUserData());
      expect(saveUserData(user)).toBe(false);
      expect(map.get(storageKey)).toBe(raw);
      expect(saveUserData(fixture(), true)).toBe(true);
      expect(loadUserData()).toEqual(fixture());
    },
  );

  it("keeps good siblings when nested records fail", () => {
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
    expect(saveUserData(good)).toBe(false);
    expect(map.get(storageKey)).toBe(raw);
  });

  it("retains additive local fields through edits and fills legacy defaults", () => {
    const map = install(JSON.stringify({ extra: 2, preferences: { extra: 3, showWeekends: true },
      plans: [{ id: "legacy", name: "Test", termCode, courses: [], extra: 4 }] }));
    const user = loadUserData();
    expect(user.plans[0]?.filters).toEqual(emptyPlanFilters());
    expect(user.preferences.calendarStartHour).toBe(8);
    user.searchHistory.push("edit");
    expect(saveUserData(user)).toBe(true);
    expect(JSON.parse(map.get(storageKey)!)).toMatchObject({
      version: 1, extra: 2, preferences: { extra: 3, showWeekends: true }, plans: [{ extra: 4 }], searchHistory: ["edit"],
    });
  });

  it("handles missing storage, read denial and quota errors", () => {
    const fail = () => { throw new Error("unavailable"); };
    for (const storage of [undefined, { getItem: fail }, { getItem: () => null, setItem: fail }]) {
      vi.stubGlobal("localStorage", storage);
      expect(loadUserData()).toEqual(emptyUserData());
      expect(saveUserData(fixture())).toBe(false);
    }
  });

  it("falls back on invalid preference types and unsafe calendar ranges", () => {
    expect(mergeUserData({ preferences: { selectedTermCode: termCode, showWeekends: 1 } }).preferences)
      .toEqual({ ...emptyUserData().preferences, selectedTermCode: termCode });
    for (const preferences of [{ selectedTermCode: {} }, { calendarEndHour: 1e20 }, { showWeekends: "false" }]) {
      expect(mergeUserData({ preferences }).preferences).toEqual(emptyUserData().preferences);
    }
  });
});
