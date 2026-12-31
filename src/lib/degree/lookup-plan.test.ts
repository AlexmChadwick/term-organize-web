/**
 * Course facts for an imported degree plan.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { expect, it, vi } from "vitest";
import { runDegreeAudit } from "@/lib/degree/audit";
import { course, emptyPlan, key, requirements, term } from "@/lib/degree/swift-fixtures";
import { degreeAttributesForPlan, degreeLookupKeys, factsSignature, loadCourseFacts, promptsForPlan } from "@/lib/plan-course-info";

it("reuses catalog facts after moving, reordering, repeating or retitling the same courses", async () => {
  const plan = emptyPlan();
  const seminar = course("CS 4973", 4, "Seminar");
  const data = course("DS 3000", 4, "Data science");
  const fall = term("fall", "fall", 2026, [seminar, data]);
  const spring = term("spring", "spring", 2027);
  plan.terms = [fall, spring];
  const request = () => ({ keys: degreeLookupKeys(plan), attributes: true, suggest: true });
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({
    courses: ["CS 4973", "DS 3000"].map((id) => ({ id, kind: "notFound" })),
    attributes: ["CS 4973", "DS 3000"].map((id) => ({ id, type: "notFound" })),
  }));
  try {
    await loadCourseFacts(request());
    fall.courses.reverse();
    await loadCourseFacts(request());
    spring.courses.push(fall.courses.pop()!);
    await loadCourseFacts(request());
    plan.completed.push(course("CS 4973", 4, "Seminar"));
    await loadCourseFacts(request());
    expect(fetcher).toHaveBeenCalledTimes(1);

    seminar.title = "Directed study";
    await loadCourseFacts(request());
    expect(fetcher).toHaveBeenCalledTimes(1);
    plan.completed[0]!.title = "Directed study";
    await loadCourseFacts(request());
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    fetcher.mockRestore();
  }
});

it("refreshes suggestions when a swap changes the first nonblank title for a course", async () => {
  const plan = emptyPlan();
  const retired = key("CS 9999");
  const candidate = key("CS 4100");
  const fall = term("fall", "fall", 2026, [course("CS 9999", 4, "Artificial Intelligence")]);
  const spring = term("spring", "spring", 2027, [course("CS 9999", 4, "Marine Biology")]);
  plan.completed = [course("CS 9999", 0, "  ")];
  plan.terms = [fall, spring];
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    courses: [{ id: "CS 9999", kind: "notFound", evidence: { suggestions: [], dependents: 0 } }],
  }));
  try {
    const prompts = async () => {
      const facts = await loadCourseFacts({ keys: degreeLookupKeys(plan), attributes: false, suggest: true });
      const catalogTitles = { "CS 4100": "Artificial Intelligence" };
      return promptsForPlan({ plan, facts, listed: [candidate], catalogTitles }).forPlanCourses;
    };
    expect(await prompts()).toMatchObject([{ course: retired, countsAs: candidate }]);
    [fall.courses, spring.courses] = [spring.courses, fall.courses];
    expect(await prompts()).toEqual([]);
    plan.completed[0]!.title = "Artificial Intelligence";
    expect(await prompts()).toMatchObject([{ course: retired, countsAs: candidate }]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    fetcher.mockRestore();
  }
});

it("looks up distinct equivalent keys regardless of declaration order", () => {
  const plan = emptyPlan();
  const writing = { id: "a", course: key("TRNS 1111"), countsAs: key("ENGW 1111"), note: "" };
  const math = { id: "b", course: key("TRNS 1234"), countsAs: key("MATH 1341"), note: "" };
  plan.completed = [course("TRNS 1111"), course("TRNS 1234")];
  plan.courseEquivalences = [writing, math];
  const request = () => ({ keys: degreeLookupKeys(plan), attributes: true, suggest: true });
  const signature = factsSignature(request());
  plan.courseEquivalences = [math, writing, { ...math, id: "c" }];
  expect(factsSignature(request())).toBe(signature);
  writing.countsAs = key("ENGW 3302");
  expect(factsSignature(request())).not.toBe(signature);
});

it("requests attributes for an equivalent without sending plan headers, notes or unkeyed rows", async () => {
  const plan = emptyPlan("Local plan");
  plan.importedFrom = "local-file.pdf";
  plan.completed = [
    course("TRNS 1111", 4, "Transfer writing"),
    { id: "other", key: null, label: "TRANSFER CREDIT", title: "Unassigned", credits: 4 },
  ];
  plan.terms = [term("fall", "fall", 2026, [course("CS 3000", 4, "Algorithms")])];
  const pair = { course: key("TRNS 1111"), countsAs: key("ENGW 1111") };
  plan.courseEquivalences = [{ ...pair, id: "eq", note: "Local note" }];
  const request = () => ({ keys: degreeLookupKeys(plan), attributes: true, suggest: true });
  const signature = factsSignature(request());
  plan.courseEquivalences[0]!.note = "Revised note";
  expect(factsSignature(request())).toBe(signature);

  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    attributes: [
      { id: "TRNS 1111", type: "notFound" },
      { id: "ENGW 1111", type: "found", codes: ["NCW1"] },
      { id: "CS 3000", type: "found", codes: ["NCAD"] },
    ],
    equivalences: [],
  }));
  try {
    const facts = await loadCourseFacts(request());
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("/api/banner/course-info");
    expect(JSON.parse(String(init?.body))).toEqual({
      keys: [key("ENGW 1111"), key("TRNS 1111"), key("CS 3000")],
      attributes: true,
      suggest: true,
    });
    const req = requirements();
    req.sections[0]!.notes.push("Complete the NUpath requirements.");
    const audit = runDegreeAudit(plan, req, facts.equivalences, degreeAttributesForPlan(plan, null, facts));
    const check = audit.noteChecks.find((note) => note.kind.type === "nupath");
    expect(check?.items.find((item) => item.id === "NCW1")).toMatchObject({ status: "complete", courses: ["TRNS 1111"] });
    expect(check?.items.find((item) => item.id === "NCAD")).toMatchObject({ status: "planned", courses: ["CS 3000"] });
  } finally {
    fetcher.mockRestore();
  }
});
