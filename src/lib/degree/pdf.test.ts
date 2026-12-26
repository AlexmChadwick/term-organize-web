import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { degreePlanText, parseDegreePlanText } from "@/lib/degree-format";
import { renderDegreePlanPDF } from "@/lib/degree-pdf";
import { textFromPDF } from "@/lib/pdf-text";

describe("View Plan privacy", () => {
  const source = "Student: TEST ONLY\nStudent ID: ID-FIXTURE\nPlan Name: Sample\nCompleted Courses:\nCS 4973 (1 Hour) Seminar";

  it("consumes student headers without keeping them or the filename by default", () => {
    const result = parseDegreePlanText(source, "ID-FIXTURE.pdf");
    expect(result.skippedLines).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(/TEST ONLY|ID-FIXTURE/);
    expect(result.plan.completed).toHaveLength(1);
  });

  it("requires independent consent for import and export", async () => {
    const { plan } = parseDegreePlanText(source, undefined, true);
    expect(plan).toMatchObject({ studentName: "TEST ONLY", studentID: "ID-FIXTURE" });
    const privateFields = /Student|TEST ONLY|ID-FIXTURE/;
    expect(degreePlanText(plan)).not.toMatch(privateFields);
    const pdf = await renderDegreePlanPDF(plan);
    expect(await textFromPDF(pdf)).not.toMatch(privateFields);
    const doc = await PDFDocument.load(pdf);
    expect([doc.getTitle(), doc.getAuthor(), doc.getSubject(), doc.getKeywords()].join()).not.toMatch(privateFields);
    for (const text of [degreePlanText(plan, new Date(), true), await textFromPDF(await renderDegreePlanPDF(plan, new Date(), true))]) {
      expect(parseDegreePlanText(text, undefined, true).plan).toMatchObject({ studentName: "TEST ONLY", studentID: "ID-FIXTURE" });
      expect(JSON.stringify(parseDegreePlanText(text))).not.toMatch(privateFields);
    }
  });
});
