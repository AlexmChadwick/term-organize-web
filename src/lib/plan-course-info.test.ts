import { afterEach, expect, it, vi } from "vitest";
import { declareEquivalence, planCourseKeys } from "@/lib/degree/suggestions";
import { course, emptyPlan } from "@/lib/degree/swift-fixtures";
import { loadCourseFacts, promptsForPlan, retryCourseFacts } from "@/lib/plan-course-info";

afterEach(() => { vi.unstubAllGlobals(); });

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

it("treats an omitted answer as a failure and retries without sending private plan fields", async () => {
  const key = { subject: "CS", number: "9001" };
  const request = { keys: [key], plan: emptyPlan("Local draft"), attributes: false, suggest: false };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ courses: [] }))
    .mockResolvedValueOnce(Response.json({ courses: [{ id: "CS 9001", kind: "notFound" }] }));
  vi.stubGlobal("fetch", fetch);
  expect((await loadCourseFacts(request)).state(key)).toBe("failed");
  expect((await retryCourseFacts(request)).state(key)).toBe("notFound");
  expect(fetch).toHaveBeenCalledTimes(2);
  for (const [, options] of fetch.mock.calls) {
    expect(JSON.parse(options.body)).toEqual({ keys: [key], attributes: false, suggest: false });
  }
});

it("replaces a stalled lookup without letting a late reply overwrite the retry", async () => {
  const key = { subject: "CS", number: "9002" };
  const request = { keys: [key], attributes: false, suggest: false };
  let finish!: (response: Response) => void;
  const first = new Promise<Response>((resolve) => { finish = resolve; });
  const fetch = vi.fn().mockReturnValueOnce(first)
    .mockResolvedValueOnce(Response.json({ courses: [{ id: "CS 9002", kind: "notFound" }] }));
  vi.stubGlobal("fetch", fetch);
  const pending = loadCourseFacts(request);
  const retry = await retryCourseFacts(request);
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  finish(Response.json({ courses: [{ id: "CS 9002", kind: "failed" }] }));
  await pending;
  expect(retry.state(key)).toBe("notFound");
});
