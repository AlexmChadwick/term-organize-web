import { afterEach, expect, it, vi } from "vitest";
import { declareEquivalence, planCourseKeys } from "@/lib/degree/suggestions";
import { course, emptyPlan } from "@/lib/degree/swift-fixtures";
import { keyId } from "@/lib/models";
import { loadCourseFacts, promptsForPlan, retryCourseFacts } from "@/lib/plan-course-info";

afterEach(() => { vi.unstubAllGlobals(); });

it("sends only catalog keys and flags, then compares plan titles and declarations locally", async () => {
  const plan = emptyPlan("Private plan");
  Object.assign(plan, { studentName: "TEST ONLY", studentID: "ID-FIXTURE" });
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

it("compares the 200th program title independently of courses already in the plan", async () => {
  const plan = emptyPlan();
  const retired = course("CS 3000", 4, "Edited locally");
  plan.completed = [retired];
  vi.stubGlobal("fetch", async () => Response.json({
    courses: [{ id: "CS 3000", kind: "notFound", evidence: { suggestions: [], dependents: 0 } }],
  }));
  const facts = await loadCourseFacts({ keys: planCourseKeys(plan), attributes: false, suggest: true });
  const title = "Distributed Database Systems";
  const catalogTitles = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`CS ${4000 + i}`, "Other"]));
  catalogTitles["CS 3000"] = title;
  catalogTitles["CS 4200"] = title;
  const prompts = () => promptsForPlan({ plan, facts, listed: [], catalogTitles }).forPlanCourses;
  expect(prompts()).toEqual([]);
  catalogTitles["CS 4199"] = title;
  expect(prompts()).toMatchObject([{ course: retired.key, countsAs: { subject: "CS", number: "4199" } }]);
});

function coldKeys(subject: string) {
  return Array.from({ length: 81 }, (_, i) => ({ subject, number: String(4000 + i) }));
}

it("loads 81 distinct cold keys and combines attributes, evidence and equivalents across requests", async () => {
  const keys = coldKeys("TEST");
  const fetcher = vi.fn<typeof fetch>(async (_, init) => {
    const batch = JSON.parse(String(init?.body));
    const ids = batch.keys.map(keyId);
    return Response.json({
      courses: ids.map((id: string) => ({ id, kind: "notFound", evidence: { suggestions: [], dependents: 2 } })),
      attributes: ids.map((id: string) => ({ id, type: "found", codes: id === "TEST 4080" ? ["ND"] : ["EI"] })),
      equivalences: [[keys[0], batch.keys.at(-1)]],
    });
  });
  vi.stubGlobal("fetch", fetcher);
  const facts = await loadCourseFacts({ keys: [keys[0], ...keys], attributes: true, suggest: true });
  expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    { keys: keys.slice(0, 80), attributes: true, suggest: true },
    { keys: [keys[80]], attributes: true, suggest: true },
  ]);
  expect(facts.attribute(keys[0])?.codes).toEqual(["EI"]);
  expect(facts.attribute(keys[80])?.codes).toEqual(["ND"]);
  expect(facts.evidence(keys[80])?.dependents).toBe(2);
  expect(facts.equivalences.areEquivalent(keys[79], keys[80])).toBe(true);
});

it("finishes later batches after a failure and retries only unanswered keys", async () => {
  const keys = coldKeys("COLD");
  const request = { keys, attributes: true, suggest: true };
  const fetcher = vi.fn<typeof fetch>(async (_, init) => {
    const ids: string[] = JSON.parse(String(init?.body)).keys.map(keyId);
    return Response.json({
      courses: ids.map((id) => ({ id, kind: "notFound" })),
      attributes: ids.map((id) => ({ id, type: "found", codes: ["EI"] })),
    });
  });
  fetcher.mockResolvedValueOnce(new Response(null, { status: 502 }));
  vi.stubGlobal("fetch", fetcher);
  const facts = await loadCourseFacts(request);
  expect(facts.state(keys[0])).toBe("failed");
  expect(facts.attribute(keys[79])?.type).toBe("failed");
  expect(facts.attribute(keys[80])?.codes).toEqual(["EI"]);
  const retried = await retryCourseFacts(request);
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(JSON.parse(String(fetcher.mock.calls[2][1]?.body)).keys).toEqual(keys.slice(0, 80));
  expect(retried.state(keys[0])).toBe("notFound");
  expect(retried.attribute(keys[79])?.codes).toEqual(["EI"]);
});
