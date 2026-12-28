import { afterEach, describe, expect, it, vi } from "vitest";
import { makePlan } from "./app-state";
import { decodeDismissed, dismissPair } from "./degree/suggestions";
import { samplePlan } from "./degree/swift-fixtures";
import { emptyPreferences } from "./preferences";
import { privateText } from "./privacy";
import { normalizeSubscription } from "./push-logic";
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

  it("rewrites the legacy storage key on load, and filters later writes and JSON exports independently", () => {
    const original = legacy();
    const store = new Map([["term-organize.user.v1", JSON.stringify(original)], ["unrelated", "untouched"]]);
    vi.stubGlobal("localStorage", { getItem: store.get.bind(store), setItem: store.set.bind(store) });
    const clean = loadUserData();
    expect(JSON.stringify(clean)).not.toMatch(marker);
    expect(store.get("term-organize.user.v1")).toBe(JSON.stringify(clean));
    saveUserData(original);
    expect(store.get("term-organize.user.v1")).not.toMatch(marker);
    expect(serializeUserData(original, 2)).not.toMatch(marker);
    expect(original.degreePlans[0]?.studentID).toBe(id);
    expect(store.get("unrelated")).toBe("untouched");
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
    "Student Name: Sample Person", "Student ID: 1234", "NUID 1234", "000 000 000", "000-00-0000",
    "０００００００００", "000\u200b000000", "(000) 000-0000"])("drops identifying text %s", (value) => {
    expect(privateText(value)).toBe(true);
    expect(catalogQuery(value)).toBe("");
  });

  it("preserves ordinary notes and course titles", () => {
    for (const value of ["Meet at noon. Bring notes.", "Student Affairs", "CS 3000 (4.0 Hours)"]) {
      expect(privateText(value)).toBe(false);
    }
  });

  it("keeps arbitrary searches local while retaining recognized catalog queries", () => {
    const subjects = new Map([["CS", 12]]);
    for (const value of ["CS 3000", "cs", "fundies", "CS3000", "CS-3000", "12345"]) {
      expect(catalogQuery(value, subjects)).toBe(value);
    }
    for (const value of ["Sample Person", "Title words", "Sample", "abc12345", "CS 3000, 12345"]) {
      expect(catalogQuery(value, subjects)).toBe("");
    }
  });
});
