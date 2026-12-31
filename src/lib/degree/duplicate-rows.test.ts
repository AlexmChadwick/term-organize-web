/**
 * A repeated course number stays in the degree plan. Warned copies still count,
 * each row is numbered, substituted, and synced on its own.
 */

import { describe, expect, it } from "vitest";
import { courseUseName, resultFor, ruleResults, runDegreeAudit, type DegreeAudit } from "@/lib/degree/audit";
import { scheduleForDegreePlan } from "@/lib/degree/plan-edit";
import { applyReorderSuggestion } from "@/lib/degree/reordering";
import { DegreeCourseLookup, degreeCourseChoices, requirementNote } from "@/lib/degree/substitutions";
import { course, emptyPlan, requirements, substitution, term } from "@/lib/degree/swift-fixtures";
import { courseCopyLabel, duplicateAddNote, duplicateAddPlace, duplicateKeys, duplicatePlanNote, duplicateRowNote, newDegreePlanDraft, planCourseFromDraft, removePlanCourseRow } from "@/lib/degree-logic";
import { keyId, type CourseKey } from "@/lib/models";
import { allRules } from "@/lib/requirements";
import type { SchedulePlan } from "@/lib/user";

const seminarKey: CourseKey = { subject: "CS", number: "4973" };

function copyNames(audit: DegreeAudit, code: string): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const use of [...ruleResults(audit).flatMap((rule) => rule.used), ...audit.unused]) {
    if (seen.has(use.id) || keyId(use.key) !== code) continue;
    seen.add(use.id);
    names.push(courseUseName(use));
  }
  return names.sort();
}

