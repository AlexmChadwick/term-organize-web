/** SPDX-License-Identifier: AGPL-3.0-only */

import { describe, expect, it, vi } from "vitest";
import { decodeBackup } from "./backup";
import { decodeBackup as stage } from "./backup-import";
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
  data.searchHistory.push("ARTD 3000");
  return data;
}

describe("web backups", () => {
  it("preserves a cleared degree name across saves and JSON backups but defaults a missing name", () => {
    const data = populatedBackup();
    data.degreePlans[0].name = "";
    expect.soft(saveUserData(data).degreePlans[0].name).toBe("");
    expect.soft(decodeBackup(JSON.parse(serializeUserData(data)))?.degreePlans[0].name).toBe("");
    expect(mergeUserData({ degreePlans: [{}] }).degreePlans[0].name).toBe("Degree Plan");
  });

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
      data.searchHistory = ["ZXQ", "ZXQ 1000", "zxq1000", "CS", "smith1234"];
      expect(decodeBackup({ ...data, subjects: ["ZXQ", "SMITH"] })?.searchHistory).toEqual(["CS"]);
      rememberCatalogSubjects(["CS", "ZXQ", "ZXQ", "test@example.invalid"]);
      rememberCatalogSubjects(["ZXY"]);
      expect([...storage.values()].map((value) => JSON.parse(value))).toEqual([["ZXQ", "ZXY"]]);
      saveUserData(data);
      const saved = loadUserData();
      expect(saved.searchHistory).toEqual(["ZXQ", "ZXQ 1000", "CS"]);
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

  it("turns a legacy local schedule into a complete, importable backup", () => {
    const schedule = { name: "Fall @ Oakland", termCode: "202730", courses: [] };
    const loaded = mergeUserData({ plans: [schedule] });
    const exported = JSON.parse(serializeUserData(loaded));
    expect(decodeBackup(exported)?.plans).toEqual(loaded.plans);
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

describe("backup replacement", () => {
  it("rejects duplicate identifiers in every editable collection before migration", () => {
    const data = populatedBackup();
    const schedule = data.plans[0];
    const plan = data.degreePlans[0];
    const term = plan.terms[0];
    const row = term.courses[0];
    const key = row.key!;
    const block = { id: "block", label: "Study", days: 2, start: 540, end: 600, strength: "required", isEnabled: true };
    const sub = { id: "sub", ruleID: "r", ruleTitle: "Core", note: "", createdAt: 1, change: { type: "waive" } };
    const pair = { id: "pair", course: key, countsAs: { subject: "CS", number: "3000" }, note: "" };
    const watch = {
      termCode: "202730", crn: "12345", courseKey: key, addedAt: 1, seatCapacity: 10, notifyOnWaitlist: true,
      lastSeatsRemaining: 0, lastWaitlistRemaining: 0, courseTitle: "Studio", sectionLabel: "Lecture",
    };
    for (const duplicate of [
      { plans: [schedule, { ...schedule, termCode: "202710" }] },
      { plans: [{ ...schedule, preferences: { ...schedule.preferences, blockedTimes: [block, block] } }] },
      { degreePlans: [plan, { ...plan, name: "Another" }] },
      { degreePlans: [{ ...plan, terms: [term, { ...term, courses: [] }] }] },
      { degreePlans: [{ ...plan, terms: [term, { ...term, id: "other" }] }] },
      { degreePlans: [{ ...plan, completed: [row] }] },
      { degreePlans: [{ ...plan, terms: [], completed: [row, row] }] },
      { degreePlans: [{ ...plan, substitutions: [sub, sub] }] },
      { degreePlans: [{ ...plan, courseEquivalences: [pair, pair] }] },
      { saved: [...data.saved, ...data.saved] }, { recents: [...data.recents, ...data.recents] },
      { watchlist: [watch, watch] },
    ]) {
      const file = { ...data, ...duplicate };
      expect.soft(stage(file)).toBeNull();
    }
    const other = { ...plan, id: "other", completed: [{ ...row, id: "new-row" }] };
    const valid = { ...data, degreePlans: [plan, other], watchlist: [watch, { ...watch, termCode: "202710" }] };
    expect(stage(valid)?.data).toEqual(valid);
  });
});

it.each(["Petition file: approved by advisor", "File: ask the registrar"])("keeps ordinary notes containing file: (%s)", (note) => {
  const data = populatedBackup();
  data.degreePlans[0].substitutions = [{
    id: "petition", ruleID: "core", ruleTitle: "Core", note, createdAt: 1, change: { type: "waive" },
  }];
  const restored = stage(JSON.parse(serializeUserData(data)));
  expect(restored?.data.degreePlans[0].substitutions[0].note).toBe(note);
});

it.each([
  "Audit (/Users/PathFixture/Downloads/plan.pdf)",
  "See: C:\\Users\\PathFixture\\plan.pdf",
  'Read "C:/Users/PathFixture/plan.pdf"',
  "Draft (file:///home/PathFixture/plan.pdf)",
  "Read:~/Documents/PathFixture/plan.pdf",
  "Notes [\\\\server\\PathFixture\\plan.pdf]",
  "Saved in /root/PathFixture/plan.pdf",
  "file:///private/tmp/PathFixture/plan.pdf",
  "file:/PathFixture/plan.pdf",
  "file:\\PathFixture\\plan.pdf",
  "file:C:/PathFixture/plan.pdf",
  "/run/media/PathFixture/USB/plan.pdf",
  "/c/Users/PathFixture/plan.pdf",
  "/cygdrive/c/Users/PathFixture/plan.pdf",
])("removes local paths embedded in planner prose but preserves the catalog path (%s)", (label) => {
  const data = populatedBackup();
  const path = "undergraduate/computer-information-science/computer-science/bscs/";
  data.degreePlans[0].catalogProgramPath = path;
  data.degreePlans[0].program = label;
  data.plans[0].name = label;
  const cleaned = stage(data)!;
  expect(cleaned.data.degreePlans[0].catalogProgramPath).toBe(path);
  expect(cleaned.removed).toEqual(new Set(["plan name", "program"]));
  expect(serializeUserData(data)).not.toMatch(/PathFixture|plan\.pdf/i);
});
