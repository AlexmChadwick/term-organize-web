import { afterEach, describe, expect, it, vi } from "vitest";
import { makePlan } from "./app-state";
import { decodeDismissed, dismissPair } from "./degree/suggestions";
import { decodeBackup } from "./backup-import";
import { course, emptyPlan, samplePlan, substitution, term } from "./degree/swift-fixtures";
import { emptyPreferences } from "./preferences";
import { catalogKey, privateText } from "./privacy";
import { normalizeSubscription } from "./push-logic";
import { section } from "./schedule/swift-fixtures";
import { catalogQuery } from "./search";
import { emptyUserData, loadUserData, mergeUserData, saveUserData, serializeUserData } from "./user";

const id = "000000000";
const address = "sample@example.invalid";
const marker = /sample|000000000|student|importedFrom|\.invalid|personal|secret/i;
const key = { subject: "CS", number: "3000" };

function legacy() {
  const plan = samplePlan();
  const schedule = makePlan("202730");
  const extras = { studentName: "Sample Person", studentID: id, importedFrom: "personal.pdf", other: "Secret" };
  return {
    ...emptyUserData(), ...extras,
    preferences: { ...emptyUserData().preferences, selectedTermCode: address, ...extras },
    searchHistory: ["CS 3000", address, "orgo", "Sample Person", "12345", id, "NUID 1234"],
    saved: [{ key: { ...key, ...extras }, termCode: "202730", savedAt: 1, name: "Secret" }],
    recents: [{ key: { ...key, number: id }, termCode: "202730", viewedAt: 1 }],
    degreePlans: [{
      ...plan, ...extras, name: "Sample Person - year one",
      completed: [{ ...plan.completed[0]!, title: address, ...extras }],
      terms: plan.terms.map((term) => ({ ...term, ...extras })),
      courseEquivalences: [{ id: "pair", course: key, countsAs: { subject: "CS", number: "3100" }, note: id, ...extras }],
      substitutions: [{ id: "sub", ruleID: "r", ruleTitle: "Core", note: "Sample Person", createdAt: 1, change: { type: "waive" as const, ...extras } }],
    }],
    plans: [{
      ...schedule, name: address, selectedCRNs: ["12345", id], favoriteCombinations: [[address, "12345"]],
      preferences: {
        ...emptyPreferences(), ...extras,
        blockedTimes: [{ id: "block", days: 2, start: 540, end: 600, strength: "required" as const, isEnabled: true, label: address, ...extras }],
      },
    }],
    watchlist: [{
      termCode: "202730", crn: "12345", courseKey: { ...key, ...extras }, courseTitle: "Algorithms", sectionLabel: "Lecture",
      lastSeatsRemaining: 1, lastWaitlistRemaining: 0, seatCapacity: 20, notifyOnWaitlist: true, addedAt: 1, ...extras,
    }],
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("user storage and backups", () => {
  it("projects legacy objects and arrays onto planner fields and preserves academic data", () => {
    const data = mergeUserData(legacy());
    expect(JSON.stringify(data)).not.toMatch(marker);
    expect(data.searchHistory).toEqual(["CS 3000", "orgo", "12345"]);
    expect(data.saved).toEqual([{ key, termCode: "202730", savedAt: 1 }]);
    expect(data.recents).toEqual([]);
    expect(data.degreePlans[0]?.terms[0]?.courses).toHaveLength(4);
    expect(data.degreePlans[0]?.substitutions[0]?.change).toEqual({ type: "waive" });
    expect(data.degreePlans[0]?.courseEquivalences[0]?.course).toEqual(key);
    expect(data.plans[0]?.favoriteCombinations).toEqual([["12345"]]);
    expect(data.plans[0]?.preferences?.blockedTimes[0]).toMatchObject({ label: "", start: 540 });
    expect(data.watchlist[0]?.courseKey).toEqual(key);
    expect(mergeUserData(JSON.parse(serializeUserData(data)))).toEqual(data);
  });

  it("reports filtered fields before any storage write, then filters saves and exports independently", () => {
    const original = legacy();
    const store = new Map([["term-organize.user.v1", JSON.stringify(original)], ["unrelated", "untouched"]]);
    vi.stubGlobal("localStorage", { getItem: store.get.bind(store), setItem: store.set.bind(store) });
    const removed = new Set<string>();
    const clean = loadUserData(removed);
    expect(JSON.stringify(clean)).not.toMatch(marker);
    expect(removed).toEqual(new Set(["plan name", "label", "course title", "note"]));
    expect(store.get("term-organize.user.v1")).toBe(JSON.stringify(original));
    const omissions = new Set<string>();
    expect(saveUserData(clean, omissions)).toEqual(clean);
    expect(omissions.size).toBe(0);
    expect(store.get("term-organize.user.v1")).toBe(JSON.stringify(clean));
    expect(saveUserData(original, omissions)).toEqual(clean);
    expect(omissions).toEqual(removed);
    expect(store.get("term-organize.user.v1")).not.toMatch(marker);
    expect(serializeUserData(original, 2)).not.toMatch(marker);
    expect(original.degreePlans[0]?.studentID).toBe(id);
    expect(store.get("unrelated")).toBe("untouched");
  });

  it("uses a watch-only identity before projecting local fields or exporting a backup", () => {
    const watch = { ...legacy().watchlist[0], courseKey: key, sectionLabel: "Meet Sample Person" };
    const raw = { ...emptyUserData(), watchlist: [watch], plans: [makePlan("202730", "Sample Person's schedule")] };
    const backup = decodeBackup(raw);
    expect(backup?.removed).toEqual(new Set(["section label", "plan name"]));
    expect(backup?.data.watchlist[0]).toMatchObject({ courseKey: key, sectionLabel: "", courseTitle: "Algorithms" });
    expect(serializeUserData(raw)).not.toMatch(marker);
  });

  it("preserves both fall terms on the first write and JSON round trip for a short legacy name", () => {
    const first = emptyPlan("Fall");
    const second = emptyPlan("Alternate");
    first.terms = [term("fall-1", "fall", 2026, [course("CS 3000", 4, "Algorithms"), course("CS 3000", 0)])];
    second.terms = [term("fall-2", "fall", 2027, [course("MATH 2331", 4, "Linear Algebra")])];
    second.substitutions = [substitution("core", "Core", { type: "waive" }, "Discuss with Al, then ask AL.")];
    const original = { ...emptyUserData(), degreePlans: [{ ...first, studentName: "Al" }, second] };
    const write = vi.fn();
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(original), setItem: write });
    const removed = new Set<string>();
    const loaded = loadUserData(removed);
    expect(write).not.toHaveBeenCalled();
    saveUserData(loaded);

    const firstWrite = JSON.parse(write.mock.calls[0][1]);
    const exported = JSON.parse(serializeUserData(loaded, 2));
    const expected = [first, { ...second, substitutions: [{ ...second.substitutions[0], note: "" }] }];
    expect(firstWrite.degreePlans).toEqual(expected);
    expect(decodeBackup(exported)?.data.degreePlans).toEqual(expected);
    expect(decodeBackup(original)?.data.degreePlans).toEqual(expected);
    expect(removed).toEqual(new Set(["note"]));
  });

  it("validates fixed tokens independently of matching legacy headers", () => {
    const plan = emptyPlan();
    plan.terms = [term("t", "fall", 2026)];
    plan.substitutions = [substitution("core", "Core", {
      type: "replace", replacement: { courses: [key], courseNumbers: { type: "atLeast", minimum: 2000 } },
    })];
    const schedule = makePlan("202730");
    schedule.preferences = { ...emptyPreferences(), timeOfDay: { morning: "prefer" }, daysOffStrength: "required" };
    const original = { ...emptyUserData(), plans: [schedule], degreePlans: [plan] };
    for (const studentName of ["fall", "replace", "atLeast", "prefer", "required"]) {
      expect(mergeUserData({ ...original, studentName })).toEqual(original);
    }
    const invalid = { ...original, degreePlans: [{ ...plan, terms: [{ ...plan.terms[0], season: "other" }] }] };
    expect(mergeUserData(invalid).degreePlans[0].terms).toEqual([]);
    expect(decodeBackup(invalid)).toBeNull();
  });

  it("keeps only course pairs when reading and updating dismissed suggestions", () => {
    const raw = ["CS 2000|CS 3000", address, "NUID 000000000|CS 3000"].join("\n");
    expect([...decodeDismissed(raw)]).toEqual(["CS 2000|CS 3000"]);
    expect(dismissPair(key, { subject: "CS", number: "4000" }, raw)).toBe("CS 2000|CS 3000\nCS 3000|CS 4000");
  });

  it("keeps UUIDs and chosen credits, section pins and preferences intact", () => {
    const plan = makePlan("202730", "Spring");
    plan.id = "123e4567-e89b-12d3-a456-426614174000";
    plan.courses.push({ key, colorIndex: 2, credits: 5, creditLow: 1, creditHigh: 6, isRequired: true, pinnedCRN: "12345", excludedCRNs: ["54321"] });
    plan.preferences = { ...emptyPreferences(), timeOfDay: { afternoon: "prefer" }, lunch: { start: 660, end: 810, minutes: 30 } };
    expect(mergeUserData({ plans: [plan] }).plans).toEqual([plan]);
  });

  it("keeps planner text through legacy loading, edits, reload and backup import", () => {
    const original = legacy();
    const schedule = original.plans[0]!;
    schedule.name = "Fall @ Oakland";
    schedule.preferences.blockedTimes[0]!.label = "Work @ library";
    const degree = original.degreePlans[0]!;
    degree.name = "Rooms 101 102 103";
    degree.completed[0]!.title = "Credit capped at 4.0 hours";
    degree.substitutions[0]!.note = "Approved at 3.5 GPA";
    degree.courseEquivalences[0]!.note = "Take 2500 2510 3000";
    const store = new Map([["term-organize.user.v1", JSON.stringify(original)]]);
    vi.stubGlobal("localStorage", { getItem: store.get.bind(store), setItem: store.set.bind(store) });
    const loaded = loadUserData();
    expect(loaded.degreePlans[0]?.substitutions[0]?.note).toBe("Approved at 3.5 GPA");
    loaded.degreePlans[0]!.substitutions[0]!.note = "Keep GPA at 3.5";
    const omissions = new Set<string>();
    expect(saveUserData(loaded, omissions)).toEqual(loaded);
    expect(omissions.size).toBe(0);
    const reloaded = loadUserData();
    const restored = mergeUserData(JSON.parse(serializeUserData(reloaded, 2)));
    expect(restored.plans[0]).toMatchObject({
      name: "Fall @ Oakland", preferences: { blockedTimes: [{ label: "Work @ library" }] },
    });
    expect(restored.degreePlans[0]).toMatchObject({
      name: "Rooms 101 102 103", completed: [{ title: "Credit capped at 4.0 hours" }],
      substitutions: [{ note: "Keep GPA at 3.5" }], courseEquivalences: [{ note: "Take 2500 2510 3000" }],
    });
  });

  it("keeps ID reminders and office contacts in saved labels and notes", () => {
    const original = legacy();
    original.plans[0]!.preferences.blockedTimes[0]!.label = "Renew NUID card";
    original.degreePlans[0]!.substitutions[0]!.note = "Bring student ID to lab";
    original.degreePlans[0]!.courseEquivalences[0]!.note = "Call advising (617) 373-2000";
    const restored = mergeUserData(JSON.parse(serializeUserData(original)));
    expect(restored.plans[0]?.preferences?.blockedTimes[0]?.label).toBe("Renew NUID card");
    expect(restored.degreePlans[0]?.substitutions[0]?.note).toBe("Bring student ID to lab");
    expect(restored.degreePlans[0]?.courseEquivalences[0]?.note).toBe("Call advising (617) 373-2000");
  });

  it("selects public watch fields before retaining a closed-browser subscription", () => {
    const subscription = { endpoint: "https://push.example.invalid/1", keys: { p256dh: "p", auth: "a" } };
    const record = normalizeSubscription(subscription, legacy().watchlist, 15);
    expect(JSON.stringify(record?.watchlist)).not.toMatch(marker);
    expect(record?.watchlist[0]?.crn).toBe("12345");
  });
});

