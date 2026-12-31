import { matchingPlan, preparePlanImport } from "@/lib/degree/plan-import";
import { course, emptyPlan, requirements, substitution, term } from "@/lib/degree/swift-fixtures";
import { resultFor, runDegreeAudit } from "@/lib/degree/audit";
import { allRules, plannedCredits } from "@/lib/requirements";
import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { degreePlanText, parseDegreePlanText } from "@/lib/degree-format";
import { renderDegreePlanPDF } from "@/lib/degree-pdf";
import { textFromPDF } from "@/lib/pdf-text";
import { mergeUserData } from "@/lib/user";
import { refreshCreditsFromCatalog, setDegreeRowCredits } from "@/lib/credit-sync";
import { importCreditWarning } from "@/lib/variable-credits";

describe("View Plan privacy", () => {
  const source = "Student: TEST ONLY\nStudent ID: ID-FIXTURE\nPlan Name: Sample\nCompleted Courses:\nCS 4973 (1 Hour) Seminar";

  it("consumes student headers without keeping them or the filename by default", () => {
    const result = parseDegreePlanText(source, "ID-FIXTURE.pdf");
    expect(result.skippedLines).toEqual([]);
    expect(JSON.stringify(result)).not.toMatch(/TEST ONLY|ID-FIXTURE/);
    expect(result.plan.completed).toHaveLength(1);
  });

  it.each(["\r", "\n", "\r\n", "\v", "\f", "\u0085", "\u2028", "\u2029"])(
    "separates private headers before normalizing lines split by %j",
    (separator) => {
      const text = ["Plan Name: Sample", "StudentID: ID-FIXTURE", "Program: CS", "Student: TEST ONLY"].join(separator);
      const result = parseDegreePlanText(text);
      expect(result.plan).toMatchObject({ name: "Sample", program: "CS" });
      expect(result.skippedLines).toEqual([]);
      expect(JSON.stringify(result)).not.toMatch(/TEST ONLY|ID-FIXTURE/);
      expect(parseDegreePlanText(text, undefined, true).plan).toMatchObject({
        name: "Sample", program: "CS", studentName: "TEST ONLY", studentID: "ID-FIXTURE",
      });
    },
  );

  it.each(["StudentID", "Student ID"])("keeps separate PDF columns for %s and Student", async (label) => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    page.drawText("Plan Name: Sample", { x: 30, y: 650, size: 12 });
    page.drawText(label + ": ID-FIXTURE", { x: 300, y: 650, size: 12 });
    page.drawText("Student: TEST ONLY", { x: 30, y: 620, size: 12 });
    page.drawText("Program: CS", { x: 300, y: 620, size: 12 });
    const text = await textFromPDF(await doc.save());
    const result = parseDegreePlanText(text);
    expect(result.plan).toMatchObject({ name: "Sample", program: "CS" });
    expect(JSON.stringify(result)).not.toMatch(/Student|TEST ONLY|ID-FIXTURE/);
    expect(parseDegreePlanText(text, undefined, true).plan).toMatchObject({
      name: "Sample", program: "CS", studentName: "TEST ONLY", studentID: "ID-FIXTURE",
    });
  });

  it("joins touching font runs before separating headers and keeps padded course rows together", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const split = (prefix: string, rest: string, y: number) => {
      page.drawText(prefix, { x: 300, y, size: 12, font });
      page.drawText(rest, { x: 300 + font.widthOfTextAtSize(prefix, 12), y, size: 12 });
    };
    page.drawText("Plan Name: Sample", { x: 30, y: 650, size: 12 });
    split("Student I", "D: ID-FIXTURE", 650);
    page.drawText("Program: CS", { x: 30, y: 620, size: 12 });
    split("Stu", "dent: TEST ONLY", 620);
    page.drawText("CS 4973 (4 Hours)", { x: 30, y: 590, size: 12 });
    split("Sem", "inar", 590);
    const text = await textFromPDF(await doc.save());
    const result = parseDegreePlanText(text);
    expect(result.skippedLines).toEqual([]);
    expect(result.plan).toMatchObject({ name: "Sample", program: "CS", completed: [{ title: "Seminar" }] });
    expect(JSON.stringify(result)).not.toMatch(/TEST ONLY|ID-FIXTURE/);
    expect(parseDegreePlanText(text, undefined, true).plan).toMatchObject({
      studentName: "TEST ONLY", studentID: "ID-FIXTURE",
    });
  });

  it.each([
    "Plan Name: SampleStudentID: ID-FIXTURE",
    "Plan Name: Sample Stu dentID: ID-FIXTURE",
    "Program: CS S t u d e n t: TEST ONLY",
    "Stu dent I D: ID-FIXTURE",
    "Student: TEST ONLY Stu dent I D: ID-FIXTURE",
    "Program: CS Student ID: ID-FIXTURE",
    "CS 4973 (4 Hours) Seminar Student: TEST ONLY",
    "Student: TEST ONLY StudentID: ID-FIXTURE",
  ])("rejects ambiguous combined headers in %s", (line) => {
    for (const consent of [false, true]) {
      expect(() => parseDegreePlanText("Plan Name: Sample\n" + line, undefined, consent)).toThrow(/each header on its own line/);
    }
  });

  it("checks only selected PDF fields for unsupported characters and keeps the error private", async () => {
    const plan = { ...emptyPlan(), studentName: "TEST ONLY \u738b", studentID: "ID-FIXTURE" };
    await expect(renderDegreePlanPDF(plan, new Date(), true)).rejects.toThrow(
      /^The PDF font cannot display some characters\. Choose Export text to keep them\.$/,
    );
    expect(await textFromPDF(await renderDegreePlanPDF(plan))).not.toMatch(/TEST ONLY|ID-FIXTURE|\u738b/);
    expect(degreePlanText(plan, new Date(), true)).toContain(plan.studentName);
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

describe("View Plan re-import", () => {
  it("matches the newest plan by both name and program", () => {
    const incoming = { ...emptyPlan("Sample"), program: "CS" };
    const recent = { ...emptyPlan(" sample "), program: "cs ", updatedAt: 2 };
    const older = { ...incoming, updatedAt: 1 };
    const other = { ...incoming, program: "EE", updatedAt: 3 };
    expect(matchingPlan([older, recent, other], incoming)).toBe(recent);
    expect(matchingPlan([other], incoming)).toBeUndefined();
  });

  it("preserves fractional credits and audit totals through both export formats", async () => {
    const original = parseDegreePlanText([
      "Plan Name: Hours", "Completed Courses:", "CS 3000 (4 Hours) Algorithms",
      "Fall 2026 (2.5 Hours)", "CS 4973 (1.25 Hours) Logic", "CS 4973 (1.25 Hours) Robotics",
      "Spring 2027 (0.0000001 Hours)", "CS 4973 (0.0000001 Hours) Seminar",
    ].join("\n")).plan;
    for (const text of [degreePlanText(original), await textFromPDF(await renderDegreePlanPDF(original))]) {
      expect(text).toContain("(4.0 Hours)");
      expect(text).toMatch(/Fall\s+2026 \(2\.5 Hours\)/);
      expect(text.match(/\(1\.25 Hours\)/g)).toHaveLength(2);
      expect(text).toContain("(0.0000001 Hours)");
      const parsed = parseDegreePlanText(text);
      expect(parsed.skippedLines).toEqual([]);
      const imported = preparePlanImport(parsed.plan);
      expect(imported.terms.map((term) => term.courses.map((row) => row.credits))).toEqual([[1.25, 1.25], [0.0000001]]);
      expect(plannedCredits(imported)).toBe(plannedCredits(original));
      expect(runDegreeAudit(imported, requirements()).plannedHours).toBe(2.5000001);
    }
  });

  it("does not confuse repeated rows whose hours round to the same tenth", () => {
    const plan = emptyPlan();
    const first = course("CS 4973", 1.25, "Seminar");
    const second = course("CS 4973", 1.26, "Seminar");
    plan.completed = [first, second];
    const incoming = parseDegreePlanText(degreePlanText(plan)).plan;
    incoming.completed.reverse();
    expect(preparePlanImport(incoming, plan).completed).toMatchObject([second, first]);
  });

  it("round-trips each chosen value and restores only the matching catalog term", async () => {
    const plan = emptyPlan();
    plan.completed = [course("CS 4973", 0.5, "Seminar")];
    plan.terms = [
      term("fall", "fall", 2026, [course("CS 4973", 1, "Seminar"), course("CS 4973", 3, "Seminar")]),
      term("spring", "spring", 2027, [course("CS 4973", 2, "Seminar")]),
    ];
    const text = await textFromPDF(await renderDegreePlanPDF(plan));
    const incoming = parseDegreePlanText(text).plan;
    const imported = preparePlanImport(incoming, undefined, {
      termCode: "202710",
      course: () => ({ minCredits: 1, maxCredits: 4, defaultCredits: 4 }),
    });
    expect(imported.completed[0].credits).toBe(0.5);
    expect(imported.completed[0].creditLow).toBeUndefined();
    expect(imported.terms[0].courses).toMatchObject([
      { credits: 1, creditLow: 1, creditHigh: 4 },
      { credits: 3, creditLow: 1, creditHigh: 4 },
    ]);
    expect(imported.terms[1].courses[0].creditLow).toBeUndefined();
    expect(plannedCredits(imported)).toBe(6);
  });

  it("checks imported hours against the restored section on import and refresh", () => {
    const saved = emptyPlan();
    saved.terms = [term("fall", "fall", 2026, [{ ...course("CS 8982", 1, "Readings"), crn: " 10002 " }])];
    const incoming = parseDegreePlanText("Plan Name: Sample\nFall 2026 (3 Hours)\nCS 8982 (3 Hours) Readings").plan;
    const catalog = {
      termCode: "202710",
      course: () => ({ minCredits: 1, maxCredits: 4 }),
      section: (crn: string) => crn === "10002" ? { subject: "CS", number: "8982", creditHours: 1 } : undefined,
    };
    const imported = preparePlanImport(incoming, saved, catalog);
    const data = mergeUserData({ degreePlans: [preparePlanImport(incoming, saved)] });
    const refreshed = refreshCreditsFromCatalog(data, catalog.termCode, catalog.course, catalog.section);
    for (const plan of [refreshed.degreePlans[0], imported]) {
      const row = plan.terms[0].courses[0];
      expect.soft(row).toMatchObject({ creditsFromImport: true, credits: 3, creditLow: 1, creditHigh: 1 });
      expect.soft(importCreditWarning(row)).toContain("Kept 3 imported credits. The catalog lists 1 credit.");
    }
    const stale = refreshCreditsFromCatalog(data, catalog.termCode, catalog.course, () => ({ subject: "CS", number: "2500", creditHours: 1 }));
    expect(stale.degreePlans[0].terms[0].courses[0]).toMatchObject({ credits: 3, creditLow: 1, creditHigh: 4 });
  });

  it("keeps printed planned hours through import, storage and later catalog refreshes", () => {
    const incoming = parseDegreePlanText([
      "Plan Name: Sample",
      "Fall 2026 (9.5 Hours)",
      "CS 4973 (1.5 Hours) Seminar",
      "CS 4973 (6 Hours) Seminar",
      "CS 4973 (2 Hours) Seminar",
    ].join("\n")).plan;
    const catalog = { termCode: "202710", course: () => ({ minCredits: 1, maxCredits: 4 }) };
    for (const atImport of [catalog, undefined]) {
      const plan = preparePlanImport(incoming, undefined, atImport);
      expect(plannedCredits(plan)).toBe(9.5);
      const saved = mergeUserData(JSON.parse(JSON.stringify({ degreePlans: [plan] })));
      const refreshed = refreshCreditsFromCatalog(saved, catalog.termCode, catalog.course);
      const loaded = refreshed.degreePlans[0];
      const rows = loaded.terms[0].courses;
      expect(rows.map((row) => row.credits)).toEqual([1.5, 6, 2]);
      expect(importCreditWarning(rows[0])).toContain("1.5 imported credits");
      expect(importCreditWarning(rows[1])).toContain("1 to 4");
      expect(importCreditWarning(rows[2])).toBeNull();
      expect(plannedCredits(loaded)).toBe(9.5);
      expect(runDegreeAudit(loaded, requirements()).plannedHours).toBe(9.5);
      const edited = setDegreeRowCredits(refreshed, plan.id, rows[0].id, 3).degreePlans[0];
      expect(importCreditWarning(edited.terms[0].courses[0])).toBeNull();
      expect(plannedCredits(edited)).toBe(11);
    }
  });

  it("keeps a substitution with its full topic after reversal and flags a lossy PDF match", async () => {
    const req = requirements();
    const rule = allRules(req).find((item) => item.label === "CS 4500 or CS 4530")!;
    const prefix = "Special Topics in Computer Science: ";
    const logic = { ...course("CS 4973", 4, prefix + "Logic"), crn: "11111" };
    const robotics = { ...course("CS 4973", 4, prefix + "Robotics"), crn: "22222" };
    const plan = emptyPlan();
    plan.terms = [term("fall", "fall", 2026, [logic, robotics])];
    plan.substitutions = [substitution(rule.id, rule.label, { type: "countCourse", course: logic.key!, rowID: logic.id })];
    const reversed = parseDegreePlanText([
      "Plan Name: Plan", "Fall 2026 (8 Hours)",
      "CS 4973 (4 Hours) " + robotics.title,
      "CS 4973 (4 Hours) " + logic.title,
    ].join("\n")).plan;
    const updated = preparePlanImport(reversed, plan);
    expect(updated.terms[0].courses).toMatchObject([robotics, logic]);
    const audit = runDegreeAudit(updated, req);
    expect(audit.unmatchedSubstitutions).toEqual([]);
    expect(resultFor(audit, rule.id)?.used).toMatchObject([{ id: logic.id, bySubstitution: true }]);

    const printed = parseDegreePlanText(await textFromPDF(await renderDegreePlanPDF(updated))).plan;
    const lossy = preparePlanImport(printed, updated);
    expect(lossy.terms[0].courses).toMatchObject(printed.terms[0].courses);
    expect(lossy.terms[0].courses.every((row) => row.crn == null)).toBe(true);
    const afterPDF = runDegreeAudit(lossy, req);
    expect(afterPDF.unmatchedSubstitutions).toEqual(plan.substitutions);
    expect(resultFor(afterPDF, rule.id)?.used).toEqual([]);
  });

  it("keeps the full topic through a shortened update so the next topic gets a fresh row", async () => {
    const req = requirements();
    const rule = allRules(req).find((item) => item.label === "CS 4500 or CS 4530")!;
    const original = emptyPlan();
    const logic = { ...course("CS 4973", 4, "Special Topics in Computer Science: Logic"), crn: "11111" };
    original.terms = [term("fall", "fall", 2026, [logic])];
    original.substitutions = [substitution(rule.id, rule.label, { type: "countCourse", course: logic.key!, rowID: logic.id })];

    for (const text of [degreePlanText(original), await textFromPDF(await renderDegreePlanPDF(original))]) {
      const printed = parseDegreePlanText(text).plan;
      expect(printed.terms[0].courses[0].title).toBe(logic.title.slice(0, 30));
      const updated = preparePlanImport(printed, original);
      const saved = mergeUserData(JSON.parse(JSON.stringify({ degreePlans: [updated] }))).degreePlans[0];
      expect(saved.terms[0].courses[0]).toMatchObject(logic);
      expect(resultFor(runDegreeAudit(saved, req), rule.id)?.used).toMatchObject([{ id: logic.id, bySubstitution: true }]);

      const next = parseDegreePlanText([
        "Plan Name: Plan", "Fall 2026 (4 Hours)", "CS 4973 (4 Hours) Special Topics in Computer Science: Robotics",
      ].join("\n")).plan;
      const changed = preparePlanImport(next, saved);
      const robotics = changed.terms[0].courses[0];
      expect(robotics).toMatchObject(next.terms[0].courses[0]);
      expect(robotics.id).not.toBe(logic.id);
      expect(robotics.crn).toBeUndefined();
      const audit = runDegreeAudit(changed, req);
      expect(audit.unmatchedSubstitutions).toEqual(original.substitutions);
      expect(resultFor(audit, rule.id)?.used).toEqual([]);
    }
  });

  it.each(["saved", "incoming"])("rejects an exact short title that also identifies a longer %s topic", (side) => {
    const req = requirements();
    const rule = allRules(req).find((item) => item.label === "CS 4500 or CS 4530")!;
    const original = emptyPlan();
    const title = "Special Topics in Computer Science: Robotics";
    const short = { ...course("CS 4973", 4, title.slice(0, 30)), crn: "11111" };
    original.completed = [short];
    original.substitutions = [substitution(rule.id, rule.label, { type: "countCourse", course: short.key!, rowID: short.id })];
    const incoming = parseDegreePlanText(degreePlanText(original)).plan;
    const competing = side === "saved" ? original : incoming;
    competing.completed.push(course("CS 4973", 4, title));
    const updated = preparePlanImport(incoming, original);
    expect(updated.completed[0].id).toBe(incoming.completed[0].id);
    expect(updated.completed[0].crn).toBeUndefined();
    expect(runDegreeAudit(updated, req).unmatchedSubstitutions).toEqual(original.substitutions);
  });

  it("does not assign a deleted semester's row, CRN or substitution to the surviving semester", () => {
    const req = requirements();
    const rule = allRules(req).find((item) => item.label === "CS 4500 or CS 4530")!;
    const first = { ...course("CS 4973", 4, "Seminar"), crn: "11111" };
    const second = { ...course("CS 4973", 4, "Seminar"), crn: "22222" };
    const original = emptyPlan();
    original.terms = [term("first", "fall", 2026, [first]), term("second", "fall", 2026, [second])];
    original.substitutions = [substitution(rule.id, rule.label, { type: "countCourse", course: first.key!, rowID: first.id })];
    const incoming = parseDegreePlanText(degreePlanText(original)).plan;
    incoming.terms.shift();
    const updated = preparePlanImport(incoming, original);
    expect(updated.terms).toMatchObject(incoming.terms);
    expect(updated.terms[0].courses[0].crn).toBeUndefined();
    const audit = runDegreeAudit(updated, req);
    expect(audit.unmatchedSubstitutions).toEqual(original.substitutions);
    expect(resultFor(audit, rule.id)?.used).toEqual([]);
  });

  it("keeps identical copies separate and restores local substitutions only on update", async () => {
    const req = requirements();
    const rule = allRules(req).find((item) => item.label === "CS 4500 or CS 4530")!;
    const plan = emptyPlan();
    plan.isPrimary = true;
    plan.studentID = "ID-FIXTURE";
    plan.catalogYear = 2026;
    const first = course("CS 4973", 4, "Seminar");
    const second = { ...course("CS 4973", 4, "Seminar"), creditLow: 1, creditHigh: 4 };
    plan.terms = [term("fall", "fall", 2026, [first, second])];
    plan.substitutions = [substitution(rule.id, rule.label, { type: "countCourse", course: second.key!, rowID: second.id }, "LOCAL-NOTE")];
    const text = await textFromPDF(await renderDegreePlanPDF(plan));
    expect(text).not.toMatch(/LOCAL-NOTE|ID-FIXTURE/);
    const incoming = parseDegreePlanText(text).plan;
    const fresh = preparePlanImport(incoming);
    expect(fresh.substitutions).toEqual([]);
    expect(new Set(fresh.terms[0].courses.map((row) => row.id)).size).toBe(2);
    const updated = preparePlanImport(incoming, plan);
    expect(updated).toMatchObject({ id: plan.id, isPrimary: true, catalogYear: 2026 });
    expect(updated.studentID).toBeUndefined();
    expect(updated.terms[0].courses.map((row) => row.id)).toEqual([first.id, second.id]);
    expect(updated.terms[0].courses[1].creditLow).toBe(1);
    const audit = runDegreeAudit(updated, req);
    expect(audit.plannedHours).toBe(8);
    expect(resultFor(audit, rule.id)?.used).toMatchObject([{ id: second.id, bySubstitution: true }]);

    incoming.terms[0].courses.pop();
    const reduced = preparePlanImport(incoming, plan);
    expect(runDegreeAudit(reduced, req).unmatchedSubstitutions).toContainEqual(plan.substitutions[0]);
  });
});
