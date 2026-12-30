/**
 * A picked section stays that CRN. Special topics share a course number, so two
 * entries are allowed only when each was chosen by hand and the CRNs differ.
 */

import { describe, expect, it } from "vitest";
import { CatalogIndex } from "@/lib/catalog-index";
import { runDegreeAudit } from "@/lib/degree/audit";
import { course as degreeCourse, emptyPlan, term } from "@/lib/degree/swift-fixtures";
import { duplicateKeys, entriesCountSeparately, prerequisiteStatus, termCreditTotal } from "@/lib/degree-logic";
import { courseAttributes } from "@/lib/degree/nupath";
import { applyReorderSuggestion } from "@/lib/degree/reordering";
import { CourseEquivalences } from "@/lib/equivalences";
import type { CourseKey, CourseSection, Requisite } from "@/lib/models";
import { Day, keyId, parseCourseKey } from "@/lib/models";
import type { ProgramRequirements } from "@/lib/requirements";
import { analyzeBlockers, applyRelaxation, courseInputsFor, generateSchedules, makeCoursesOptional, reviveBlockerAnalysis, suggestRelaxations } from "@/lib/schedule/generator";
import { emptyPreferences } from "@/lib/preferences";
import { explainGeneration, ScheduleNoResultsText } from "@/lib/schedule/no-results";
import {
  applyCourseMoves,
  applyGeneratedCRNs,
  canPlacePlanCourse,
  ensureManualPins,
  mergeRefreshedSections,
  placePlanCourse,
  sectionIdentity,
  pinSectionOnPlan,
  removePlanEntry,
  selectSectionOnPlan,
} from "@/lib/schedule/pins";
import { PlanDataStore, removePlanCourse, ResolvedPlan } from "@/lib/schedule/plan-edits";
import { previewScheduleMove, reorderOption } from "@/lib/semester-moves";
import { course, generate, section } from "@/lib/schedule/swift-fixtures";
import { emptyPlanFilters, mergeUserData, newId, type PlanCourse, type SchedulePlan } from "@/lib/user";

function schedule(courses: PlanCourse[], selected: string[] = []): SchedulePlan {
  const now = 0;
  return {
    id: newId(),
    name: "Plan",
    termCode: "202710",
    courses,
    selectedCRNs: selected,
    filters: emptyPlanFilters(),
    preferences: null,
    favoriteCombinations: [],
    isPrimary: true,
    createdAt: now,
    updatedAt: now,
    manualPinsMigrated: true,
  };
}

function entry(subject: string, number: string, pinnedCRN?: string): PlanCourse {
  return { key: { subject, number }, isRequired: true, excludedCRNs: [], colorIndex: 0, ...(pinnedCRN ? { pinnedCRN } : {}) };
}

const topics = [
  section("111", "CS", "5976", [1], 10, 11, { seats: 1 }),
  section("222", "CS", "5976", [2], 10, 11, { seats: 30 }),
  section("333", "CS", "5976", [3], 10, 11, { seats: 30 }),
];

function topicsIndex(sections: CourseSection[] = topics) {
  const catalogCourses = [
    {
      subject: "CS",
      number: "5976",
      title: "Special Topics",
      description: "",
      minCredits: 4,
      maxCredits: 4,
      attributes: [],
      prereqs: null,
      coreqs: null,
      postreqs: [],
      specialTopics: true,
      detailsLoaded: true,
    },
  ];
  return CatalogIndex.build({
    version: 1,
    term: { code: "202710", bannerDescription: "Fall 2026" },
    generatedAt: 0,
    sectionsUpdatedAt: 0,
    courses: catalogCourses,
    sections,
    subjects: [],
    attributes: [],
    campuses: [],
  });
}

function generateWeek(plan: SchedulePlan, index: CatalogIndex) {
  const sectionByCrn = (crn: string) => index.sectionByCRN(crn);
  const migrated = ensureManualPins(plan, sectionByCrn);
  const inputs = courseInputsFor(migrated.courses, {
    course: (key) => index.course(key),
    sectionsFor: (key) => index.sectionsOf(key),
    sectionByCrn,
  });
  const week = structuredClone(generateSchedules(inputs, migrated.filters).schedules[0]!);
  expect(week.rowIndices).toHaveLength(week.crns.length);
  const applied = applyGeneratedCRNs(migrated, week.crns, sectionByCrn, week.rowIndices);
  expect(applied.selectedCRNs).toEqual(week.crns);
  return new ResolvedPlan(applied, index);
}

