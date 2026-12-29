/**
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/banner/course-info/route";
import { CourseInfoRepository } from "./course-info";
import { parseDegreePlanText } from "./degree-format";
import { CourseAttributeRepository } from "./degree/attributes";
import { planCourseKeys } from "./degree/suggestions";
import { PRIVACY_NOTICE } from "./legal";
import { keyId } from "./models";
import { loadCourseFacts } from "./plan-course-info";

vi.mock("./catalog-store", () => ({
  listStoredTermCodes: async () => ["202710", "202730"],
  loadBestCatalog: async (code: string) => ({
    term: { code }, sections: [], subjects: [], attributes: [], campuses: [],
    courses: [{
      subject: "TA", number: code === "202710" ? "1000" : "1080",
      title: code === "202710" ? "Human Computer Interaction" : "Principles of Human Computer Interaction",
      description: "", attributes: [], minCredits: 4, maxCredits: 4, detailsLoaded: true,
    }],
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function useCatalogRoute() {
  const fetch = vi.fn((path: string, init: RequestInit) => POST(new Request("http://localhost" + path, init)));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function importedPlan() {
  const { plan } = parseDegreePlanText(`Student: NAME_MARKER
Student ID: ID_MARKER
Plan Name: PLAN_MARKER
Program: PROGRAM_MARKER
Completed Courses:
IS 4300 (4 Hours) Human Computer Interaction
Elective (4 Hours) UNKEYED_MARKER
Fall 2027 (4 Hours)
CS 2484 (4 Hours) Principles of Human Computer Interaction`, "FILE_MARKER.txt");
  const course = { ...plan.completed[0]!.key!, extra: "KEY_MARKER" };
  plan.completed[0]!.key = course;
  plan.courseEquivalences.push({ id: "PAIR_MARKER", course, countsAs: { subject: "IS", number: "4200" }, note: "NOTE_MARKER" });
  plan.courseEquivalences.push({
    id: "UNRELATED_MARKER", course: { subject: "CS", number: "2500" }, countsAs: { subject: "CS", number: "2510" }, note: "OTHER_NOTE_MARKER",
  });
  plan.substitutions.push({ id: "SUB_MARKER", ruleID: "rule", ruleTitle: "title", change: { type: "waive" }, note: "PRIVATE", createdAt: 1 });
  return plan;
}

it("discloses that attribute checks send all declared course-code pairs", () => {
  expect(PRIVACY_NOTICE).toContain("When checking course attributes, the browser also sends all course-code pairs you marked as equivalent on this plan.");
});

it("posts only codes and options including unrelated pairs for attributes, and matches imported titles locally", async () => {
  const plan = importedPlan();
  expect(plan).toMatchObject({ studentName: "NAME_MARKER", studentID: "ID_MARKER", importedFrom: "FILE_MARKER.txt" });
  const keys = planCourseKeys(plan);
  vi.spyOn(CourseInfoRepository.prototype, "lookup").mockResolvedValue(
    new Map(keys.map((key) => [keyId(key), { kind: "notFound" as const }])),
  );
  const attributes = vi.spyOn(CourseAttributeRepository.prototype, "lookup").mockResolvedValue(new Map());
  const fetch = useCatalogRoute();

  const facts = await loadCourseFacts({
    keys, attributes: true, suggest: true, plan,
    catalogTitles: { "CS 3000": "Algorithms" },
    alsoComparing: [{ subject: "CS", number: "3000" }, { subject: "CS", number: "3500" }],
  });

  expect(fetch).toHaveBeenCalledTimes(1);
  const [path, init] = fetch.mock.calls[0]!;
  expect(path).toBe("/api/banner/course-info");
  expect(init.method).toBe("POST");
  expect(JSON.parse(String(init.body))).toEqual({
    keys: ["IS 4300", "CS 2484"], attributes: true, suggest: true,
    attributeEquivalences: [["IS 4300", "IS 4200"], ["CS 2500", "CS 2510"]], alsoComparing: ["CS 3500"],
  });
  expect(attributes.mock.calls[0]![0].map(keyId).sort()).toEqual(["CS 2484", "IS 4200", "IS 4300"]);
  expect(facts.suggestions(keys[0]!).map((item) => keyId(item.candidate))).toEqual(["CS 2484"]);
});

it("matches a retired course to the only public title in a second batch of an 81-course plan", async () => {
  const rows = Array.from({ length: 81 }, (_, i) => `TA ${1000 + i} (4 Hours)`);
  const { plan } = parseDegreePlanText(["Completed Courses:", ...rows].join("\n"));
  const keys = planCourseKeys(plan);
  expect(keys).toHaveLength(81);
  expect(plan.completed[80]!.title).toBe("");
  vi.spyOn(CourseInfoRepository.prototype, "lookup").mockImplementation(async (pending) =>
    new Map(pending.map((key) => [keyId(key), { kind: "notFound" as const }])),
  );
  vi.spyOn(CourseAttributeRepository.prototype, "lookup").mockImplementation(async (wanted) =>
    new Map(wanted.map((key) => [keyId(key), { type: "notFound" as const }])),
  );
  const fetch = useCatalogRoute();

  const request = { keys, attributes: true, suggest: true, plan };
  const facts = await loadCourseFacts(request);
  expect(facts.suggestions(keys[0]!)).toMatchObject([{
    candidate: keys[80], similarTitle: "Principles of Human Computer Interaction", together: 0,
  }]);
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)).keys)).toEqual([
    keys.slice(0, 80).map(keyId), ["TA 1080"],
  ]);
  for (const key of [keys[0]!, keys[80]!]) {
    expect(facts.state(key)).toBe("found");
    expect(facts.attribute(key)?.type).toBe("notFound");
  }
  await loadCourseFacts(request);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("loads the 201st comparison title without repeating course or attribute lookups", async () => {
  const retired = { subject: "TA", number: "1000" };
  const current = { subject: "TA", number: "1080" };
  const others = Array.from({ length: 200 }, (_, i) => ({ subject: "TA", number: String(2000 + i) }));
  const attributes = vi.spyOn(CourseAttributeRepository.prototype, "lookup").mockResolvedValue(new Map());
  const fetch = useCatalogRoute();
  const facts = await loadCourseFacts({
    keys: [retired], attributes: true, suggest: true, alsoComparing: [...others, current],
  });

  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)))).toEqual([
    { keys: ["TA 1000"], attributes: true, suggest: true, attributeEquivalences: [], alsoComparing: others.map(keyId) },
    { keys: [], attributes: false, suggest: true, alsoComparing: ["TA 1080"] },
  ]);
  expect(attributes).toHaveBeenCalledTimes(1);
  expect(facts.suggestions(retired)).toMatchObject([{ candidate: current, together: 0 }]);
});

it("keeps successful course facts and retries incomplete evidence before caching suggestions", async () => {
  const keys = Array.from({ length: 81 }, (_, i) => ({ subject: "ZZ", number: String(1000 + i) }));
  const request = { keys, attributes: false, suggest: true, alsoComparing: keys };
  const batch = (courses: typeof keys) => Response.json({
    courses: courses.map((key) => ({ id: keyId(key), kind: "notFound" })),
    evidence: { [keyId(courses[0]!)]: { suggestions: [], dependents: 0 } },
    titles: { [keyId(courses[0]!)]: "Human Computer Interaction" },
  });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(batch(keys.slice(0, 80)))
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(batch(keys.slice(0, 80)))
    .mockResolvedValueOnce(batch(keys.slice(80)));
  vi.stubGlobal("fetch", fetch);
  const partial = await loadCourseFacts(request);
  expect(partial.state(keys[0]!)).toBe("notFound");
  expect(partial.state(keys[80]!)).toBe("failed");
  expect(partial.suggestions(keys[0]!)).toEqual([]);

  const complete = await loadCourseFacts(request);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(complete.suggestions(keys[0]!)).toMatchObject([{ candidate: keys[80] }]);
  expect(complete.suggestions(keys[80]!)).toMatchObject([{ candidate: keys[0] }]);
});

it("omits declarations and comparisons for a prerequisite-only lookup", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({}));
  vi.stubGlobal("fetch", fetch);
  const key = { subject: "CS", number: "3100", extra: "KEY_MARKER" };
  await loadCourseFacts({ keys: [key, key], attributes: false, suggest: false, plan: importedPlan() });
  expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toEqual({
    keys: ["CS 3100"], attributes: false, suggest: false, alsoComparing: [],
  });
});

it("uses public titles and filters known pairs locally for an audit suggestion", async () => {
  const retired = { subject: "IS", number: "4200" };
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
    evidence: { "IS 4200": { suggestions: [], dependents: 2 } },
    titles: { "IS 4200": "Human Computer Interaction" },
  }));
  vi.stubGlobal("fetch", fetch);
  const facts = await loadCourseFacts({ keys: [retired], attributes: false, suggest: true, plan: importedPlan() });
  expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toEqual({
    keys: ["IS 4200"], attributes: false, suggest: true, alsoComparing: ["IS 4300", "CS 2484"],
  });
  expect(facts.suggestions(retired).map((item) => keyId(item.candidate))).toEqual(["CS 2484"]);
});