describe("degree plan duplicate rows", () => {
  it("shows the credited retake's number and semester after multiple no-credit rows", () => {
    const req = requirements();
    const plan = emptyPlan();
    const withdrawn = { ...course("CS 3000", 0), crn: "10001" };
    const placeholder = { ...course("CS 3000", 0), crn: "10002" };
    const planned = { ...course("CS 3000"), crn: "10003" };
    const summer = term("summer", "summerA", 2027, [planned]);
    plan.completed = [withdrawn, placeholder];
    plan.terms = [summer];
    const audit = runDegreeAudit(plan, req);
    const core = ruleResults(audit).find((result) => result.rule.label === "CS 3000")!;
    const lookup = new DegreeCourseLookup({ requirements: req, audit, plan });
    expect(lookup.rowInfo(planned.key!, core).status).toEqual({ type: "planned", term: "Summer A 2027" });
    expect(lookup.creditsOf(planned.key!)).toBe(4);
    const current = new DegreeCourseLookup({ requirements: req, audit, plan, semestersInSession: new Set(["Summer Session A 2027"]) });
    expect(current.rowInfo(planned.key!, core).status).toEqual({ type: "inProgress", term: "Summer A 2027" });
    expect(requirementNote(withdrawn, null, audit, req)).toBeNull();
    expect(requirementNote(planned, summer, audit, req)).toBe("Counts toward Required Courses");
    expect(courseCopyLabel(plan, placeholder)).toBe("CS 3000 (row 2, no credit)");
    expect(courseCopyLabel(plan, planned)).toBe("CS 3000 (2)");
    expect(courseUseName(core.used[0]!)).toBe(courseCopyLabel(plan, planned));
    expect(duplicateKeys(plan)).toEqual(new Set(["CS 3000"]));
    expect(duplicatePlanNote(1, [withdrawn, placeholder, planned])).toContain("Only copies with credit");
    expect(duplicateRowNote(plan, withdrawn)).toBe("Also planned in Summer A 2027. Only copies with credit can fill course requirements.");
    expect(duplicateRowNote(plan, planned)).toBe("Already in your completed courses. Only copies with credit can fill course requirements.");
  });

  it("keeps the other location in warnings for no-credit copies within and across terms", () => {
    const plan = emptyPlan();
    const first = course("CS 3000", 0);
    const second = course("CS 3000");
    plan.terms = [term("fall", "fall", 2026, [first]), term("spring", "spring", 2027, [second])];
    const credit = "Only copies with credit can fill course requirements.";
    expect(duplicateRowNote(plan, first)).toBe(`Also planned in Spring 2027. ${credit}`);
    expect(duplicateRowNote(plan, second)).toBe(`Also planned in Fall 2026. ${credit}`);
    plan.terms = [term("fall", "fall", 2026, [first, second])];
    expect(duplicateRowNote(plan, first)).toBe(`Listed more than once in Fall 2026. ${credit}`);
    plan.terms = [];
    plan.completed = [first, second];
    expect(duplicateRowNote(plan, second)).toBe(`Listed more than once in completed courses. ${credit}`);
  });

  it.each([
    ["COOP 3946", "Work placement"],
    ["EECE 3946", "Co-op Work Experience"],
  ])("omits credit guidance for repeated zero-credit co-ops identified by subject or title (%s)", (code, title) => {
    const plan = emptyPlan();
    const done = course(code, 0, title);
    const planned = course(code, 0, title);
    plan.completed = [done];
    plan.terms = [term("fall", "fall", 2026, [planned])];
    expect(duplicateRowNote(plan, done)).toBe("Also planned in Fall 2026.");
    expect(duplicateRowNote(plan, planned)).toBe("Already in your completed courses.");
    expect(duplicatePlanNote(1, [done, planned])).toBe("1 course appears more than once in this plan.");
    expect(duplicatePlanNote(2, [done, planned, course("CS 3000", 0), course("CS 3000")])).toContain("Only copies with credit");
  });

  it("ties the note to the counted row even with identical credits and semester", () => {
    const req = requirements();
    const plan = emptyPlan();
    const first = course("CS 4973");
    const second = course("CS 4973");
    const fall = term("fall", "fall", 2026, [first, second]);
    plan.terms = [fall];
    const rule = allRules(req).find((item) => item.label === "CS 3000")!;
    plan.substitutions = [substitution(rule.id, rule.label, { type: "countCourse", course: second.key!, rowID: second.id })];
    const audit = runDegreeAudit(plan, req);
    expect(degreeCourseChoices(plan).map((choice) => choice.id)).toEqual([first.id, second.id]);
    expect(requirementNote(first, fall, audit, req)).toBe("Counts toward Khoury Elective Courses");
    expect(requirementNote(second, fall, audit, req)).toMatch(/by substitution$/);
    expect(requirementNote(second, null, audit, req)).toBeNull();
  });

  it("numbers unkeyed rows by label from completed courses through each term", () => {
    const plan = emptyPlan();
    const first = course("Elective", 4, "Studio");
    const second = course("Elective", 4, "Seminar");
    const other = course("Transfer", 4, "Studio");
    plan.completed = [first, other];
    plan.terms = [term("fall", "fall", 2026, [second])];
    expect(courseCopyLabel(plan, first)).toBe("Elective");
    expect(courseCopyLabel(plan, other)).toBe("Transfer");
    expect(courseCopyLabel(plan, second)).toBe("Elective (2)");
    expect(duplicateKeys(plan)).toEqual(new Set());
  });

  it("adds two CS 4973 rows with no CRN, warns, and counts both", () => {
    const req = requirements();
    const electives = allRules(req).find((rule) => rule.label.startsWith("Complete 8 semester hours of CS"));
    const plan = emptyPlan("Topics");
    const first = course("CS 4973", 4, "Seminar");
    const second = course("CS 4973", 4, "Seminar");
    plan.terms = [term("fall", "fall", 2026, [first, second])];

    expect(duplicateKeys(plan)).toEqual(new Set(["CS 4973"]));
    expect(duplicatePlanNote(1)).toBe("1 course appears more than once in this plan. Each copy still counts.");
    expect(duplicatePlanNote(2)).toBe("2 courses appear more than once in this plan. Each copy still counts.");
    expect(courseCopyLabel(plan, first)).toBe("CS 4973");
    expect(courseCopyLabel(plan, second)).toBe("CS 4973 (2)");
    expect(duplicateAddPlace(plan, seminarKey, 0)).toBe("Fall 2026");
    expect(duplicateAddNote("Fall 2026")).toBe("Already in Fall 2026. Adding it again keeps both copies.");
    expect(first.crn ?? null).toBeNull();
    expect(second.crn ?? null).toBeNull();

    const completedPair = emptyPlan("Completed");
    completedPair.completed = [course("CS 4973", 4, "Seminar"), course("CS 4973", 4, "Seminar")];
    expect(duplicateKeys(completedPair)).toEqual(new Set(["CS 4973"]));
    expect(duplicateAddPlace(completedPair, seminarKey, "completed")).toBe("completed courses");
    expect(runDegreeAudit(completedPair, req).completedHours).toBe(8);

    const mixed = emptyPlan("Mixed");
    mixed.completed = [course("CS 4973", 4, "Seminar")];
    mixed.terms = [term("spring", "spring", 2027, [course("CS 4973", 4, "Seminar")])];
    expect(duplicateKeys(mixed)).toEqual(new Set(["CS 4973"]));
    expect(duplicateAddPlace(mixed, seminarKey, 0)).toBe("Spring 2027");

    const audit = runDegreeAudit(plan, req);
    expect(audit.plannedHours).toBe(8);
    expect(copyNames(audit, "CS 4973")).toEqual(["CS 4973", "CS 4973 (2)"]);
    expect(resultFor(audit, electives!.id)?.used.map((use) => use.id).sort()).toEqual([first.id, second.id].sort());
  });

  it("requires distinct CRNs to avoid a warning when either row has a CRN", () => {
    const req = requirements();
    const sameCrn = emptyPlan("Same CRN");
    sameCrn.completed = [
      { ...course("CS 4973", 4, "Seminar"), crn: "10001" },
      { ...course("CS 4973", 4, "Seminar"), crn: "10001" },
    ];
    expect(duplicateKeys(sameCrn)).toEqual(new Set(["CS 4973"]));
    expect(runDegreeAudit(sameCrn, req).completedHours).toBe(8);
    expect(copyNames(runDegreeAudit(sameCrn, req), "CS 4973")).toEqual(["CS 4973", "CS 4973 (2)"]);

    const oneCrn = emptyPlan("One CRN");
    const logic = { ...course("CS 4973", 4, "Logic"), crn: "10001" };
    const robotics = course("CS 4973", 4, "Robotics");
    oneCrn.terms = [term("fall", "fall", 2026, [logic]), term("spring", "spring", 2027, [robotics])];
    expect(duplicateKeys(oneCrn)).toEqual(new Set(["CS 4973"]));
    expect(duplicateRowNote(oneCrn, logic)).toBe("Also planned in Spring 2027. Each copy still counts.");
    expect(duplicateRowNote(oneCrn, robotics)).toBe("Also planned in Fall 2026. Each copy still counts.");
    expect(runDegreeAudit(oneCrn, req).plannedHours).toBe(8);

    const differentCrn = emptyPlan("Different CRNs");
    const pinned = [
      { ...course("CS 4973", 4, "Seminar"), crn: "10001" },
      { ...course("CS 4973", 4, "Seminar"), crn: "10002" },
    ];
    differentCrn.terms = [term("fall", "fall", 2026, pinned)];
    expect(duplicateKeys(differentCrn)).toEqual(new Set());
    expect(runDegreeAudit(differentCrn, req).plannedHours).toBe(8);
    expect(copyNames(runDegreeAudit(differentCrn, req), "CS 4973")).toEqual(["CS 4973", "CS 4973 (2)"]);
    expect(courseCopyLabel(differentCrn, pinned[1]!)).toBe("CS 4973 (2)");

    const topical = emptyPlan("Topic title");
    topical.terms = [term("fall", "fall", 2026, [course("CS 4973", 4, "Special Topics"), course("CS 4973", 4, "Special Topics")])];
    expect(duplicateKeys(topical)).toEqual(new Set());
    expect(runDegreeAudit(topical, req).plannedHours).toBe(8);
    expect(copyNames(runDegreeAudit(topical, req), "CS 4973")).toEqual(["CS 4973", "CS 4973 (2)"]);
  });

  it("substitutes each row on its own and keeps the other when one row is removed", () => {
    const req = requirements();
    const rules = allRules(req);
    const hcc = rules.find((rule) => rule.label === "Complete two of the following not already taken:")!;
    const software = rules.find((rule) => rule.label === "CS 4500 or CS 4530")!;
    const plan = emptyPlan("Substituted");
    plan.concentrationID = "concentration-in-human-centered-computing";
    const first = course("CS 4973", 4, "Directed Study");
    const second = course("CS 4973", 4, "Directed Study");
    plan.terms = [term("fall", "fall", 2026, [first, second])];
    plan.substitutions = [
      substitution(hcc.id, "HCI", { type: "countCourse", course: first.key!, rowID: first.id }),
      substitution(software.id, "Software", { type: "countCourse", course: second.key!, rowID: second.id }),
    ];

    const audit = runDegreeAudit(plan, req);
    expect(resultFor(audit, hcc.id)?.used.map((use) => use.id)).toEqual([first.id]);
    expect(resultFor(audit, software.id)?.used.map((use) => use.id)).toEqual([second.id]);
    expect(resultFor(audit, hcc.id)?.used[0]?.bySubstitution).toBe(true);
    expect(resultFor(audit, software.id)?.used[0]?.bySubstitution).toBe(true);

    plan.terms = [term("fall", "fall", 2026, [second])];
    const after = runDegreeAudit(plan, req);
    expect(resultFor(after, software.id)?.used.map((use) => use.id)).toEqual([second.id]);
    expect(resultFor(after, hcc.id)?.used.some((use) => use.id === second.id)).toBe(false);
    expect(after.unmatchedSubstitutions.some((item) => item.change.type === "countCourse" && item.change.rowID === first.id)).toBe(true);
    expect(plan.terms[0]!.courses.map((course) => course.id)).toEqual([second.id]);
  });

  it("keeps both rows through a schedule sync and does not invent a CRN", () => {
    const first = course("CS 4973", 4, "Directed Study");
    const second = course("CS 4973", 4, "Directed Study");
    const semester = term("fall", "fall", 2026, [first, second]);
    const plans: SchedulePlan[] = [];
    const created = scheduleForDegreePlan(plans, semester, "202710");
    expect(created?.isNew).toBe(true);
    expect(created?.plan.courses).toHaveLength(2);
    expect(created?.plan.courses.map((course) => keyId(course.key))).toEqual(["CS 4973", "CS 4973"]);
    expect(created?.plan.courses.every((course) => course.pinnedCRN == null)).toBe(true);

    const back = newDegreePlanDraft("Back", null, plans, () => ({ title: "Directed Study", credits: 4 }));
    const rows = back.terms.flatMap((term) => term.courses);
    expect(rows.map((course) => course.label)).toEqual(["CS 4973", "CS 4973"]);
    expect(rows.every((course) => !course.crn)).toBe(true);

    const again = scheduleForDegreePlan(plans, semester, "202710");
    expect(again?.isNew).toBe(false);
    expect(plans).toHaveLength(1);
  });

  it("gives each duplicated row its own warning note", () => {
    const plan = emptyPlan("Rows");
    const first = course("CS 4973", 4, "Seminar");
    const second = course("CS 4973", 4, "Seminar");
    plan.terms = [term("fall", "fall", 2026, [first, second])];
    const note = "Listed more than once in Fall 2026. Each copy still counts.";
    expect(duplicateRowNote(plan, first, "Fall 2026")).toBe(note);
    expect(duplicateRowNote(plan, second, "Fall 2026")).toBe(note);

    const mixed = emptyPlan("Mixed rows");
    const done = course("CS 4973", 4, "Seminar");
    const planned = course("CS 4973", 4, "Seminar");
    mixed.completed = [done];
    mixed.terms = [term("spring", "spring", 2027, [planned])];
    expect(duplicateRowNote(mixed, planned, "Spring 2027")).toBe("Already in your completed courses. Each copy still counts.");
    expect(duplicateRowNote(mixed, done)).toBe("Also planned in Spring 2027. Each copy still counts.");

    const across = emptyPlan("Across terms");
    const fallRow = course("CS 4973", 4, "Seminar");
    const springRow = course("CS 4973", 4, "Seminar");
    across.terms = [term("fall", "fall", 2026, [fallRow]), term("spring", "spring", 2027, [springRow])];
    expect(duplicateRowNote(across, fallRow, "Fall 2026")).toBe("Also planned in Spring 2027. Each copy still counts.");
    expect(duplicateRowNote(across, springRow, "Spring 2027")).toBe("Also planned in Fall 2026. Each copy still counts.");

    const doneTwice = emptyPlan("Completed twice");
    const a = course("CS 4973", 4, "Seminar");
    const b = course("CS 4973", 4, "Seminar");
    doneTwice.completed = [a, b];
    expect(duplicateRowNote(doneTwice, a)).toBe("Listed more than once in completed courses. Each copy still counts.");
    expect(duplicateRowNote(doneTwice, b)).toBe("Listed more than once in completed courses. Each copy still counts.");

    const differentCrn = emptyPlan("Different CRNs");
    differentCrn.terms = [
      term("fall", "fall", 2026, [
        { ...course("CS 4973", 4, "Seminar"), crn: "10001" },
        { ...course("CS 4973", 4, "Seminar"), crn: "10002" },
      ]),
    ];
    const [pinnedA, pinnedB] = differentCrn.terms[0]!.courses;
    expect(duplicateRowNote(differentCrn, pinnedA!, "Fall 2026")).toBeNull();
    expect(duplicateRowNote(differentCrn, pinnedB!, "Fall 2026")).toBeNull();

    const topical = emptyPlan("Topics");
    const t1 = course("CS 4973", 4, "Special Topics");
    const t2 = course("CS 4973", 4, "Special Topics");
    topical.terms = [term("fall", "fall", 2026, [t1, t2])];
    expect(duplicateRowNote(topical, t1, "Fall 2026")).toBeNull();
    expect(duplicateRowNote(topical, t2, "Fall 2026")).toBeNull();

    const plain = emptyPlan("Plain");
    const solo = course("CS 3000", 4, "Algorithms and Data");
    plain.terms = [term("fall", "fall", 2026, [solo])];
    expect(duplicateRowNote(plain, solo, "Fall 2026")).toBeNull();
  });

  it("keeps the catalog title on a second copy so the topic exemption still works", () => {
    const topics = () => ({ title: "Special Topics in Computer Science", credits: 4 });
    const first = planCourseFromDraft("CS 4973", topics);
    const second = planCourseFromDraft("CS 4973", topics);
    expect(first.title).toBe("Special Topics in Computer Science");
    expect(second.title).toBe("Special Topics in Computer Science");
    const plan = emptyPlan("From draft");
    plan.terms = [term("fall", "fall", 2026, [first, second])];
    expect(duplicateKeys(plan)).toEqual(new Set());
    expect(duplicateRowNote(plan, second, "Fall 2026")).toBeNull();

    const unlisted = planCourseFromDraft("CS 4973", () => null);
    const unlisted2 = planCourseFromDraft("CS 4973", () => null);
    expect(unlisted.title).toBe("CS 4973");
    expect(unlisted2.title).toBe("CS 4973");
    const fallbackPlan = emptyPlan("Fallback");
    fallbackPlan.terms = [term("fall", "fall", 2026, [unlisted, unlisted2])];
    expect(duplicateKeys(fallbackPlan)).toEqual(new Set(["CS 4973"]));
    expect(duplicateRowNote(fallbackPlan, unlisted2, "Fall 2026")).toBe("Listed more than once in Fall 2026. Each copy still counts.");
  });

  it("removes only the one row that was removed", () => {
    const plan = emptyPlan("Remove one");
    const first = course("CS 4973", 4, "Seminar");
    const second = course("CS 4973", 4, "Seminar");
    plan.terms = [term("fall", "fall", 2026, [first, second])];
    const after = removePlanCourseRow(plan, first.id);
    expect(after.terms[0]!.courses.map((course) => course.id)).toEqual([second.id]);
    expect(duplicateKeys(after)).toEqual(new Set());
    expect(plan.terms[0]!.courses).toHaveLength(2);

    const completedPlan = emptyPlan("Remove completed row");
    const doneA = course("CS 4973", 4, "Seminar");
    const doneB = course("CS 4973", 4, "Seminar");
    completedPlan.completed = [doneA, doneB];
    const afterDone = removePlanCourseRow(completedPlan, doneB.id);
    expect(afterDone.completed.map((course) => course.id)).toEqual([doneA.id]);
    expect(duplicateKeys(afterDone)).toEqual(new Set());
  });

  it("moves one duplicate row and leaves the other", () => {
    const plan = emptyPlan("Move");
    const first = course("CS 4973", 4, "Directed Study");
    const second = course("CS 4973", 4, "Directed Study");
    plan.terms = [term("fall", "fall", 2026, [first, second]), term("spring", "spring", 2027, [])];
    applyReorderSuggestion(
      {
        id: "move-one",
        moves: [{ course: first.key!, from: "fall", to: "spring", entryID: first.id }],
        title: "Move one CS 4973",
        reasons: [],
        addsSemester: null,
      },
      plan,
    );
    expect(plan.terms[0]!.courses.map((course) => course.id)).toEqual([second.id]);
    expect(plan.terms[1]!.courses.map((course) => course.id)).toEqual([first.id]);
  });
});