describe("CRN pins", () => {
  it("identifies a section by term and CRN", () => {
    expect(sectionIdentity("202710", "111")).toBe("202710:111");
    expect(sectionIdentity("202710", "111")).not.toBe(sectionIdentity("202730", "111"));
    expect(sectionIdentity("202710", "111")).not.toBe(sectionIdentity("202710", "222"));
  });

  it("generation never replaces a pinned section with another of the same number", () => {
    const pinned = { ...course("CS", "5976", topics), pinnedCRN: "111" };
    const result = generate([pinned]);
    expect(result.schedules.map((item) => item.crns)).toEqual([["111"]]);
    const inputs = courseInputsFor([entry("CS", "5976", "111")], {
      course: () => null,
      sectionsFor: () => topics,
    });
    expect(inputs[0]!.sections.map((item) => item.crn)).toEqual(["111"]);
    expect(generateSchedules(inputs, { freeDays: 0, includeHonors: true, includeOnline: true, hideFullSections: false, minSeats: 0 }).schedules[0]?.crns).toEqual(["111"]);
  });

  it("a mismatched generated section cannot replace a row lock or select the omitted pin", () => {
    const plan = schedule([entry("CS", "5976", "111"), entry("MATH", "2331")], ["111"]);
    const next = applyGeneratedCRNs(plan, ["333", "B2"], (crn) => {
      if (crn === "333") return { subject: "CS", number: "5976" };
      if (crn === "B2") return { subject: "MATH", number: "2331" };
      return null;
    });
    expect(next.courses[0]!.pinnedCRN).toBe("111");
    expect(next.selectedCRNs).toEqual(["B2"]);
  });

  it("normalizes selections before checking sibling pins and treats a blank selection as clear", () => {
    const index = topicsIndex();
    const open = entry("CS", "5976");
    const selected = selectSectionOnPlan(schedule([open]), 0, " 111 ", index);
    expect(selected.courses[0]!.pinnedCRN).toBe("111");
    expect(selected.selectedCRNs).toEqual(["111"]);
    const cleared = selectSectionOnPlan(selected, 0, "   ", index);
    expect(cleared.courses[0]!.pinnedCRN).toBeUndefined();
    expect(cleared.selectedCRNs).toEqual([]);
    const siblings = placePlanCourse(selected, open.key, "222");
    expect(selectSectionOnPlan(siblings, 0, " 222 ", index)).toBe(siblings);
    expect(selectSectionOnPlan(siblings, 0, "   ", index)).toBe(siblings);
  });

  it("normalizes a pin before filling an open row or restoring a selection and ignores blank pins", () => {
    const index = topicsIndex();
    const open = entry("CS", "5976");
    const plan = schedule([open]);
    expect(pinSectionOnPlan(plan, open.key, "   ", index)).toBe(plan);
    const pinned = pinSectionOnPlan(plan, open.key, " 111 ", index);
    expect(pinned.courses[0]!.pinnedCRN).toBe("111");
    expect(pinned.selectedCRNs).toEqual(["111"]);
    expect(pinSectionOnPlan({ ...pinned, selectedCRNs: [] }, open.key, " 111 ", index)).toEqual(pinned);
    expect(pinSectionOnPlan(pinned, open.key, " 111 ", index)).toBe(pinned);
  });

  it("auto-pick does not trade a pin for a section with more seats", () => {
    const result = generate([{ ...course("CS", "5976", topics), pinnedCRN: "111" }]);
    expect(result.schedules.every((item) => item.crns.length === 1 && item.crns[0] === "111")).toBe(true);
    const open = pinSectionOnPlan(schedule([entry("CS", "5976")]), { subject: "CS", number: "5976" }, "222", topicsIndex());
    expect(open.courses).toHaveLength(1);
    expect(open.courses[0]!.pinnedCRN).toBe("222");
    const second = pinSectionOnPlan(open, { subject: "CS", number: "5976" }, "111", topicsIndex());
    expect(second.courses.map((item) => item.pinnedCRN)).toEqual(["222", "111"]);
  });

  it("conflict resolution does not swap the pin for a free section of the same course", () => {
    const math = course("MATH", "2331", [section("M1", "MATH", "2331", [1], 10, 11)]);
    const open = generate([course("CS", "5976", topics), math]);
    expect(open.schedules.some((item) => item.crns.includes("333") && item.crns.includes("M1"))).toBe(true);
    const pinned = generate([{ ...course("CS", "5976", topics), pinnedCRN: "111" }, math]);
    expect(pinned.totalFound).toBe(0);
    expect(pinned.schedules.some((item) => item.crns.includes("333") || item.crns.includes("222"))).toBe(false);
  });

  it("keeps a missing pinned CRN locked and reports it unavailable", () => {
    const inputs = courseInputsFor([entry("CS", "5976", "999")], {
      course: () => null,
      sectionsFor: () => topics,
      sectionByCrn: () => null,
    });
    expect(inputs[0]!.pinnedCRN).toBe("999");
    expect(inputs[0]!.sections).toEqual([]);
    const filters = { freeDays: 0, includeHonors: true, includeOnline: true, hideFullSections: false, minSeats: 0 };
    const result = generateSchedules(inputs, filters);
    expect(result.totalFound).toBe(0);
    expect(result.diagnostics.courses[0]?.unavailableCRN).toBe("999");
    expect(ScheduleNoResultsText.reasons(result.diagnostics, "Fall 2026")).toEqual([{
      symbol: "lock",
      title: "CS 5976 is unavailable",
      detail: "CRN 999 is unavailable for CS 5976 in Fall 2026. Another section was not substituted.",
    }]);

    const other = course("B", "2", [section("555", "B", "2", [2], 9, 10)]);
    const blockers = analyzeBlockers([...inputs, other], filters);
    expect(blockers.unschedulable).toEqual([{ ...inputs[0]!.key, rowIndex: 0, pinnedCRN: "999" }]);
    expect(blockers.notOffered).toEqual([]);
    expect(ScheduleNoResultsText.detail(blockers.options[0]!, blockers, "Fall 2026"))
      .toBe("1 schedule · CS 5976's chosen section is unavailable");

    const leaked = generate([{ ...course("CS", "5976", topics), pinnedCRN: "999" }]);
    expect(leaked.totalFound).toBe(0);
    expect(leaked.schedules.some((item) => item.crns.some((crn) => crn === "111" || crn === "222" || crn === "333"))).toBe(false);
    expect(leaked.diagnostics.courses[0]?.unavailableCRN).toBe("999");
  });

  it("filters only the pinned candidate and explains every hard rejection in Swift order", () => {
    const pinned = { ...course("CS", "5976", topics, { excludedCRNs: ["111"] }), pinnedCRN: " 111 " };
    const result = generate([pinned], { ...emptyPreferences(), daysOff: Day.monday, daysOffStrength: "required" },
      { ...emptyPlanFilters(), minSeats: 2 });
    expect(result.schedules).toEqual([]);
    expect(result.diagnostics.courses[0]).toMatchObject({
      totalSections: 1, remainingSections: 0, rejections: { excludedByUser: 1, seats: 1, prefDayOff: 1 },
    });
    expect(ScheduleNoResultsText.reasons(result.diagnostics, "Fall 2026")[0]).toMatchObject({
      title: "No CS 5976 sections left",
      detail: "Its only section is skipped by you, is full or low on seats, and meets on a day you want off.",
    });
  });

  it("trims pins, treats blanks as unpinned and rejects a CRN reassigned to another course", () => {
    const index = {
      course: () => null,
      sectionsFor: () => topics,
      sectionByCrn: (crn: string) => crn === "111" ? section("111", "B", "2", [2], 10, 11) : null,
    };
    const [missing, blank] = courseInputsFor([entry("CS", "5976", " 111 "), entry("CS", "5976", " ")], index);
    expect(missing).toMatchObject({ pinnedCRN: "111", sections: [] });
    expect(blank).toMatchObject({ pinnedCRN: null, sections: topics });
    expect(ScheduleNoResultsText.reasons(generate([missing!]).diagnostics, "Fall 2026")[0]?.detail)
      .toBe("CRN 111 is unavailable for CS 5976 in Fall 2026. Another section was not substituted.");
    const optional = generate([{ ...missing!, isRequired: false }]);
    expect(ScheduleNoResultsText.reasons(optional.diagnostics, "Fall 2026")).toEqual([]);
  });

  it("lets the new course use a CRN still pinned by an unavailable optional row", () => {
    const reassigned = section("111", "B", "2", [2], 10, 11);
    const inputs = courseInputsFor([{ ...entry("A", "1", "111"), isRequired: false }, entry("B", "2")], {
      course: () => null,
      sectionsFor: (key) => key.subject === "B" ? [reassigned] : [],
      sectionByCrn: () => reassigned,
    });
    const result = generate(inputs);
    expect(result.diagnostics.courses[0]?.unavailableCRN).toBe("111");
    expect(result.diagnostics.courses[1]).toMatchObject({ totalSections: 1, remainingSections: 1 });
    expect(result.schedules.map((item) => item.crns)).toEqual([["111"]]);
  });

  it("counts only unreserved candidates for an unpinned sibling", () => {
    const result = generate([
      { ...course("CS", "5976", topics), pinnedCRN: " 111 " },
      course("CS", "5976", topics),
    ]);
    expect(result.diagnostics.courses[1]).toMatchObject({ totalSections: 2, remainingSections: 2 });
    expect(result.schedules.map((item) => item.crns)).toEqual([["111", "222"], ["111", "333"]]);
  });

  it.each([0, 1])("explains the only section reserved by the sibling of open row %i", (open) => {
    const rows = [0, 1].map((i) => entry("CS", "5976", i === open ? undefined : "111"));
    const inputs = courseInputsFor(rows, { course: () => null, sectionsFor: () => [topics[0]!] });
    const result = generate(inputs);
    const title = "The only CS 5976 section (CRN 111) is pinned to another row";
    expect(explainGeneration(result, "Fall")).toBe(title + ". Make the open row optional or remove it.");
    const blockers = reviveBlockerAnalysis(structuredClone(analyzeBlockers(inputs, emptyPlanFilters())));
    expect(blockers.notOffered).toEqual([]);
    expect(blockers.reserved.map((key) => key.rowIndex)).toEqual([open]);
    expect(blockers.options).toHaveLength(1);
    expect(blockers.options[0]!.courses.map((key) => key.rowIndex)).toEqual([open]);
    expect(ScheduleNoResultsText.detail(blockers.options[0]!, blockers, "Fall")).toBe("1 schedule · " + title);
  });

  it("keeps reservations and filtered pins separate in a combined suggestion", () => {
    const rows = [entry("CS", "5976", "111"), entry("CS", "5976"), entry("CS", "5976", "222")];
    const inputs = courseInputsFor(rows, { course: () => null, sectionsFor: () => topics.slice(0, 2) });
    const blockers = reviveBlockerAnalysis(structuredClone(analyzeBlockers(inputs, { ...emptyPlanFilters(), minSeats: 2 })));
    expect(blockers.filteredOut.map((key) => key.rowIndex)).toEqual([0]);
    expect(blockers.reserved.map((key) => key.rowIndex)).toEqual([1]);
    expect(ScheduleNoResultsText.detail(blockers.options[0]!, blockers, "Fall"))
      .toBe("1 schedule · your rules exclude CRN 111 · All 2 CS 5976 sections are pinned to other rows");
  });

  it("does not copy a filtered open row's reason onto a second open row", () => {
    const inputs = [
      course("CS", "5976", [topics[0]!], { excludedCRNs: ["111"] }),
      course("CS", "5976", [topics[0]!]),
      course("B", "2", [section("333", "B", "2", [1], 10, 11)]),
    ];
    const blockers = reviveBlockerAnalysis(structuredClone(analyzeBlockers(inputs, emptyPlanFilters())));
    const both = blockers.options.find((option) => option.courses.every((key) => key.subject === "CS"))!;
    expect(both.courses.map((key) => key.rowIndex)).toEqual([0, 1]);
    expect(ScheduleNoResultsText.detail(both, blockers, "Fall")).toBe("1 schedule · your rules rule out every CS 5976 section");
  });

  it("makes only the probed topic optional after a worker round trip", () => {
    const plan = schedule([entry("CS", "5976", "222"), entry("CS", "5976", "111")]);
    plan.filters.minSeats = 2;
    const inputs = courseInputsFor(plan.courses, { course: () => null, sectionsFor: () => topics });
    const blockers = reviveBlockerAnalysis(structuredClone(analyzeBlockers(inputs, plan.filters)));
    const option = blockers.options[0]!;
    expect(ScheduleNoResultsText.list(option.courses)).toBe("CS 5976 (CRN 111)");
    expect(ScheduleNoResultsText.detail(option, blockers, "Fall 2026")).toBe("1 schedule · your rules exclude CRN 111");

    const stale = structuredClone(plan);
    stale.courses.reverse();
    makeCoursesOptional(option.courses, stale.courses);
    expect(stale.courses.every((row) => row.isRequired)).toBe(true);

    const suggestion = suggestRelaxations(inputs, plan.filters).find((item) => item.relaxation.kind === "makeOptional")!;
    const relaxed = structuredClone(plan);
    applyRelaxation(suggestion.relaxation, relaxed);
    makeCoursesOptional(option.courses, plan.courses);
    expect(plan.courses.map((row) => row.isRequired)).toEqual([true, false]);
    expect(relaxed.courses).toEqual(plan.courses);
    expect(generateWeek(plan, topicsIndex()).plan.selectedCRNs).toEqual(["222"]);
  });

  it("distinguishes alternative blockers for two clashing pins on one course", () => {
    const sections = [topics[0]!, section("222", "CS", "5976", [1], 10, 11)];
    const rows = [entry("CS", "5976", "111"), entry("CS", "5976", "222")];
    const inputs = courseInputsFor(rows, { course: () => null, sectionsFor: () => sections });
    const blockers = reviveBlockerAnalysis(structuredClone(analyzeBlockers(inputs, emptyPlanFilters())));
    const { options } = blockers;
    expect(new Set(options.map((option) => option.id)).size).toBe(2);
    expect(options.map((option) => option.courses[0]?.pinnedCRN)).toEqual(["111", "222"]);
    expect(options.map((option) => ScheduleNoResultsText.detail(option, blockers, "Fall"))).toEqual([
      "1 schedule · CS 5976 (CRN 111) overlaps CS 5976 (CRN 222)",
      "1 schedule · CS 5976 (CRN 222) overlaps CS 5976 (CRN 111)",
    ]);
  });

  it("catalog refresh keeps the pinned CRN when the payload only has other sections", () => {
    const previous = topics;
    const incoming = [section("222", "CS", "5976", [2], 10, 11, { seats: 4 }), section("333", "CS", "5976", [3], 10, 11)];
    const merged = mergeRefreshedSections(previous, incoming, ["111"]);
    expect(merged.map((item) => item.crn)).toEqual(["222", "333", "111"]);
    expect(merged.find((item) => item.crn === "222")!.seatsRemaining).toBe(4);
    const plan = schedule([entry("CS", "5976", "111")], ["111"]);
    expect(plan.courses[0]!.pinnedCRN).toBe("111");
  });

  it("reorganize moves one pinned topics entry and leaves the other CRN", () => {
    const plan = schedule(
      [entry("CS", "5976", "111"), entry("CS", "5976", "222"), entry("MATH", "2331", "M1")],
      ["111", "222", "M1"],
    );
    const next = applyCourseMoves(
      plan,
      [parseCourseKey("CS 5976")!],
      [],
      topicsIndex([...topics, section("M1", "MATH", "2331", [4], 9, 10)]),
      ["111"],
    );
    expect(next.courses.map((item) => item.pinnedCRN)).toEqual(["222", "M1"]);
    expect(next.selectedCRNs).toEqual(["222", "M1"]);

    const degree = emptyPlan("Topics");
    const first = { ...degreeCourse("CS 5976", 4, "Graphics"), crn: "111" };
    const second = { ...degreeCourse("CS 5976", 4, "Security"), crn: "222" };
    degree.terms = [term("fall", "fall", 2026, [second, first]), term("spring", "spring", 2027, [])];
    applyReorderSuggestion(
      {
        id: "move-one",
        moves: [{ course: first.key!, from: "fall", to: "spring", entryID: first.id, crn: "111" }],
        title: "Move CS 5976 (CRN 111) to Spring 2027",
        reasons: [],
        addsSemester: null,
      },
      degree,
    );
    expect(degree.terms[0]!.courses.map((item) => item.crn)).toEqual(["222"]);
    expect(degree.terms[1]!.courses.map((item) => item.crn)).toEqual(["111"]);
  });

  it("allows the same course number only when each entry has a different manual CRN", () => {
    const courses = [entry("CS", "5976")];
    expect(canPlacePlanCourse(courses, courses[0]!.key, null)).toBe(false);
    expect(canPlacePlanCourse([entry("CS", "5976", "111")], courses[0]!.key, "111")).toBe(false);
    expect(canPlacePlanCourse([entry("CS", "5976", "111")], courses[0]!.key, null)).toBe(false);
    expect(canPlacePlanCourse([entry("CS", "5976", "111")], courses[0]!.key, "222")).toBe(true);
    const placed = placePlanCourse(schedule([entry("CS", "5976", "111")], ["111"]), { subject: "CS", number: "5976" }, "222");
    expect(placed.courses.map((item) => item.pinnedCRN)).toEqual(["111", "222"]);
    const again = placePlanCourse(placed, { subject: "CS", number: "5976" }, "222");
    expect(again.courses).toHaveLength(2);
    const stored = schedule([entry("CS", "5976")], ["111", "222"]);
    delete stored.manualPinsMigrated;
    const legacy = ensureManualPins(stored, () => ({ subject: "CS", number: "5976" }));
    expect(legacy.courses.map((item) => item.pinnedCRN)).toEqual(["111", "222"]);
    expect(legacy.manualPinsMigrated).toBe(true);
  });

  it("does not merge two pinned topics during generation, and counts each toward credits, audit, prereqs, and NUpath", () => {
    const both = generate([
      { ...course("CS", "5976", topics, { credits: 4 }), pinnedCRN: "111" },
      { ...course("CS", "5976", topics, { credits: 4 }), pinnedCRN: "222" },
    ]);
    expect(both.totalFound).toBe(1);
    expect(both.schedules[0]!.crns).toEqual(["111", "222"]);
    const same = generate([
      { ...course("CS", "5976", topics), pinnedCRN: "111" },
      { ...course("CS", "5976", topics), pinnedCRN: "111" },
    ]);
    expect(same.totalFound).toBe(0);

    const repeated = emptyPlan("Repeated");
    const plain = [
      { ...degreeCourse("CS 5976", 4, "Directed Study"), crn: "111" },
      { ...degreeCourse("CS 5976", 4, "Directed Study"), crn: "222" },
    ];
    repeated.completed = plain;
    expect(termCreditTotal(plain)).toBe(8);
    expect(duplicateKeys(repeated)).toEqual(new Set());
    const collapsed = emptyPlan("Collapsed");
    collapsed.completed = [degreeCourse("CS 5976", 4, "Directed Study")];
    collapsed.terms = [term("fall", "fall", 2026, [degreeCourse("CS 5976", 4, "Directed Study")])];
    expect(duplicateKeys(collapsed)).toEqual(new Set(["CS 5976"]));
    const twice = emptyPlan("Same CRN");
    twice.completed = [{ ...degreeCourse("CS 5976", 4, "Topics in Graphics"), crn: "111" }];
    twice.terms = [term("fall", "fall", 2026, [{ ...degreeCourse("CS 5976", 4, "Topics in Security"), crn: "111" }])];
    expect(duplicateKeys(twice)).toEqual(new Set(["CS 5976"]));
    expect(entriesCountSeparately(plain[0]!, plain[1]!)).toBe(true);

    const requirements: ProgramRequirements = {
      year: { startYear: 2024 },
      program: { title: "Test", path: "undergraduate/test/" },
      sections: [{ id: "major", title: "Major", isConcentration: false, groups: [], notes: ["Complete the NUpath requirements."] }],
      fetchedAt: 0,
      courseTitles: {},
    };
    const counted = runDegreeAudit(repeated, requirements, CourseEquivalences.none(), courseAttributes({ "CS 5976": ["NCWI"] }));
    expect(counted.completedHours).toBe(8);
    const nupath = counted.noteChecks.find((check) => check.kind.type === "nupath");
    const writing = nupath?.items?.find((item) => item.id === "NCWI");
    expect(writing?.courses).toEqual(["CS 5976", "CS 5976 (2)"]);
    const once = runDegreeAudit(collapsed, requirements);
    expect(once.completedHours).toBe(4);

    const lookup = (_key: CourseKey, crn?: string | null): Requisite | null => (crn === "111" ? { s: "CS", n: "2500" } : null);
    const planned = emptyPlan("Prereqs");
    planned.terms = [term("fall", "fall", 2026, plain)];
    expect(prerequisiteStatus(plain[0]!.key!, 0, planned, null, lookup, CourseEquivalences.none(), "111")).toEqual({ kind: "missing", text: "CS 2500" });
    expect(prerequisiteStatus(plain[1]!.key!, 0, planned, null, lookup, CourseEquivalences.none(), "222")).toEqual({ kind: "met" });
    expect(keyId(plain[0]!.key!)).toBe(keyId(plain[1]!.key!));
  });
});

