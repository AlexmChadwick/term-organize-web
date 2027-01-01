/** SPDX-License-Identifier: AGPL-3.0-only */

import { describe, expect, it, vi } from "vitest";
import { decodeBackup } from "./backup";
import { scheduleForDegreePlan } from "./degree/plan-edit";
import { parseDegreePlanText } from "./degree-format";
import { emptyPreferences } from "./preferences";
import { emptyUserData, loadUserData, mergeUserData, rememberCatalogSubjects, saveUserData, serializeUserData } from "./user";

function populatedBackup() {
  const data = emptyUserData();
  const { plan } = parseDegreePlanText("Plan Name: Example\nSpring 2027 (1.5 Hours)\nARTD 3000 (1.5 Hours) Studio");
  data.degreePlans = [plan];
  const schedule = scheduleForDegreePlan(data.plans, plan.terms[0], "202730")!.plan;
  schedule.preferences = emptyPreferences();
  const key = schedule.courses[0].key;
  data.saved.push({ key, termCode: "202730", savedAt: 1 });
  data.recents.push({ key, termCode: "202730", viewedAt: 2 });
  data.searchHistory.push("ARTD");
  return data;
}

describe("web backups", () => {
  it("reports only removed field names and keeps rejected drafts out of saves and exports", () => {
    const data = populatedBackup();
    const plan = data.degreePlans[0];
    plan.name = "NUID 1234";
    plan.program = "test@example.invalid";
    plan.terms[0].courses[0].title = "Workshop test@example.invalid notes";
    const removed = new Set<string>();
    const saved = saveUserData(data, removed);
    expect(removed).toEqual(new Set(["plan name", "program", "course title"]));
    expect(saved.degreePlans[0]).toMatchObject({ name: "Degree Plan", program: "" });
    expect(saved.degreePlans[0].terms[0].courses[0].title).toBe("");
    expect(serializeUserData(data)).not.toMatch(/NUID|example\.invalid/);
    expect(plan.terms[0].courses[0].title).toBe("Workshop test@example.invalid notes");
  });

  it("drops rejected instructor names instead of keeping blank entries", () => {
    const data = populatedBackup();
    data.plans[0].preferences = emptyPreferences();
    data.plans[0].preferences.preferredInstructors = ["Smith, Alex", "jane.doe@northeastern.edu", ""];
    data.plans[0].preferences.avoidedInstructors = ["NUID 1234"];
    const saved = saveUserData(data);
    expect(saved.plans[0].preferences?.preferredInstructors).toEqual(["Smith, Alex"]);
    expect(saved.plans[0].preferences?.avoidedInstructors).toEqual([]);
    expect(serializeUserData(data)).not.toMatch(/northeastern\.edu|NUID 1234/);
  });

  it("retains catalog searches without a schedule and drops unknown subjects on save and reload", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
    try {
      const data = emptyUserData();
      data.searchHistory = ["CS", "smith1234", "cs 3000"];
      saveUserData(data);
      expect(loadUserData().searchHistory).toEqual(["CS", "cs 3000"]);
      expect(decodeBackup(JSON.parse(serializeUserData(data)))?.searchHistory).toEqual(["CS", "cs 3000"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("learns extra subjects only from catalogs and never includes the subject cache in a backup", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) });
    try {
      const data = emptyUserData();
      data.searchHistory = ["ZXQ", "zxq1000", "CS", "smith1234"];
      expect(decodeBackup({ ...data, subjects: ["ZXQ", "SMITH"] })?.searchHistory).toEqual(["CS"]);
      rememberCatalogSubjects(["CS", "ZXQ", "ZXQ", "test@example.invalid"]);
      rememberCatalogSubjects(["ZXY"]);
      expect([...storage.values()].map((value) => JSON.parse(value))).toEqual([["ZXQ", "ZXY"]]);
      saveUserData(data);
      const saved = loadUserData();
      expect(saved.searchHistory).toEqual(["ZXQ", "zxq1000", "CS"]);
      const backup = serializeUserData(saved);
      expect(backup).not.toContain("ZXY");
      expect(decodeBackup(JSON.parse(backup))?.searchHistory).toEqual(saved.searchHistory);
      storage.clear();
      expect(decodeBackup(JSON.parse(backup))?.searchHistory).toEqual(["CS"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("round trips a complete export with or without saved plans", () => {
    for (const data of [emptyUserData(), populatedBackup()]) {
      const exported = JSON.parse(JSON.stringify(data));
      expect(decodeBackup(exported)).toEqual(exported);
    }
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

it("downgrades old free-form degree keys without dropping the row or accepting bad schedule keys", () => {
  const data = populatedBackup();
  const rows = data.degreePlans[0].terms[0].courses;
  const key = { subject: "STUDENT", number: "123456789" };
  const local = { ...rows[0], id: "local", key, label: "Project placeholder" };
  rows.push(local);
  expect(decodeBackup(data)?.degreePlans[0].terms[0].courses).toEqual([rows[0], { ...local, key: null }]);
  data.plans[0].courses[0].key = key;
  expect(decodeBackup(data)).toBeNull();
});

it("removes legacy identity fields, file metadata and paths before saving a backup", () => {
  const data = populatedBackup();
  const degree = data.degreePlans[0];
  Object.assign(degree, { studentName: "Synthetic Student", studentID: "000000000", importedFrom: "fixture.pdf" });
  Object.assign(degree.terms[0].courses[0], { title: "file:///private/example.pdf", extra: "ignore" });
  const decoded = decodeBackup(data);
  expect(decoded?.degreePlans[0].terms[0].courses[0].key).toEqual({ subject: "ARTD", number: "3000" });
  expect(JSON.stringify(decoded)).not.toMatch(/student|000000000|fixture\.pdf|file:|example\.pdf|ignore/i);
});

it("rejects ID labels even when the number looks like a course", () => {
  const data = populatedBackup();
  data.watchlist = [{
    termCode: "202730", crn: "12345", courseKey: { subject: "NUID", number: "1234" },
    sectionLabel: "Lecture", courseTitle: "Test", addedAt: 1, lastSeatsRemaining: 0,
    lastWaitlistRemaining: 0, seatCapacity: 20, notifyOnWaitlist: false,
  }];
  expect(decodeBackup(data)).toBeNull();
});
