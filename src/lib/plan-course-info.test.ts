import { afterEach, expect, it, vi } from "vitest";
import { declareEquivalence, planCourseKeys } from "@/lib/degree/suggestions";
import { course, emptyPlan } from "@/lib/degree/swift-fixtures";
import { loadCourseFacts, promptsForPlan, retryCourseFacts } from "@/lib/plan-course-info";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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

it.each([
  { subject: "CS", failure: "HTTP 502" },
  { subject: "DS", failure: "network error" },
])("keeps expired course facts and evidence when a batch refresh fails with $failure", async ({ subject, failure }) => {
  const found = { subject, number: "9003" };
  const absent = { subject, number: "9004" };
  const request = { keys: [found, absent], attributes: false, suggest: true };
  const start = Date.now();
  const now = vi.spyOn(Date, "now").mockReturnValue(start);
  const info = {
    key: found, title: "Example course", minCredits: 4, maxCredits: 4,
    prerequisites: { s: subject, n: "1000" }, corequisites: null, equivalents: [],
    sourceTerm: "202710", isRetired: true, fetchedAt: start,
  };
  const evidence = { suggestions: [], dependents: 2 };
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ courses: [
    { id: `${subject} 9003`, kind: "found", info, evidence },
    { id: `${subject} 9004`, kind: "notFound", evidence },
  ] }));
  if (failure === "HTTP 502") fetcher.mockResolvedValueOnce(new Response(null, { status: 502 }));
  else fetcher.mockRejectedValueOnce(new TypeError("Network unavailable"));
  vi.stubGlobal("fetch", fetcher);
  const initial = await loadCourseFacts(request);
  expect(initial.info(found)).toEqual(info);
  expect(initial.state(absent)).toBe("notFound");

  now.mockReturnValue(start + 5 * 60_000 + 1);
  const stale = await loadCourseFacts(request);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(stale.info(found)).toEqual(info);
  expect(stale.evidence(found)).toEqual(evidence);
  expect(stale.state(absent)).toBe("notFound");
  expect(stale.evidence(absent)).toEqual(evidence);

  // The failed refresh did not renew the cache. A successful response can still omit a key.
  fetcher.mockResolvedValueOnce(Response.json({ courses: [{ id: `${subject} 9003`, kind: "notFound" }] }));
  const refreshed = await loadCourseFacts(request);
  expect(refreshed.state(found)).toBe("notFound");
  expect(refreshed.state(absent)).toBe("failed");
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

it("combines courses, attributes and equivalences across the 80-key route limit", async () => {
  const keys = Array.from({ length: 82 }, (_, i) => ({ subject: "CS", number: String(5000 + i) }));
  const batches: number[] = [];
  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
    const { keys: requested } = JSON.parse(String(options.body)) as { keys: typeof keys };
    batches.push(requested.length);
    const accepted = requested.slice(0, 80);
    const ids = accepted.map((key) => `CS ${key.number}`);
    return Response.json({
      courses: ids.map((id) => ({ id, kind: "notFound" })),
      attributes: ids.map((id) => ({ id, type: "found", codes: ["AD"] })),
      equivalences: [accepted.slice(0, 2)],
    });
  });
  const request = { keys, attributes: true, suggest: true };
  const facts = await loadCourseFacts(request);
  expect(batches).toEqual([80, 2]);
  expect(keys.every((key) => facts.state(key) === "notFound" && facts.attribute(key)?.type === "found")).toBe(true);
  expect(facts.equivalences.groupOf(keys[0]!)).toEqual(keys.slice(0, 2));
  expect(facts.equivalences.groupOf(keys[80]!)).toEqual(keys.slice(80));
  await retryCourseFacts(request);
  expect(batches).toEqual([80, 2]);
});

it("retains successful batches and retries only the failed part of a long lookup", async () => {
  const keys = Array.from({ length: 81 }, (_, i) => ({ subject: "EECE", number: String(4000 + i) }));
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ courses: keys.slice(0, 80).map(({ number }) => ({ id: `EECE ${number}`, kind: "notFound" })) }))
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(Response.json({ courses: [{ id: "EECE 4080", kind: "notFound" }] }));
  vi.stubGlobal("fetch", fetcher);
  const request = { keys, attributes: false, suggest: true };
  const facts = await loadCourseFacts(request);
  expect(facts.state(keys[0]!)).toBe("notFound");
  expect(facts.state(keys[80]!)).toBe("failed");
  const retried = await retryCourseFacts(request);
  expect(JSON.parse(String(fetcher.mock.calls[2][1]?.body)).keys).toEqual([keys[80]]);
  expect(retried.state(keys[80]!)).toBe("notFound");
});

it("keeps a found course and retries its failed NUpath answer after a 502", async () => {
  const key = { subject: "CS", number: "9005" };
  const request = { keys: [key], attributes: true, suggest: true };
  const id = "CS 9005";
  const info = { key, title: "Example", prerequisites: { s: "CS", n: "1000" } };
  const courses = [{ id, kind: "found", info }];
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ courses, attributes: [{ id, type: "failed" }] }))
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(Response.json({ courses, attributes: [{ id, type: "found", codes: ["AD"] }] }));
  vi.stubGlobal("fetch", fetcher);
  expect((await loadCourseFacts(request)).attribute(key)?.type).toBe("failed");
  const failed = await retryCourseFacts(request);
  expect(failed.info(key)).toEqual(info);
  expect(failed.attribute(key)?.type).toBe("failed");
  expect((await retryCourseFacts(request)).attribute(key)?.codes).toEqual(["AD"]);
});

it("reports an omitted attribute even if the course answer is present", async () => {
  const key = { subject: "CS", number: "9006" };
  const request = { keys: [key], attributes: true, suggest: false };
  const courses = [{ id: "CS 9006", kind: "found", info: { key } }];
  vi.stubGlobal("fetch", async () => Response.json({ courses, attributes: [] }));
  const result = await loadCourseFacts(request);
  expect(result.state(key)).toBe("found");
  expect(result.attribute(key)?.type).toBe("failed");
});