describe("text and search privacy", () => {
  it.each([address, "sample @ example.invalid", "Sample [at] example [dot] invalid", "sample%40example.invalid",
    "sample (at) example.invalid", "sample%2540example.invalid", "000_000_000",
    "sample+alias@sub.example.invalid", "Sample [at] example.invalid", "sample@example dot invalid",
    "Student Name: Sample Person", "Student: Sample Person", "Student ID: 001234567",
    "SampleNUID: 1234", "SampleNU ID: 1234",
    "Student ID: 1234", "Student Number #1234", "NUID 1234", "NUID1234", "ID 000 000 000", "ID: 000 00 0000",
    "000.000.000", "000-000-000", "000-00-0000", "000000000",
    "０００００００００", "000\u200b000000"])("drops identifying text %s", (value) => {
    expect(privateText(value)).toBe(true);
    expect(catalogQuery(value)).toBe("");
  });

  it.each([
    "Bring student ID to lab", "Student ID required for lab access", "Renew student ID", "Renew NUID card",
    "Student name", "Student:", "Student ID:", "Student email", "Email: ask registrar",
    "(000) 000-0000", "(617) 373-2000", "Call advising (617) 373-2000",
    "Meet at noon. Bring notes.", "Student Affairs", "CS 3000 (4.0 Hours)",
    "Work @ library", "Fall @ Oakland", "Keep GPA at 3.5", "Approved at 4.0 credits",
    "Approved at 3.5 GPA", "Credit capped at 4.0 hours", "Rooms 101 102 103", "Take 2500 2510 3000",
    "000 000 000", "Rooms 101 12 1234", "101-102.103", "101-102-1030", "2500-2510-3000",
    "@example.invalid", "Review at example.invalid", "GPA @ 3.50", "Lab @ hall.a",
  ])("preserves ordinary planner text %s", (value) => {
    expect(privateText(value)).toBe(false);
  });

  it("rejects a labeled ID even when its parts look like a catalog key", () => {
    expect(catalogKey({ subject: "NUID", number: "1234" })).toBeNull();
  });

  it("requires an exact course match for a possible username, even for a known subject", () => {
    for (const query of ["alex1234", "CS3000", "cs-3000", "CS 3000"]) {
      expect.soft(catalogQuery(query)).toBe("");
    }
    const history = ["alex1234", "CS 3000", "fundies", "alex1234@example.invalid"];
    const data = { ...emptyUserData(), searchHistory: history };
    expect.soft(mergeUserData(data).searchHistory).toEqual(["CS 3000", "fundies"]);
    expect.soft(serializeUserData(data)).not.toContain("alex1234");
    expect.soft(decodeBackup(data)?.data.searchHistory).toEqual(["CS 3000", "fundies"]);
  });

  it("keeps arbitrary searches local while retaining recognized catalog queries", () => {
    const index = {
      courseCountBySubject: new Map([["CS", 12]]),
      coursesByKey: new Map([["CS 3000", key]]),
      sectionByCRN: (crn: string) => crn === "12345" ? section(crn, "CS", "3000", [], 540, 600) : undefined,
    };
    expect(catalogQuery("cs3000", index, "history")).toBe("CS 3000");
    expect(catalogQuery("CS", index, "history")).toBe("");
    for (const value of ["CS 3000", "cs", "fundies", "CS3000", "CS-3000", "12345"]) {
      expect(catalogQuery(value, index)).toBe(value);
    }
    for (const value of ["Sample Person", "Title words", "Sample", "abc12345", "alex1234", "cs1234", "CS 1234", "CS 3000, 12345"]) {
      expect(catalogQuery(value, index)).toBe("");
      expect(catalogQuery(value, index, "history")).toBe("");
    }
  });
});
