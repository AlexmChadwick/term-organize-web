import { afterEach, expect, it, vi } from "vitest";
import { declareEquivalence, planCourseKeys } from "@/lib/degree/suggestions";
import { course, emptyPlan } from "@/lib/degree/swift-fixtures";
import { loadCourseFacts, promptsForPlan } from "@/lib/plan-course-info";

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
