import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { degreePlanText, parseDegreePlanText } from "./degree-format";
import { planCourseFromDraft } from "./degree-logic";
import { renderDegreePlanPDF } from "./degree-pdf";
import { textFromPDF } from "./pdf-text";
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
    expect(result.skippedLineCount).toBe(1);
    expect(result.plan.name).toBe("Imported Plan");
    expect(result.plan.completed[0]?.title).toBe("Algorithms");
    expect(result.plan.terms[0]?.courses[0]?.label).toBe("CS 4000");
  });

  it("omits legacy identifiers from text, PDF metadata and extracted PDF pages", { timeout: 20_000 }, async () => {
    const plan = {
      ...parseDegreePlanText(audit).plan,
      name: "SAMPLE STUDENT - degree",
      program: "student@example.invalid",
      studentName: "Sample Student",
      studentID: "000000000",
      importedFrom: "Sample Student.pdf",
    };
    plan.terms[0]!.courses[0]!.title = "A long field with sample.student@example.invalid";
    const text = degreePlanText(plan);
    const pdf = await renderDegreePlanPDF(plan);
    expect((await PDFDocument.load(pdf)).getTitle()).toBe("Degree Audit Plan");
    for (const output of [text, await textFromPDF(pdf)]) {
      expect(output).not.toMatch(privateFields);
      expect(output).toContain("Algorithms");
      expect(output).toContain("4000");
    }
  });

  it("sends only catalog fields to course lookup, including equivalence codes without notes", async () => {
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json({}));
    vi.stubGlobal("fetch", fetch);
    const plan = parseDegreePlanText(audit).plan;
    const course = { subject: "CS", number: "3000" };
    const countsAs = { subject: "CS", number: "4000" };
    plan.name = "Personal plan";
    plan.completed[0]!.title = "Edited locally";
    plan.courseEquivalences.push({ id: "local", note: "Private note", course, countsAs });
    const key = { ...course, studentID: "000000000" };
    await loadCourseFacts({ keys: [key, { subject: "NUID", number: "000000000" }], plan, attributes: true, suggest: true });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/api/banner/course-info");
    expect(JSON.parse(String(init.body))).toEqual({
      keys: [course], attributes: true, suggest: true,
      courseEquivalences: [{ course, countsAs }], catalogTitles: {}, alsoComparing: [course, countsAs],
    });
  });

  it("keeps free-form rows out of course links", () => {
    for (const draft of ["Sample Student", "NUID 000000000", "sample@example.invalid"]) {
      expect(planCourseFromDraft(draft, () => null).key).toBeNull();
    }
  });
});
