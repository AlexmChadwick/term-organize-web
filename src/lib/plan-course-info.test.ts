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
  listStoredTermCodes: async () => ["202730"],
  loadBestCatalog: async () => ({
    term: { code: "202730" }, courses: [], sections: [], subjects: [], attributes: [], campuses: [],
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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
  const fetch = vi.fn((path: string, init: RequestInit) => POST(new Request("http://localhost" + path, init)));
  vi.stubGlobal("fetch", fetch);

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