describe("resolved pins", () => {
  it.each([0, 1])("keeps the only section on required open row %i through application and reload", (required) => {
    const rows = [0, 1].map((i) => ({ ...entry("CS", "5976"), isRequired: i === required, credits: 4 }));
    const index = topicsIndex([topics[0]!]);
    const applied = generateWeek(schedule(rows), index);
    const saved = mergeUserData(JSON.parse(JSON.stringify({ plans: [applied.plan] }))).plans[0]!;
    const legacy = schedule(rows, ["111"]);
    for (const resolved of [applied, new ResolvedPlan(saved, index), new ResolvedPlan(legacy, index)]) {
      expect(resolved.entries[required]!.selected.map((item) => item.crn)).toEqual(["111"]);
      expect(resolved.entries[1 - required]!.selected).toEqual([]);
      expect(resolved.credits).toEqual({ min: 4, max: 4 });
      expect(resolved.coursesWithoutSection.every((row) => !row.planCourse.isRequired)).toBe(true);
    }
    expect(saved.courses.every((row) => !row.pinnedCRN)).toBe(true);
    const migrated = ensureManualPins({ ...legacy, manualPinsMigrated: false }, (crn) => index.sectionByCRN(crn));
    expect(migrated.courses[required]!.pinnedCRN).toBe("111");
  });

  it("preserves the picked optional row even when both open rows could take the same CRN", () => {
    const rows = [2, 4].map((credits) => ({ ...entry("CS", "5976"), isRequired: false, credits }));
    const index = topicsIndex([topics[0]!]);
    const plan = schedule(rows);
    const inputs = courseInputsFor(rows, { course: () => null, sectionsFor: () => [topics[0]!] });
    const weeks = structuredClone(generateSchedules(inputs, plan.filters).schedules);
    expect(weeks.map((week) => week.rowIndices)).toEqual([[1], [0]]);
    for (const week of weeks) {
      const picked = week.rowIndices![0]!;
      const applied = applyGeneratedCRNs(plan, week.crns, (crn) => index.sectionByCRN(crn), week.rowIndices);
      const reloaded = mergeUserData(JSON.parse(JSON.stringify({ plans: [applied] }))).plans[0]!;
      const resolved = new ResolvedPlan(reloaded, index);
      expect(resolved.entries[picked]!.selected).toEqual([topics[0]]);
      expect(resolved.credits.min).toBe(rows[picked]!.credits);
    }
  });

  it("matches eligible rows with different exclusions and rejects a stale indexed week", () => {
    const rows = [entry("CS", "5976"), { ...entry("CS", "5976"), excludedCRNs: ["222"] }];
    const index = topicsIndex(topics.slice(0, 2));
    const legacy = schedule(rows, ["111", "222"]);
    for (const resolved of [generateWeek(legacy, index), new ResolvedPlan(legacy, index)]) {
      expect(resolved.entries.map((row) => row.selected[0]?.crn)).toEqual(["222", "111"]);
    }
    const lookup = (crn: string) => index.sectionByCRN(crn);
    expect(applyGeneratedCRNs(legacy, ["111", "222"], lookup, [0, 1])).toBe(legacy);
    expect(applyGeneratedCRNs(legacy, ["111"], lookup, [1])).toBe(legacy);
    expect(applyGeneratedCRNs(legacy, ["999"], lookup)).toBe(legacy);
  });

  it("keeps an optional full pin locked but off the generated calendar", () => {
    const full = section("111", "CS", "5976", [1], 10, 11, { seats: 0 });
    const index = topicsIndex([full, topics[1]!]);
    const plan = schedule([
      { ...entry("CS", "5976", "111"), isRequired: false },
      entry("CS", "5976", "222"),
    ], ["111", "222"]);
    plan.filters.hideFullSections = true;
    const resolved = generateWeek(plan, index);
    expect(resolved.plan.courses).toEqual(plan.courses);
    expect(resolved.plan.selectedCRNs).toEqual(["222"]);
    expect(resolved.selectedSections.map((item) => item.crn)).toEqual(["222"]);
    expect(resolved.fullSections).toEqual([]);
    expect(resolved.credits).toEqual({ min: 4, max: 4 });
    const restored = pinSectionOnPlan(resolved.plan, full, "111", index);
    expect(restored.selectedCRNs).toEqual(["222", "111"]);
    expect(restored.courses).toHaveLength(2);
  });

  it.each([
    { raw: " 111 ", pin: "111", expected: "111" },
    { raw: "  ", pin: undefined, expected: "222" },
  ])("normalizes a saved pin '$raw' and selections before generation and calendar resolution", ({ raw, pin, expected }) => {
    const saved = schedule([entry("CS", "5976", raw)], [" 111 ", " ", "111"]);
    if (!pin) saved.filters.minSeats = 2;
    const plan = mergeUserData({ plans: [saved] }).plans[0]!;
    expect(plan.courses[0]?.pinnedCRN).toBe(pin);
    expect(plan.selectedCRNs).toEqual(["111"]);
    const index = topicsIndex(topics.slice(0, 2));
    const resolved = generateWeek(plan, index);
    expect(resolved.plan.courses[0]?.pinnedCRN).toBe(pin);
    expect(resolved.selectedSections.map((item) => item.crn)).toEqual([expected]);
    expect(resolved.unlistedCRNs).toEqual([]);
  });

  it("resolves a reassigned CRN only on its current course", () => {
    const plan = schedule([{ ...entry("A", "1", "111"), isRequired: false }, entry("CS", "5976")]);
    const resolved = generateWeek(plan, topicsIndex([topics[0]!]));
    expect(resolved.entries.map((item) => item.selected.map((section) => section.crn))).toEqual([[], ["111"]]);
  });

  it.each([
    { migrated: false, hasOwner: false },
    { migrated: false, hasOwner: true },
    { migrated: true, hasOwner: false },
    { migrated: true, hasOwner: true },
  ])("edits a reassigned pin before searching (migrated: $migrated, owner: $hasOwner)", ({ migrated, hasOwner }) => {
    const index = topicsIndex([
      section("111", "B", "2", [1], 10, 11),
      section("222", "C", "3", [2], 10, 11),
      section("333", "A", "1", [3], 10, 11),
    ]);
    const old = entry("A", "1", "111");
    const rows = [old, entry("C", "3", "222")];
    if (hasOwner) rows.push(entry("B", "2"));
    const plan = schedule(rows, ["111", "222"]);
    plan.manualPinsMigrated = migrated;
    plan.favoriteCombinations = [["111", "222"], ["222"]];
    const option = reorderOption({
      id: "move", title: "Move A 1", reasons: [], addsSemester: null,
      moves: [{ course: old.key, from: "fall", to: "spring", crn: "111" }],
    }, "fall");
    const removed = removePlanEntry(plan, 0, index);
    const preview = previewScheduleMove(plan, option, index);
    expect(preview.next).toEqual(removed);
    expect(preview.warnings).toEqual([hasOwner
      ? "CRN 111 now belongs to B 2. Its selection and favorites stay unchanged."
      : "CRN 111 now belongs to B 2. It will be removed from the selected sections."]);
    for (const next of [removed, selectSectionOnPlan(plan, 0, "", index), selectSectionOnPlan(plan, 0, "333", index)]) {
      expect(next.selectedCRNs.includes("111")).toBe(hasOwner);
      expect(next.selectedCRNs).toContain("222");
      if (hasOwner) expect(next.favoriteCombinations).toEqual(plan.favoriteCombinations);
      const saved = mergeUserData(JSON.parse(JSON.stringify({ plans: [next] }))).plans[0]!;
      const resolved = generateWeek(saved, index);
      expect(resolved.plan.courses.map((row) => keyId(row.key))).toEqual(next.courses.map((row) => keyId(row.key)));
      expect(resolved.plan.selectedCRNs.includes("111")).toBe(hasOwner);
    }
    expect(selectSectionOnPlan(plan, 0, "333", index).selectedCRNs).toContain("333");
  });

  it("keeps the new owner's applied CRN and favorites when editing or moving an unavailable pin", () => {
    const old = { ...entry("A", "1", "111"), isRequired: false };
    const index = topicsIndex([topics[0]!, section("444", "A", "1", [2], 10, 11)]);
    const { plan } = generateWeek(schedule([old, entry("CS", "5976")]), index);
    plan.favoriteCombinations = [["111"], ["111", "222"], ["333"]];
    const option = reorderOption({
      id: "move", title: "Move A 1 to Spring 2027", reasons: [], addsSemester: null,
      moves: [{ course: old.key, from: "fall", to: "spring", crn: "111" }],
    }, "fall");
    const preview = previewScheduleMove(plan, option, index);
    expect(preview.warnings).toEqual(["CRN 111 now belongs to CS 5976. Its selection and favorites stay unchanged."]);
    const removed = removePlanEntry(plan, 0, index);
    expect(preview.next).toEqual(removed);
    expect(removed.courses.map((row) => keyId(row.key))).toEqual(["CS 5976"]);
    const changed = selectSectionOnPlan(plan, 0, "444", index);
    const unlocked = selectSectionOnPlan(plan, 0, "", index);
    expect(changed.selectedCRNs).toEqual(["111", "444"]);
    expect(unlocked.courses[0]?.pinnedCRN).toBeUndefined();
    const store = new PlanDataStore();
    const copy = structuredClone(plan);
    store.plans.push(copy);
    const undo = removePlanCourse(new ResolvedPlan(copy, index).entries[0]!, copy, index, store);
    expect(undo.selectedCRNs).toEqual([]);
    expect(undo.favoriteCombinations).toEqual([]);
    for (const next of [removed, changed, unlocked, preview.next, copy]) {
      const saved = mergeUserData(JSON.parse(JSON.stringify({ plans: [next] }))).plans[0]!;
      expect(saved.favoriteCombinations).toEqual(plan.favoriteCombinations);
      expect(new ResolvedPlan(saved, index).entryFor(topics[0]!)?.selected).toEqual([topics[0]]);
    }
    const withoutOwner = removePlanEntry(plan, 1, index);
    expect(withoutOwner.selectedCRNs).toEqual([]);
    expect(withoutOwner.favoriteCombinations).toEqual([["333"]]);
  });

  it("keeps a selected open sibling on removal and a section change", () => {
    const index = topicsIndex(topics.slice(0, 2));
    const plan = generateWeek(schedule([entry("CS", "5976"), entry("CS", "5976")]), index).plan;
    const sibling = plan.courses[1]!.generatedCRN!;
    plan.favoriteCombinations = [[sibling]];
    expect(removePlanEntry(plan, 0, index)).toMatchObject({ selectedCRNs: [sibling], favoriteCombinations: [[sibling]] });
    expect(selectSectionOnPlan(plan, 0, "333", topicsIndex()).selectedCRNs).toEqual([sibling, "333"]);
  });

  it("shows each generated section once for repeated unpinned degree rows", () => {
    const plan = schedule([entry("CS", "5976"), entry("CS", "5976")]);
    const resolved = generateWeek(plan, topicsIndex(topics.slice(0, 2)));
    expect(resolved.entries.map((item) => item.selected.length)).toEqual([1, 1]);
    expect(resolved.selectedSections.map((item) => item.crn).sort()).toEqual(["111", "222"]);
  });

  it("attaches each selected CRN to its own entry", () => {
    const plan = schedule([entry("CS", "5976", "111"), entry("CS", "5976", "222")], ["111", "222"]);
    const index = topicsIndex();
    const resolved = new ResolvedPlan(plan, index);
    expect(resolved.entries.map((item) => item.selected.map((section) => section.crn))).toEqual([["111"], ["222"]]);
    expect(resolved.credits).toEqual({ min: 8, max: 8 });
  });
});
