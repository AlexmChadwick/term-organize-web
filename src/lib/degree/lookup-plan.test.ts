/**
 * Course facts for an imported degree plan.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { expect, it, vi } from "vitest";
import { runDegreeAudit } from "@/lib/degree/audit";
import { planCourseKeys } from "@/lib/degree/suggestions";
import { course, emptyPlan, key, requirements, term } from "@/lib/degree/swift-fixtures";
import { degreeAttributesForPlan, factsSignature, loadCourseFacts } from "@/lib/plan-course-info";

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
  const request = { keys: planCourseKeys(plan), plan, attributes: true, suggest: true };
  const signature = factsSignature(request);
  plan.courseEquivalences[0]!.note = "Revised note";
  expect(factsSignature(request)).toBe(signature);

  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
    attributes: [
      { id: "TRNS 1111", type: "notFound" },
      { id: "ENGW 1111", type: "found", codes: ["NCW1"] },
      { id: "CS 3000", type: "found", codes: ["NCAD"] },
    ],
    equivalences: [],
  }));
  try {
    const facts = await loadCourseFacts(request);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("/api/banner/course-info");
    expect(JSON.parse(String(init?.body))).toEqual({
      keys: [key("TRNS 1111"), key("CS 3000")],
      attributes: true,
      suggest: true,
      plan: {
        completed: [{ key: key("TRNS 1111"), title: "Transfer writing" }],
        terms: [{ courses: [{ key: key("CS 3000"), title: "Algorithms" }] }],
        courseEquivalences: [pair],
      },
      catalogTitles: {},
      alsoComparing: [],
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
