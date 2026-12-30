/** SPDX-License-Identifier: AGPL-3.0-only */

import { describe, expect, it } from "vitest";
import { decodeBackup } from "./backup";
import { scheduleForDegreePlan } from "./degree/plan-edit";
import { parseDegreePlanText } from "./degree-format";
import { emptyPreferences } from "./preferences";
import { emptyUserData, mergeUserData, serializeUserData } from "./user";

function populatedBackup() {
  const data = emptyUserData();
  const { plan } = parseDegreePlanText("Plan Name: Example\nSpring 2027 (1.5 Hours)\nARTD 3000 (1.5 Hours) Studio");
  data.degreePlans = [plan];
  const schedule = scheduleForDegreePlan(data.plans, plan.terms[0], "202730")!.plan;
  schedule.preferences = emptyPreferences();
  const key = schedule.courses[0].key;
  data.saved.push({ key, termCode: "202730", savedAt: 1 });
  data.recents.push({ key, termCode: "202730", viewedAt: 2 });
  data.searchHistory.push("ARTD 3000");
  return data;
}

describe("web backups", () => {
  it("round trips a complete export with or without saved plans", () => {
    for (const data of [emptyUserData(), populatedBackup()]) {
      const exported = JSON.parse(JSON.stringify(data));
      expect(decodeBackup(exported)).toEqual({ data: exported, removed: new Set() });
    }
  });

  it("turns a legacy local schedule into a complete, importable backup", () => {
    const schedule = { name: "Fall @ Oakland", termCode: "202730", courses: [] };
    const loaded = mergeUserData({ plans: [schedule] });
    const exported = JSON.parse(serializeUserData(loaded));
    expect(decodeBackup(exported)?.data.plans).toEqual(loaded.plans);
    expect(loaded.plans[0]).toMatchObject(schedule);
    expect(decodeBackup({ ...exported, plans: [schedule] })).toBeNull();
  });

  it("requires the version, preferences and all collections before applying defaults", () => {
    const data = emptyUserData();
    for (const key of Object.keys(data)) expect(decodeBackup({ ...data, [key]: undefined })).toBeNull();
    for (const value of [null, "text", [], {}, { version: 1 }, { ...data, version: 2 }, { ...data, preferences: [] }]) {
      expect(decodeBackup(value)).toBeNull();
    }
    expect(mergeUserData({})).toEqual(data);
  });

  it("rejects the entire file if any collection would lose or misread an entry", () => {
    const data = populatedBackup();
    const plan = data.plans[0];
    const degree = data.degreePlans[0];
    const term = degree.terms[0];
    for (const broken of [
      { preferences: { ...data.preferences, showWeekends: "yes" } },
      { saved: [null] }, { recents: [{ key: {} }] }, { searchHistory: ["ok", 1] },
      { watchlist: [{}] }, { plans: [plan, null] }, { plans: [{ ...plan, courses: [null] }] },
      { plans: [{ ...plan, preferences: { ...plan.preferences, blockedTimes: {} } }] },
      { plans: [{ ...plan, selectedCRNs: "12345" }] },
      { degreePlans: [degree, {}] }, { degreePlans: [{ ...degree, completed: {} }] },
      { degreePlans: [{ ...degree, terms: [{ ...term, courses: [{ ...term.courses[0], credits: "4" }] }] }] },
      { degreePlans: [{ ...degree, substitutions: [null] }] },
      { degreePlans: [{ ...degree, courseEquivalences: "test" }] },
    ]) expect(decodeBackup({ ...data, ...broken })).toBeNull();
  });
});
