import { afterEach, expect, it, vi } from "vitest";
import { loadCourseFacts, retryCourseFacts } from "./plan-course-info";
import type { DegreePlan } from "./requirements";

afterEach(() => vi.unstubAllGlobals());

it("treats an omitted answer as a failure and retries without sending private plan fields", async () => {
  const key = { subject: "CS", number: "9001" };
  const plan: DegreePlan = {
    id: "local", name: "Local draft", isPrimary: true, createdAt: 1, updatedAt: 1,
    completed: [{ key, id: "row", label: "custom", title: "Example course", credits: 4 }],
    terms: [], substitutions: [], courseEquivalences: [], importedFrom: "local.txt",
  };
  const request = { keys: [key], plan, attributes: false, suggest: false };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ courses: [] }))
    .mockResolvedValueOnce(Response.json({ courses: [{ id: "CS 9001", kind: "notFound" }] }));
  vi.stubGlobal("fetch", fetch);
  expect((await loadCourseFacts(request)).state(key)).toBe("failed");
  expect((await retryCourseFacts(request)).state(key)).toBe("notFound");
  expect(fetch).toHaveBeenCalledTimes(2);
  for (const [, options] of fetch.mock.calls) {
    expect(JSON.parse(options.body).plan).toEqual({
      completed: [{ key, title: "Example course" }], terms: [], courseEquivalences: [],
    });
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
