import { afterEach, describe, expect, it, vi } from "vitest";
import { parseDegreePlanText } from "./degree-format";
import { planCourseFromDraft } from "./degree-logic";
import { loadCourseFacts } from "./plan-course-info";

const audit = [
  "Degree Audit Plan Name: SAMPLE STUDENT - fall",
  "Student Name: Sample Student",
  "Student ID: 000000000",
  "Email: sample@example.invalid",
  "Program: BSCS",
  "Completed Courses:",
  "CS 3000 (4.0 Hours) Algorithms",
  "Fall 2027 (4.0 Hours)",
  "CS 4000 (4.0 Hours) Contact Sample Student",
  "Unrecognized personal footer",
].join("\r\n");
const privateFields = /sample|000000000|footer|student|importedFrom|example\.invalid/i;

afterEach(() => vi.unstubAllGlobals());

describe("degree plan privacy", () => {
  it("drops headers, repeated names and skipped line contents while retaining the courses", () => {
    const result = parseDegreePlanText(audit);
    expect(JSON.stringify(result)).not.toMatch(privateFields);
    expect(result.removedFields).toEqual(["plan name", "course title"]);
    expect(result.skippedLineCount).toBe(1);
    expect(result.plan.name).toBe("Imported Plan");
    expect(result.plan.completed[0]?.title).toBe("Algorithms");
    expect(result.plan.terms[0]?.courses[0]?.label).toBe("CS 4000");
  });

  it("sends only valid course keys and flags even when given extra plan fields", async () => {
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json({}));
    vi.stubGlobal("fetch", fetch);
    const plan = parseDegreePlanText(audit).plan;
    const course = { subject: "CS", number: "3000" };
    const countsAs = { subject: "CS", number: "4000" };
    plan.name = "Personal plan";
    plan.completed[0]!.title = "Edited locally";
    plan.courseEquivalences.push({ id: "local", note: "Private note", course, countsAs });
    const key = { ...course, studentID: "000000000" };
    const request = { keys: [key, { subject: "NUID", number: "000000000" }], plan, attributes: true, suggest: true };
    await loadCourseFacts(request);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/api/banner/course-info");
    expect(JSON.parse(String(init.body))).toEqual({
      keys: [course], attributes: true, suggest: true,
    });
  });

  it("keeps free-form rows out of course links", () => {
    for (const draft of ["Sample Student", "NUID 000000000", "sample@example.invalid"]) {
      expect(planCourseFromDraft(draft, () => null).key).toBeNull();
    }
  });
});

it("does not request offering history for free-form or ID-like rows", async () => {
  const { fetchOfferingHistory } = await import("./semester-moves");
  const fetcher = vi.fn(async () => Response.json({}));
  vi.stubGlobal("fetch", fetcher);
  await fetchOfferingHistory([{ subject: "STUDENT", number: "123456789" }]);
  expect(fetcher).not.toHaveBeenCalled();
});

it("retains a non-course label and credits without looking it up", () => {
  const lookup = vi.fn(() => null);
  expect(planCourseFromDraft("Independent Project", lookup)).toMatchObject({
    key: null, label: "Independent Project", title: "Independent Project", credits: 4,
  });
  expect(lookup).not.toHaveBeenCalled();
});
