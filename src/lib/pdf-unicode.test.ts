import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { parseDegreePlanText } from "./degree-format";
import { renderDegreePlanPDF } from "./degree-pdf";
import { textFromPDF } from "./pdf-text";

describe("Unicode degree PDF", () => {
  it.each(["Intro(العربية)", "A(ב)", "CS/עברית", "計画/עברית", "CS/עברית Intro"])(
    "preserves adjacent scripts in the plan name and course title: %s",
    async (title) => {
      const plan = parseDegreePlanText([
        `Plan Name: ${title}`,
        "Completed Courses:",
        `CS 1000 (4 Hours) ${title}`,
      ].join("\n")).plan;
      const text = await textFromPDF(await renderDegreePlanPDF(plan));
      const result = parseDegreePlanText(text).plan;
      expect.soft(result.name).toBe(title);
      expect(result.completed[0]?.title).toBe(title);
    },
    30_000,
  );

  it("preserves brackets and word order when re-importing right-to-left fields", async () => {
    const plan = parseDegreePlanText([
      "Plan Name: خطة (2027)",
      "Completed Courses:",
      "CS 1000 (4 Hours) العربية (مقدمة)",
      "CS 2000 (4 Hours) עברית [א]",
      "CS 3000 (4 Hours) Intro (العربية)",
    ].join("\n")).plan;
    const text = await textFromPDF(await renderDegreePlanPDF(plan));
    const result = parseDegreePlanText(text).plan;
    expect.soft(result.name).toBe(plan.name);
    expect(result.completed.map((c) => c.title)).toEqual(plan.completed.map((c) => c.title));
  }, 30_000);

  it("preserves mixed scripts, joining controls and complete titles through PDF extraction", async () => {
    const plan = parseDegreePlanText([
      "Plan Name: 計画 👩🏽‍🔬",
      "Program: Études 日本語",
      "Student: مثال تجريبي",
      "Completed Courses:",
      "CS 1000 (4 Hours) 数学と計算",
      "CS 2000 (4 Hours) Пример e\u0301",
      "CS 3000 (4 Hours) साहित्य परीक्षण",
      "CS 4000 (4 Hours) اللغة العربية",
      "CS 5000 (4 Hours) العربيةُ",
      "CS 6000 (4 Hours) בדיקת טקסט",
      "CS 7000 (4 Hours) " + "計".repeat(29) + "👩🏽‍🔬",
      "CS 8000 (4 Hours) می\u200cروم",
      "CS 9000 (4 Hours) Εισαγωγή 𠀀",
      "CS 9010 (4 Hours) مُدَرِّس",
      "CS 9020 (4 Hours) Plan العربية",
      "CS 9030 (4 Hours) Test 👩🏻‍💻 🇨🇦",
      "CS 9040 (4 Hours) العربية Plan",
      "CS 9050 (4 Hours) Test שלום Inter",
    ].join("\n"), undefined, true).plan;
    const pdf = await renderDegreePlanPDF(plan, new Date(), true);
    const text = await textFromPDF(pdf);
    const result = parseDegreePlanText(text, undefined, true).plan;
    expect((await PDFDocument.load(pdf)).getTitle()).toBe("Degree Audit Plan - " + plan.name);
    expect(result.name).toBe(plan.name);
    expect(result.studentName).toBe(plan.studentName);
    expect(result.program).toBe(plan.program);
    expect(result.completed.map((c) => c.title)).toEqual(plan.completed.map((c) => c.title));
  }, 30_000);

  it("keeps words intact in long Unicode headers", async () => {
    const name = ("数学 ABC ").repeat(16).trim();
    const plan = parseDegreePlanText("Plan Name: " + name).plan;
    const text = await textFromPDF(await renderDegreePlanPDF(plan));
    expect(parseDegreePlanText(text).plan.name).toBe(name);
  }, 30_000);

  it("omits excluded student fields from the text layer", async () => {
    const plan = parseDegreePlanText("Plan Name: テスト\nStudent: 示例\nStudentID: SAMPLE", undefined, true).plan;
    const output = await textFromPDF(await renderDegreePlanPDF(plan));
    expect(output).toContain(plan.name);
    expect(output).not.toMatch(/Student|示例|SAMPLE/);
  }, 30_000);
});
