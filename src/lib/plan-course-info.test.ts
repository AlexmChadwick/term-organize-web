/**
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/banner/course-info/route";
import { CourseInfoRepository } from "./course-info";
import { parseDegreePlanText } from "./degree-format";
import { CourseAttributeRepository } from "./degree/attributes";
import { declareEquivalence, planCourseKeys } from "./degree/suggestions";
import { course, emptyPlan } from "./degree/swift-fixtures";
import { keyId } from "./models";
import { keepFactsFresh, loadCourseFacts, promptsForPlan } from "./plan-course-info";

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

it("sends only catalog keys and flags, then compares plan titles and declarations locally", async () => {
  const plan = emptyPlan("Private plan");
  plan.studentName = "TEST ONLY";
  plan.studentID = "ID-FIXTURE";
  const retired = course("IS 4300", 4, "Human Computer Interaction");
  const current = course("CS 2484", 4, "Principles of Human-Computer Interaction");
  plan.completed = [retired, current];
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({
    courses: [
      { id: "IS 4300", kind: "notFound", evidence: { suggestions: [], dependents: 0 } },
      { id: "CS 2484", kind: "notFound", evidence: null },
    ],
  }));
  vi.stubGlobal("fetch", fetcher);
  const keys = planCourseKeys(plan).map((key) => ({ ...key, note: "LOCAL-NOTE" }));
  const facts = await loadCourseFacts({ keys, attributes: false, suggest: true });
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({
    keys: [retired.key, current.key], attributes: false, suggest: true,
  });
  const prompts = () => promptsForPlan({ plan, facts, listed: [] }).forPlanCourses;
  expect(prompts()).toMatchObject([{ course: retired.key, countsAs: current.key }]);
  declareEquivalence(plan, retired.key!, current.key!, "LOCAL-NOTE");
  expect(prompts()).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(1);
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

  declareEquivalence(plan, { subject: "CS", number: "2500" }, { subject: "CS", number: "2510" }, "LOCAL-NOTE");
  const request = { keys, attributes: true, suggest: true };
  const facts = await loadCourseFacts(request);
  expect(promptsForPlan({ plan, facts, listed: [] }).forPlanCourses).toMatchObject([{
    course: keys[0], countsAs: keys[80], evidence: "Similar title: Principles of Human Computer Interaction",
  }]);
  expect(fetch.mock.calls.map(([path, init]) => [path, JSON.parse(String(init.body))])).toEqual([
    ["/api/banner/course-info", { keys: keys.slice(0, 80), attributes: true, suggest: true }],
    ["/api/banner/course-info", { keys: keys.slice(80), attributes: true, suggest: true }],
  ]);
  for (const key of [keys[0]!, keys[80]!]) {
    expect(facts.state(key)).toBe("found");
    expect(facts.attribute(key)?.type).toBe("notFound");
  }
  await loadCourseFacts(request);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("compares the 201st catalog title locally without requesting comparison codes", async () => {
  const plan = emptyPlan();
  const retired = course("TC 1000", 4, "Human Computer Interaction");
  plan.completed = [retired];
  const catalogTitles = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`TC ${2000 + i}`, "Algorithms"]));
  catalogTitles["TC 3000"] = "Principles of Human Computer Interaction";
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
    courses: [{ id: "TC 1000", kind: "notFound", evidence: { suggestions: [], dependents: 0 } }],
  }));
  vi.stubGlobal("fetch", fetch);
  const facts = await loadCourseFacts({ keys: planCourseKeys(plan), attributes: false, suggest: true });
  const prompts = promptsForPlan({ plan, facts, listed: [], catalogTitles });
  expect(prompts.forPlanCourses).toMatchObject([{ course: retired.key, countsAs: { subject: "TC", number: "3000" } }]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toEqual({
    keys: [retired.key], attributes: false, suggest: true,
  });
});

it("keeps successful course facts and retries incomplete evidence before ranking suggestions", async () => {
  const plan = emptyPlan();
  plan.completed = Array.from({ length: 81 }, (_, i) =>
    course(`ZZ ${1000 + i}`, 4, i === 0 || i === 80 ? "Human Computer Interaction" : ""),
  );
  const keys = planCourseKeys(plan);
  const request = { keys, attributes: false, suggest: true };
  const batch = (courses: typeof keys) => Response.json({
    courses: courses.map((key, i) => ({
      id: keyId(key), kind: "notFound", evidence: i === 0 ? { suggestions: [], dependents: 0 } : null,
    })),
    equivalences: [[courses[0], { subject: "XX", number: courses[0]!.number }]],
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
  expect(partial.equivalences.areEquivalent(keys[0]!, { subject: "XX", number: "1000" })).toBe(true);
  expect(promptsForPlan({ plan, facts: partial, listed: [] }).forPlanCourses).toEqual([]);

  const complete = await loadCourseFacts(request);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(promptsForPlan({ plan, facts: complete, listed: [] }).forPlanCourses).toMatchObject([
    { course: keys[0], countsAs: keys[80] },
    { course: keys[80], countsAs: keys[0] },
  ]);
  for (const key of [keys[0]!, keys[80]!]) {
    expect(complete.equivalences.areEquivalent(key, { subject: "XX", number: key.number })).toBe(true);
  }
});

it.each(["batch", "course"])("waits for a new title after a %s failure with two cached courses", async (failure) => {
  const subject = failure === "batch" ? "WB" : "WC";
  const plan = emptyPlan();
  plan.completed = [course(`${subject} 1000`), course(`${subject} 2000`)];
  const expanded = { ...plan, completed: [...plan.completed, course(`${subject} 3000`)] };
  const [retired, similar, exact] = planCourseKeys(expanded);
  const request = { keys: [retired, similar], attributes: true, suggest: true };
  const title = "Human Computer Interaction";
  const equivalent = { subject: "XX", number: "2000" };
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({
      courses: [
        { id: keyId(retired), kind: "found", info: { title, isRetired: true }, evidence: { suggestions: [], dependents: 0 } },
        { id: keyId(similar), kind: "found", info: { title: "Human Computer Interaction Design" }, evidence: null },
      ],
      attributes: request.keys.map((key) => ({ id: keyId(key), type: "found", codes: ["EI"] })),
      equivalences: [[similar, equivalent]],
    }))
    .mockResolvedValueOnce(failure === "batch"
      ? new Response(null, { status: 502 })
      : Response.json({
        courses: [{ id: keyId(exact), kind: "failed" }],
        attributes: [{ id: keyId(exact), type: "notFound" }],
      }))
    .mockResolvedValueOnce(Response.json({
      courses: [{ id: keyId(exact), kind: "found", info: { title }, evidence: null }],
      attributes: [{ id: keyId(exact), type: "notFound" }],
    }));
  vi.stubGlobal("fetch", fetch);

  const initial = await loadCourseFacts(request);
  expect(promptsForPlan({ plan, facts: initial, listed: [] }).forPlanCourses).toMatchObject([
    { course: retired, countsAs: similar },
  ]);
  const all = { ...request, keys: planCourseKeys(expanded) };
  const partial = await loadCourseFacts(all);
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({ ...request, keys: [exact] });
  expect(partial.state(exact)).toBe("failed");
  expect(promptsForPlan({ plan: expanded, facts: partial, listed: [] }).forPlanCourses).toEqual([]);
  expect(partial.attribute(similar)?.codes).toEqual(["EI"]);
  expect(partial.equivalences.areEquivalent(similar, equivalent)).toBe(true);
  expect(promptsForPlan({ plan, facts: partial, listed: [] }).forPlanCourse(retired)?.countsAs).toEqual(similar);

  const recovered = await loadCourseFacts(all);
  expect(JSON.parse(String(fetch.mock.calls[2][1]?.body))).toEqual({ ...request, keys: [exact] });
  expect(promptsForPlan({ plan: expanded, facts: recovered, listed: [] }).forPlanCourses).toMatchObject([
    { course: retired, countsAs: exact },
  ]);
});

it("withholds expired evidence and retries both batches after a failed refresh", async () => {
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  const plan = emptyPlan();
  plan.completed = Array.from({ length: 81 }, (_, i) => course(`RF ${1000 + i}`));
  const keys = planCourseKeys(plan);
  const request = { keys, attributes: true, suggest: true };
  const first = keys.slice(0, 80);
  const last = keys[80]!;
  const firstBatch = () => Response.json({
    courses: first.map((key) => ({ id: keyId(key), kind: "notFound", evidence: null })),
    attributes: first.map((key) => ({ id: keyId(key), type: "notFound" })),
  });
  const lastBatch = (candidate: typeof last) => Response.json({
    courses: [{
      id: keyId(last), kind: "found", info: { title: "Software Development" },
      evidence: { suggestions: [{ course: last, candidate, together: 2, total: 2 }], dependents: 2 },
    }],
    attributes: [{ id: keyId(last), type: "found", codes: ["EI"] }],
    equivalences: [[last, keys[4]]],
  });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(firstBatch())
    .mockResolvedValueOnce(lastBatch(keys[0]!))
    .mockResolvedValueOnce(firstBatch())
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(firstBatch())
    .mockResolvedValueOnce(lastBatch(keys[1]!));
  vi.stubGlobal("fetch", fetch);

  const initial = await loadCourseFacts(request);
  expect(promptsForPlan({ plan, facts: initial, listed: [] }).forPlanCourses).toMatchObject([
    { course: last, countsAs: keys[0] },
  ]);
  clock.mockReturnValue(start + 5 * 60_000 + 1);
  const partial = await loadCourseFacts(request);
  expect(partial.info(last)?.title).toBe("Software Development");
  expect(partial.attribute(last)?.codes).toEqual(["EI"]);
  expect(partial.equivalences.areEquivalent(last, keys[4]!)).toBe(true);
  expect(partial.evidence(last)).toBeNull();
  expect(promptsForPlan({ plan, facts: partial, listed: [] }).forPlanCourses).toEqual([]);

  const refreshed = await loadCourseFacts(request);
  expect(fetch.mock.calls.slice(4).map(([, init]) => JSON.parse(String(init?.body)).keys)).toEqual([first, [last]]);
  expect(promptsForPlan({ plan, facts: refreshed, listed: [] }).forPlanCourses).toMatchObject([
    { course: last, countsAs: keys[1] },
  ]);
});

it.each(["batch", "course"])("keeps the last ranking after a %s failure until a prerequisite lookup changes the course", async (failure) => {
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  const plan = emptyPlan();
  const subject = failure === "batch" ? "RB" : "RC";
  plan.completed = [course(`${subject} 2000`), course(`${subject} 2001`, 4, "Software Development")];
  const [candidate, retired] = planCourseKeys(plan);
  const request = { keys: [candidate], attributes: false, suggest: false };
  const failed = failure === "batch"
    ? new Response(null, { status: 502 })
    : Response.json({ courses: [{ id: keyId(candidate), kind: "failed" }] });
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ courses: [
      { id: keyId(candidate), kind: "found", info: { title: "Software Development" }, evidence: null },
    ] }))
    .mockResolvedValueOnce(Response.json({ courses: [
      { id: keyId(retired), kind: "notFound", evidence: { suggestions: [], dependents: 0 } },
    ] }))
    .mockResolvedValueOnce(failed)
    .mockResolvedValueOnce(Response.json({ courses: [{ id: keyId(candidate), kind: "notFound" }] }));
  vi.stubGlobal("fetch", fetch);
  await loadCourseFacts({ ...request, suggest: true });
  clock.mockReturnValue(start + 60_000);
  const initial = await loadCourseFacts({ ...request, keys: [retired], suggest: true });
  expect(promptsForPlan({ plan, facts: initial, listed: [] }).forPlanCourses).toMatchObject([
    { course: retired, countsAs: candidate },
  ]);
  clock.mockReturnValue(start + 5 * 60_000 + 1);
  const partial = await loadCourseFacts(request);
  expect(partial.state(candidate)).toBe("found");
  expect(promptsForPlan({ plan, facts: partial, listed: [] }).forPlanCourses).toMatchObject([
    { course: retired, countsAs: candidate },
  ]);
  const changed = await loadCourseFacts(request);
  expect(changed.state(candidate)).toBe("notFound");
  expect(promptsForPlan({ plan, facts: changed, listed: [] }).forPlanCourses).toEqual([]);
});

it("requests fresh evidence after a prerequisite-only refresh finds a current course", async () => {
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  const plan = emptyPlan();
  plan.completed = [course("SR 1000")];
  const keys = planCourseKeys(plan);
  const degree = { keys, attributes: true, suggest: true };
  const prerequisites = { keys, attributes: false, suggest: false };
  const title = "Software Development";
  const catalogTitles = { "SR 2000": title };
  const current = { id: "SR 1000", kind: "found", info: { title, isRetired: false } };
  const attributes = [{ id: "SR 1000", type: "found", codes: ["EI"] }];
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({
      courses: [{
        id: "SR 1000", kind: "found", info: { title, isRetired: true },
        evidence: { suggestions: [], dependents: 0 },
      }],
      attributes,
    }))
    .mockResolvedValueOnce(Response.json({ courses: [current] }))
    .mockResolvedValueOnce(Response.json({ courses: [{ ...current, evidence: null }], attributes }));
  vi.stubGlobal("fetch", fetch);

  const initial = await loadCourseFacts(degree);
  expect(promptsForPlan({ plan, facts: initial, listed: [], catalogTitles }).forPlanCourses).toMatchObject([
    { course: keys[0], countsAs: { subject: "SR", number: "2000" } },
  ]);
  clock.mockReturnValue(start + 5 * 60_000 + 1);
  const refreshed = await loadCourseFacts(prerequisites);
  expect(refreshed.isRetired(keys[0])).toBe(false);
  expect(refreshed.attribute(keys[0])?.codes).toEqual(["EI"]);
  expect(promptsForPlan({ plan, facts: refreshed, listed: [], catalogTitles }).forPlanCourses).toEqual([]);
  const returned = await loadCourseFacts(degree);
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([degree, prerequisites, degree]);
  expect(promptsForPlan({ plan, facts: returned, listed: [], catalogTitles }).forPlanCourses).toEqual([]);
  await loadCourseFacts(degree);
  expect(fetch).toHaveBeenCalledTimes(3);
});

function overlapFixture(subject: string) {
  const plan = emptyPlan();
  plan.completed = [course(`${subject} 1000`)];
  const keys = planCourseKeys(plan);
  const id = keyId(keys[0]!);
  const title = "Software Development";
  const catalogTitles = { [`${subject} 2000`]: title };
  const degree = { keys, attributes: false, suggest: true };
  const prerequisites = { keys, attributes: false, suggest: false };
  const retired = { id, kind: "found", info: { title, isRetired: true } };
  const ranked = { ...retired, evidence: { suggestions: [], dependents: 0 } };
  const prompts = (facts: Awaited<ReturnType<typeof loadCourseFacts>>) =>
    promptsForPlan({ plan, facts, listed: [], catalogTitles }).forPlanCourses;
  return { keys, degree, prerequisites, retired, ranked, prompts, countsAs: { subject, number: "2000" } };
}

it.each([
  ["OE", "a prerequisite answer first, then the refresh", [["prereq", "ok"], ["suggest", "ok"]]],
  ["OF", "a refresh first, then a prerequisite answer", [["suggest", "ok"], ["prereq", "ok"]]],
  ["OG", "a refresh first, then a failed prerequisite lookup", [["suggest", "ok"], ["prereq", "fail"]]],
  ["OH", "a failed prerequisite lookup first, then the refresh", [["prereq", "fail"], ["suggest", "ok"]]],
] as const)("keeps the last ranking through overlapping lookups with %s", async (subject, _name, order) => {
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  const { keys, degree, prerequisites, retired, ranked, prompts, countsAs } = overlapFixture(subject);
  const waiting: Partial<Record<"prereq" | "suggest", (response: Response) => void>> = {};
  let calls = 0;
  vi.stubGlobal("fetch", vi.fn<typeof globalThis.fetch>((_, init) => new Promise((resolve) => {
    if (calls++ === 0) return resolve(Response.json({ courses: [ranked] }));
    waiting[JSON.parse(String(init?.body)).suggest ? "suggest" : "prereq"] = resolve;
  })));
  expect(prompts(await loadCourseFacts(degree))).toMatchObject([{ course: keys[0], countsAs }]);

  clock.mockReturnValue(start + 5 * 60_000 + 1);
  const lookups = { suggest: loadCourseFacts(degree), prereq: loadCourseFacts(prerequisites) };
  for (const [which, outcome] of order) {
    const answer = which === "suggest" ? ranked : retired;
    waiting[which]!(outcome === "ok" ? Response.json({ courses: [answer] }) : new Response(null, { status: 502 }));
    const facts = await lookups[which];
    expect(facts.state(keys[0]!)).toBe("found");
    expect(prompts(facts)).toMatchObject([{ course: keys[0], countsAs }]);
  }
  clock.mockReturnValue(start + 6 * 60_000);
  expect(prompts(await loadCourseFacts({ keys: [], attributes: false, suggest: false }))).toMatchObject([
    { course: keys[0], countsAs },
  ]);
});

it("does not renew old evidence when a prerequisite-only lookup keeps it", async () => {
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  const { degree, prerequisites, retired, ranked } = overlapFixture("OC");
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ courses: [ranked] }))
    .mockResolvedValueOnce(Response.json({ courses: [retired] }))
    .mockResolvedValueOnce(Response.json({ courses: [ranked] }));
  vi.stubGlobal("fetch", fetch);
  await loadCourseFacts(degree);
  clock.mockReturnValue(start + 5 * 60_000 + 1);
  await loadCourseFacts(prerequisites);
  await loadCourseFacts(degree);
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).suggest)).toEqual([true, false, true]);
});

it("reloads evidence at once when a prerequisite-only lookup finds changed course facts", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    const { degree, prerequisites, retired, ranked } = overlapFixture("OD");
    const current = { ...retired, info: { ...retired.info, isRetired: false } };
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ courses: [ranked] }))
      .mockResolvedValueOnce(Response.json({ courses: [current] }))
      .mockResolvedValueOnce(Response.json({ courses: [{ ...current, evidence: null }] }));
    vi.stubGlobal("fetch", fetch);
    const loaded = vi.fn();
    const stop = keepFactsFresh(degree, loaded);
    await vi.advanceTimersByTimeAsync(300);
    expect(fetch).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(start + 5 * 60_000 + 1);
    await loadCourseFacts(prerequisites);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).suggest)).toEqual([true, false, true]);
    stop();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fetch).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it("reloads at once when evidence is dropped while the hook's own refresh is running", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    const keys = [{ subject: "OI", number: "1000" }, { subject: "OI", number: "1001" }];
    const degree = { keys, attributes: false, suggest: true };
    const retired = (id: string, isRetired: boolean) => ({ id, kind: "found", info: { title: id, isRetired } });
    const ranked = keys.map((key) => ({
      ...retired(keyId(key), true), evidence: { suggestions: [], dependents: 0 },
    }));
    const waiting: Array<(response: Response) => void> = [];
    const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise((resolve) => { waiting.push(resolve); }));
    vi.stubGlobal("fetch", fetch);
    const bodies = () => fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    const stop = keepFactsFresh(degree, vi.fn());

    await vi.advanceTimersByTimeAsync(300);
    waiting[0]!(Response.json({ courses: ranked }));
    await vi.advanceTimersByTimeAsync(0);

    // The refresh for both courses is waiting when a prerequisite-only lookup changes the second one.
    clock.mockReturnValue(start + 5 * 60_000 + 1);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(bodies()).toEqual([degree, degree]);
    const lookup = loadCourseFacts({ keys: [keys[1]!], attributes: false, suggest: false });
    await vi.advanceTimersByTimeAsync(0);
    waiting[2]!(Response.json({ courses: [retired(keyId(keys[1]!), false)] }));
    await lookup;

    // The refresh does not bring the evidence back. The hook must not wait for the one minute retry.
    waiting[1]!(new Response(null, { status: 502 }));
    await vi.advanceTimersByTimeAsync(1);
    const prerequisites = { keys: [keys[1]], attributes: false, suggest: false };
    expect(bodies()).toEqual([degree, degree, prerequisites, degree]);
    stop();
  } finally {
    vi.useRealTimers();
  }
});

it("deduplicates prerequisite-only keys and strips extra properties", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({}));
  vi.stubGlobal("fetch", fetch);
  const key = { subject: "CS", number: "3100", extra: "KEY_MARKER" };
  await loadCourseFacts({ keys: [key, key], attributes: false, suggest: false });
  expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toEqual({
    keys: [{ subject: "CS", number: "3100" }], attributes: false, suggest: false,
  });
});

it("uses public titles and filters known pairs locally for an audit suggestion", async () => {
  const { plan } = parseDegreePlanText(`Student: NAME_MARKER
Student ID: ID_MARKER
Plan Name: PLAN_MARKER
Program: PROGRAM_MARKER
Completed Courses:
IS 4301 (4 Hours) Human Computer Interaction
Fall 2027 (4 Hours)
CS 2485 (4 Hours) Principles of Human Computer Interaction`, "FILE_MARKER.txt", true);
  const retired = { subject: "IS", number: "4200" };
  declareEquivalence(plan, plan.completed[0]!.key!, retired, "LOCAL-NOTE");
  const keys = planCourseKeys(plan);
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({
      courses: [{
        id: keyId(retired), kind: "found", info: { title: "Human Computer Interaction" },
        evidence: { suggestions: [], dependents: 2 },
      }],
    }))
    .mockResolvedValueOnce(Response.json({
      courses: keys.map((key) => ({ id: keyId(key), kind: "notFound", evidence: null })),
    }));
  vi.stubGlobal("fetch", fetch);
  const listed = await loadCourseFacts({ keys: [retired], attributes: false, suggest: true });
  expect(promptsForPlan({ plan, facts: listed, listed: [retired] }).forListed(retired)).toBeNull();
  const facts = await loadCourseFacts({ keys, attributes: true, suggest: true });
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    { keys: [retired], attributes: false, suggest: true },
    { keys, attributes: true, suggest: true },
  ]);
  expect(promptsForPlan({ plan, facts, listed: [retired] }).forListed(retired)).toMatchObject({
    course: { subject: "CS", number: "2485" }, countsAs: retired,
  });
});
