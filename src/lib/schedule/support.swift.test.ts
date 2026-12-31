import { describe, expect, it, vi } from "vitest";
import { blocksFromSections } from "@/components/bits";
import { CatalogIndex } from "@/lib/catalog-index";
import { loadBundledCatalog } from "@/lib/catalog-store";
import { sectionsToICS } from "@/lib/ics";
import type { Course, CourseKey, CourseSection, Term, TermCatalog } from "@/lib/models";
import { COURSE_PALETTE, Day, creditsLabel, keyId, parseCourseKey, scheduleSummary, withAsciiHyphens } from "@/lib/models";
import { emptyPreferences, schedulePreferencesContext, type SchedulePreferences } from "@/lib/preferences";
import type { DegreePlan, DegreePlanCourse, DegreePlanTerm } from "@/lib/requirements";
import { registrationText, scheduleImage, shareImage } from "@/lib/schedule/export";
import { GeneratedSchedule, courseInputsFor, generateSchedules } from "@/lib/schedule/generator";
import { ScheduleNoResultsText, analyzeEmptyResult } from "@/lib/schedule/no-results";
import { applyCourseMoves, applyGeneratedCRNs, ensureManualPins, pinSectionOnPlan, removePlanEntry, selectSectionOnPlan } from "@/lib/schedule/pins";
import {
  PlanDataStore,
  ResolvedPlan,
  addAutofill,
  addDismissal,
  applyPlanEdit,
  autofillSourceName,
  autofillSuggestions,
  blockedTimeListDetail,
  courseCountLabel,
  dismissalKey,
  isAutofillDismissed,
  makePlanCoursesOptional,
  parseDroppedCourses,
  removePlanCourse,
  removeStaleCRNs,
  reorderSemester,
  restorePlanCourse,
  scheduleCarouselLayout,
  scheduleClockDate,
  scheduleClockMinutes,
  scheduleNotices,
  undoAutofill,
} from "@/lib/schedule/plan-edits";
import { blockedTime, section } from "@/lib/schedule/swift-fixtures";
import { defaultPreferences, emptyPlanFilters, newId, type SchedulePlan } from "@/lib/user";

function catalogCourse(subject: string, number: string, credits = 4): Course {
  return {
    subject,
    number,
    title: `${subject} ${number}`,
    description: "",
    minCredits: credits,
    maxCredits: credits,
    attributes: [],
    prereqs: null,
    coreqs: null,
    postreqs: [],
    specialTopics: false,
    detailsLoaded: true,
  };
}

function indexOf(courses: Course[], sections: CourseSection[]): CatalogIndex {
  const catalog: TermCatalog = {
    version: 1,
    term: { code: "202710", bannerDescription: "Fall 2026 Semester" },
    generatedAt: 0,
    sectionsUpdatedAt: 0,
    courses,
    sections,
    subjects: [],
    attributes: [],
    campuses: [],
  };
  return CatalogIndex.build(catalog);
}

function plan(codes: string[], selected: string[] = []): SchedulePlan {
  const now = Date.now();
  return {
    id: newId(),
    name: "Plan A",
    termCode: "202710",
    courses: codes.map((code, offset) => {
      const key = parseCourseKey(code)!;
      return { key, isRequired: true, excludedCRNs: [], colorIndex: offset };
    }),
    selectedCRNs: selected,
    filters: emptyPlanFilters(),
    preferences: null,
    favoriteCombinations: [],
    isPrimary: true,
    createdAt: now,
    updatedAt: now,
  };
}

function clashingIndex(): CatalogIndex {
  return indexOf(
    [catalogCourse("CS", "3000"), catalogCourse("MATH", "2331"), catalogCourse("ENGW", "1111")],
    [
      section("A1", "CS", "3000", [1, 3], 10, 11.5),
      section("B1", "MATH", "2331", [1], 11, 12, { seats: 0, waitlist: 5 }),
      section("C1", "ENGW", "1111", [2, 4], 13, 14.5),
    ],
  );
}

function lookup(index: CatalogIndex) {
  return {
    course: (key: CourseKey) => index.course(key) ?? null,
    sectionsFor: (key: CourseKey) => index.sectionsOf(key),
    sectionByCrn: (crn: string) => index.sectionByCRN(crn) ?? null,
  };
}

function degreeCourse(code: string, title: string): DegreePlanCourse {
  return { id: code, key: parseCourseKey(code), label: code, title, credits: 4 };
}

describe("ScheduleSupportTests", () => {
  it("warningsListWhatNeedsAttention", () => {
    const index = clashingIndex();
    const resolved = new ResolvedPlan(plan(["CS 3000", "MATH 2331", "ENGW 1111"], ["A1", "B1"]), index);
    expect(resolved.warnings.map((item) => item.text)).toEqual(["1 conflict", "1 full section", "1 course needs a section"]);
    expect(resolved.warnings[0]?.severity).toBe("error");
    expect(resolved.warnings.at(-1)?.severity).toBe("neutral");
    expect(new ResolvedPlan(plan(["CS 3000"]), null).warnings).toEqual([]);
  });

  it("noticesExplainConflictsAndFullSections", () => {
    const index = clashingIndex();
    const resolved = new ResolvedPlan(plan(["CS 3000", "MATH 2331"], ["A1", "B1"]), index);
    const notices = scheduleNotices(resolved, "Fall 2026", false);
    expect(notices.map((item) => item.id)).toEqual(["conflicts", "full"]);
    expect(notices[0]?.severity).toBe("error");
    expect(notices[0]?.title).toBe("1 time conflict");
    expect(notices[0]?.lines[0]?.includes("CS 3000 overlaps MATH 2331")).toBe(true);
    expect(notices[1]?.lines).toEqual(["MATH 2331 Lecture 01 is full \u00b7 Waitlist 0/5"]);
    expect(notices.every((item) => item.fix == null)).toBe(true);
  });

  it("fullNoticeNamesTheQueueOnlyWhenThereIsOne", () => {
    const base = section("B1", "MATH", "2331", [1], 11, 12, { seats: 0 });
    const fullLine = (over: Partial<CourseSection>) => {
      const index = indexOf([catalogCourse("MATH", "2331")], [{ ...base, ...over }]);
      const notices = scheduleNotices(new ResolvedPlan(plan(["MATH 2331"], ["B1"]), index), "Fall 2026", false);
      return notices.find((item) => item.id === "full")?.lines[0];
    };
    expect(fullLine({ waitlistCapacity: 10, waitlistCount: 3 })).toBe("MATH 2331 Lecture 01 is full \u00b7 Waitlist 3/10");
    expect(fullLine({ waitlistCapacity: 0, waitlistCount: 3 })).toBe("MATH 2331 Lecture 01 is full \u00b7 Waitlist 3");
    expect(fullLine({ seatsRemaining: 2, waitlistCapacity: 0, waitlistCount: 3 })).toBe("MATH 2331 Lecture 01 is full \u00b7 Waitlist 3");
    expect(fullLine({ seatsRemaining: 2, waitlistCapacity: 0, waitlistCount: 0 })).toBeUndefined();
    expect(fullLine({ waitlistCapacity: 0, waitlistCount: 0 })).toBe("MATH 2331 Lecture 01 is full");
  });

  it("noticesOfferToForgetSectionsTheCatalogDoesNotList", () => {
    const index = clashingIndex();
    const resolved = new ResolvedPlan(plan(["CS 3000"], ["A1", "99999", "C1"]), index);
    const notices = scheduleNotices(resolved, "Fall 2026", false);
    const ids = notices.map((item) => item.id);
    expect(ids).toContain("unlisted");
    expect(ids).toContain("orphaned");
    expect(notices.find((item) => item.id === "unlisted")?.fix).toEqual({ kind: "removeSections", crns: ["99999"] });
    expect(notices.find((item) => item.id === "orphaned")?.fix).toEqual({ kind: "removeSections", crns: ["C1"] });
    expect(notices.find((item) => item.id === "orphaned")?.fixTitle).toBe("Remove");
  });

  it("untimedCollectsSelectedSectionsWithoutWeeklyTimes", () => {
    const timed = section("A1", "CS", "3000", [1, 3], 10, 11.5);
    const tba = { ...section("T1", "ENGW", "1111", [2], 13, 14), meetings: [{ ...timed.meetings[0]!, days: 4, start: null, end: null }] };
    const online = { ...section("O1", "CS", "5800", [1], 9, 10, { campus: "Online", method: "Online" }), meetings: [] };
    const index = indexOf(
      [catalogCourse("CS", "3000"), catalogCourse("ENGW", "1111"), catalogCourse("CS", "5800")],
      [timed, tba, online],
    );
    const resolved = new ResolvedPlan(plan(["CS 3000", "ENGW 1111", "CS 5800"], ["A1", "T1", "O1"]), index);
    expect(resolved.selectedSections.map((item) => item.crn).sort()).toEqual(["A1", "O1", "T1"]);
    expect(resolved.untimed.map(({ section }) => section.crn).sort()).toEqual(["O1", "T1"]);
    expect(resolved.untimed.find(({ section }) => section.crn === "O1")?.entry.key).toEqual(parseCourseKey("CS 5800"));
    expect(scheduleSummary(online)).toBe("Asynchronous / online");
    expect(scheduleSummary(tba)).toBe("Times TBA");
    expect(new ResolvedPlan(plan(["CS 3000"], ["A1"]), index).untimed).toEqual([]);
  });

  it("removeStaleCRNsPreservesFavoritesAndTheOriginalPlan", () => {
    const item = plan(["CS 3000", "MATH 2331"], ["A1", "B1", "99999"]);
    item.favoriteCombinations = [["A1", "99999"], ["B1"]];
    item.courses[0].pinnedCRN = "A1";
    item.courses[1].pinnedCRN = "99999";
    const next = removeStaleCRNs(["A1", "99999"], item, clashingIndex());
    expect(next.courses.map((row) => row.pinnedCRN)).toEqual(["A1", undefined]);
    expect(item.courses[1].pinnedCRN).toBe("99999");
    expect(next.selectedCRNs).toEqual(["A1", "B1"]);
    expect(next.favoriteCombinations).toEqual(item.favoriteCombinations);
    expect(item.selectedCRNs).toEqual(["A1", "B1", "99999"]);
    expect(item.favoriteCombinations).toEqual([["A1", "99999"], ["B1"]]);
  });

  it("theUnlistedNoticeFixOnlyClearsStaleSelections", () => {
    const index = clashingIndex();
    const item = plan(["CS 3000"], ["A1", "99999"]);
    item.favoriteCombinations = [["A1", "99999"]];
    const notice = scheduleNotices(new ResolvedPlan(item, index), "Fall 2026", false).find((entry) => entry.id === "unlisted");
    expect(notice?.fix).toEqual({ kind: "removeSections", crns: ["99999"] });
    const next = removeStaleCRNs(notice!.fix!.crns, item, index);
    expect(next.selectedCRNs).toEqual(["A1"]);
    expect(next.favoriteCombinations).toEqual([["A1", "99999"]]);
  });

  it("aMissingCatalogIsReportedOnceItIsKnownToBeMissing", () => {
    const resolved = new ResolvedPlan(plan(["CS 3000"]), null);
    expect(scheduleNotices(resolved, "Spring 2027", false)).toEqual([]);
    const notices = scheduleNotices(resolved, "Spring 2027", true);
    expect(notices.map((item) => item.id)).toEqual(["catalog"]);
    expect(notices[0]?.title).toBe("Course data for Spring 2027 isn\u2019t on this device");
    expect(scheduleNotices(new ResolvedPlan(plan([]), null), "Spring 2027", true)).toEqual([]);
  });

  it("favoritesAreMeasuredAndSkipWhenTheyCanNoLongerBeApplied", () => {
    const index = clashingIndex();
    const item = plan(["CS 3000", "ENGW 1111"]);
    item.favoriteCombinations = [["A1", "C1"], ["A1", "GONE"], ["B1", "C1"]];
    const favorites = GeneratedSchedule.favorites(item.courses, item.favoriteCombinations, lookup(index), emptyPreferences());
    expect(favorites.map((schedule) => schedule.crns)).toEqual([["A1", "C1"]]);
    expect(favorites[0]?.sortedCRNs).toEqual(["A1", "C1"]);
  });

  it("favoritesComeNewestFirstInPlanOrder", () => {
    const index = clashingIndex();
    const item = plan(["ENGW 1111", "CS 3000"]);
    item.favoriteCombinations = [["A1"], ["C1", "A1"]];
    const favorites = GeneratedSchedule.favorites(item.courses, item.favoriteCombinations, lookup(index), emptyPreferences());
    expect(favorites.map((schedule) => new Set(schedule.crns))).toEqual([new Set(["A1", "C1"]), new Set(["A1"])]);
    expect(favorites[0]?.crns).toEqual(["C1", "A1"]);
  });

  it("courseInputsRoundCreditsUpAndKeepExclusions", () => {
    const index = indexOf(
      [catalogCourse("CS", "3000", 3.5), catalogCourse("MATH", "2331")],
      [section("A1", "CS", "3000", [1], 9, 10), section("A2", "CS", "3000", [2], 9, 10)],
    );
    const item = plan(["CS 3000", "MATH 2331"]);
    item.courses[0]!.excludedCRNs = ["A2"];
    item.courses[1]!.isRequired = false;
    const inputs = courseInputsFor(item.courses, lookup(index));
    expect(inputs.map((input) => keyId(input.key))).toEqual(["CS 3000", "MATH 2331"]);
    expect(inputs[0]?.minCredits).toBe(4);
    expect(inputs[0]?.sections).toHaveLength(2);
    expect(inputs[0]?.excludedCRNs).toEqual(new Set(["A2"]));
    expect(inputs[1]?.isRequired).toBe(false);
    expect(inputs[1]?.sections).toEqual([]);
  });

  it("looseningARuleEditsThePlanOrItsPreferences", () => {
    const item = plan(["CS 3000", "MATH 2331"]);
    item.filters.earliestStart = 10 * 60;
    item.filters.freeDays = Day.friday;
    const preferences: SchedulePreferences = { ...emptyPreferences(), daysOff: Day.friday, daysOffStrength: "required" };
    item.preferences = preferences;

    applyPlanEdit({ kind: "clearEarliestStart" }, item);
    expect(item.filters.earliestStart ?? null).toBeNull();
    expect(item.filters.freeDays).toBe(Day.friday);

    applyPlanEdit({ kind: "makeOptional", key: { subject: "CS", number: "3000" } }, item);
    expect(item.courses[0]?.isRequired).toBe(false);
    expect(item.courses[1]?.isRequired).toBe(true);

    applyPlanEdit({ kind: "preference", relaxation: { kind: "softenDaysOff" } }, item);
    expect(item.preferences?.daysOffStrength).toBe("preferred");

    const onlyBlock = plan(["CS 3000"]);
    onlyBlock.preferences = { ...emptyPreferences(), maxClassesPerDay: 2 };
    applyPlanEdit({ kind: "preference", relaxation: { kind: "clearMaxClassesPerDay" } }, onlyBlock);
    expect(onlyBlock.preferences).toBeNull();

    makePlanCoursesOptional(
      [
        { subject: "CS", number: "3000" },
        { subject: "MATH", number: "2331" },
      ],
      item,
    );
    expect(item.courses.every((course) => !course.isRequired)).toBe(true);
  });

  it("noResultsWordingNamesWhatBlocksAndWhatWouldWork", () => {
    const index = clashingIndex();
    const item = plan(["CS 3000", "MATH 2331"]);
    const courses = courseInputsFor(item.courses, lookup(index));
    const filters = emptyPlanFilters();
    const result = generateSchedules(courses, filters, emptyPreferences());
    expect(result.schedules).toEqual([]);
    expect(ScheduleNoResultsText.title(result.diagnostics)).toBe("No schedule fits all 2 courses");
    const analysis = analyzeEmptyResult(courses, filters, emptyPreferences(), result.diagnostics);
    expect(ScheduleNoResultsText.headline(result.diagnostics, analysis.blockers)).toBe("Here\u2019s what would work.");
    const reasons = ScheduleNoResultsText.reasons(result.diagnostics, "Fall 2026");
    expect(reasons.map((reason) => reason.title)).toEqual(["CS 3000 and MATH 2331 always overlap"]);
    const option = analysis.blockers.options[0];
    expect(option).toBeTruthy();
    if (!option) throw new Error("expected a way to make a schedule");
    expect(ScheduleNoResultsText.detail(option, analysis.blockers, "Fall 2026").startsWith("1 schedule")).toBe(true);
    expect(
      ScheduleNoResultsText.list([
        { subject: "CS", number: "3000" },
        { subject: "MATH", number: "2331" },
        { subject: "PHYS", number: "1151" },
      ]),
    ).toBe("CS 3000, MATH 2331 and PHYS 1151");
  });

  it("noResultsWordingSaysWhyEverySectionWasRuledOut", () => {
    const index = clashingIndex();
    const item = plan(["CS 3000"]);
    const filters = { ...emptyPlanFilters(), earliestStart: 20 * 60 };
    const result = generateSchedules(courseInputsFor(item.courses, lookup(index)), filters, emptyPreferences());
    const reasons = ScheduleNoResultsText.reasons(result.diagnostics, "Fall 2026");
    expect(reasons.map((reason) => reason.title)).toEqual(["No CS 3000 sections left"]);
    expect(reasons[0]?.detail).toBe("Its only section starts before 8:00 PM.");
  });

  it("uncertainReorderReasonsAreNotGoodNews", () => {
    expect(ScheduleNoResultsText.isUncertain("Offering history unknown")).toBe(true);
    expect(ScheduleNoResultsText.isUncertain("Couldn\u2019t check the catalog")).toBe(true);
    expect(ScheduleNoResultsText.isUncertain("Offered every spring")).toBe(false);
  });

  it("blockedTimesReadAsTheyAreConfigured", () => {
    const block = blockedTime("Club", Day.tuesday | Day.thursday, 18 * 60, 20 * 60);
    expect(blockedTimeListDetail(block)).toBe("Tue, Thu 6:00 – 8:00 PM");
    block.strength = "preferred";
    expect(blockedTimeListDetail(block)).toBe("Tue, Thu 6:00 – 8:00 PM \u00b7 If I must");
    block.isEnabled = false;
    expect(blockedTimeListDetail(block)).toBe("Tue, Thu 6:00 – 8:00 PM \u00b7 Off");
    expect(blockedTimeListDetail(blockedTime("", 0, 600, 660))).toBe("Choose the days");
    expect(blockedTimeListDetail(blockedTime("", Day.monday, 700, 660))).toBe("Check the times");
  });

  it("calendarLayoutFitsEverySchedule", () => {
    const early = GeneratedSchedule.fromSections([section("A", "CS", "1", [1], 8, 9)]);
    const late = GeneratedSchedule.fromSections([section("B", "CS", "2", [6], 17, 20)]);
    const layout = scheduleCarouselLayout([early, late], defaultPreferences());
    expect([layout.hours.lower, layout.hours.upper]).toEqual([8, 20]);
    expect(layout.days).toEqual([1, 2, 3, 4, 5, 6]);
    expect(scheduleCarouselLayout([], defaultPreferences()).days).toEqual([1, 2, 3, 4, 5]);
  });

  it("autofillSuggestionsComeFromTheDegreePlanAndOtherSchedules", () => {
    const index = clashingIndex();
    const target = plan([]);
    const sibling = plan(["CS 3000", "ENGW 1111"]);
    sibling.name = "Plan B";
    const suggestions = autofillSuggestions({
      plan: target,
      terms: [],
      degreePlans: [],
      schedulePlans: [sibling, target],
      index,
    });
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]?.courses.map((key) => keyId(key))).toEqual(["CS 3000", "ENGW 1111"]);
    expect(suggestions[0] && autofillSourceName(suggestions[0])).toBe("Copy \u201cPlan B\u201d");
    expect(
      autofillSuggestions({ plan: target, terms: [], degreePlans: [], schedulePlans: [target], index }),
    ).toEqual([]);
    expect(courseCountLabel(1)).toBe("1 course");
    expect(courseCountLabel(3)).toBe("3 courses");
    const suggestion = suggestions[0];
    if (!suggestion) throw new Error("expected a suggestion to dismiss");
    const key = dismissalKey(target.id, suggestion);
    const stored = addDismissal(key, "");
    expect(isAutofillDismissed(key, stored)).toBe(true);
    expect(isAutofillDismissed("other", stored)).toBe(false);
  });

  it("draggedTextNamesCoursesAndSections", () => {
    const parsed = parseDroppedCourses(["CS 3000", "math 2331 12345\nPHYS 1151 99\nCS 3000", "Dr. Smith", "John Smith"]);
    expect(parsed.map((item) => keyId(item.key))).toEqual(["CS 3000", "MATH 2331", "PHYS 1151"]);
    expect(parsed.map((item) => item.crn)).toEqual([null, "12345", null]);
    expect(parseDroppedCourses([])).toEqual([]);
    expect(parseDroppedCourses(["hello"])).toEqual([]);
  });

  it("clockConvertsMinutesAndPickerDates", () => {
    for (const minutes of [0, 9 * 60 + 15, 23 * 60 + 59]) {
      expect(scheduleClockMinutes(scheduleClockDate(minutes))).toBe(minutes);
    }
    expect(scheduleClockMinutes(scheduleClockDate(24 * 60))).toBe(24 * 60 - 1);
    expect(scheduleClockMinutes(scheduleClockDate(-5))).toBe(0);
  });

  it("removingACourseTakesItsSectionsAndFavoritesAndUndoPutsThemBack", () => {
    const store = new PlanDataStore();
    const index = clashingIndex();
    const created = store.createPlan("Plan A", "202710");
    for (const code of ["CS 3000", "MATH 2331", "ENGW 1111"]) store.addCourse(parseCourseKey(code)!, created.id);
    store.updatePlan(created.id, (current) => {
      current.selectedCRNs = ["A1", "C1"];
      current.favoriteCombinations = [
        ["A1", "C1"],
        ["B1", "C1"],
      ];
    });
    const current = store.plan(created.id);
    if (!current) throw new Error("expected the plan");
    const resolved = new ResolvedPlan(current, index);
    const entry = resolved.entryFor(parseCourseKey("CS 3000")!);
    if (!entry) throw new Error("expected CS 3000");

    const removal = removePlanCourse(entry, current, index, store);
    const after = store.plan(created.id);
    if (!after) throw new Error("expected the plan after removal");
    expect(after.courses.map((course) => keyId(course.key))).toEqual(["MATH 2331", "ENGW 1111"]);
    expect(after.selectedCRNs).toEqual(["C1"]);
    expect(after.favoriteCombinations).toEqual([["B1", "C1"]]);
    expect(removal.index).toBe(0);
    expect(removal.selectedCRNs).toEqual(["A1"]);

    store.updatePlan(created.id, (currentPlan) => {
      restorePlanCourse(removal, currentPlan);
    });
    const restored = store.plan(created.id);
    if (!restored) throw new Error("expected the restored plan");
    expect(restored.courses.map((course) => keyId(course.key))).toEqual(["CS 3000", "MATH 2331", "ENGW 1111"]);
    expect(new Set(restored.selectedCRNs)).toEqual(new Set(["A1", "C1"]));
    expect(restored.favoriteCombinations.some((combo) => combo.length === 2 && combo[0] === "A1" && combo[1] === "C1")).toBe(true);
  });

  it("autofillAddsRequiredCoursesOnceAndUndoTakesThemOut", () => {
    const store = new PlanDataStore();
    const created = store.createPlan("Plan A", "202710");
    store.addCourse(parseCourseKey("CS 3000")!, created.id);
    const added = addAutofill([parseCourseKey("CS 3000")!, parseCourseKey("ENGW 1111")!], created.id, store);
    expect(added.map((key) => keyId(key))).toEqual(["ENGW 1111"]);
    expect(store.plan(created.id)?.courses).toHaveLength(2);
    expect(store.plan(created.id)?.courses.find((course) => keyId(course.key) === "ENGW 1111")?.isRequired).toBe(true);
    undoAutofill(added, created.id, clashingIndex(), store);
    expect(store.plan(created.id)?.courses.map((course) => keyId(course.key))).toEqual(["CS 3000"]);
  });

  it("reorderingTheDegreePlanNeedsASemesterThatMatchesTheTerm", () => {
    const schedule = plan(["CS 3000"]);
    const term: DegreePlanTerm = {
      id: "fall-2026",
      season: "fall",
      year: 2026,
      courses: [degreeCourse("CS 3000", "Algorithms")],
    };
    const degree: DegreePlan = {
      id: "degree",
      name: "Plan",
      completed: [],
      terms: [term],
      isPrimary: false,
      createdAt: 0,
      updatedAt: 0,
      substitutions: [],
      courseEquivalences: [],
    };
    const terms: Term[] = [{ code: "202710", bannerDescription: "Fall 2026 Semester" }];
    const found = reorderSemester(schedule, degree, terms, null);
    expect(found?.term.code).toBe("202710");
    expect(found?.plan.id).toBe(degree.id);
    const spring = { ...schedule, termCode: "202730" };
    expect(reorderSemester(spring, degree, terms, null)).toBeNull();
    expect(reorderSemester(schedule, null, terms, null)).toBeNull();
  });
});

describe("registration export", () => {
  it("keeps a selected lab when replacing a lecture and ignores stale lecture alternatives", () => {
    const lecture = section("A1", "CS", "3000", [1], 10, 11);
    const alternative = { ...lecture, crn: "A2" };
    const lab = section("L1", "CS", "3000", [3], 14, 16, { classType: "Lab" });
    const index = indexOf([], [lecture, alternative, lab]);
    const item = plan(["CS 3000"], ["A1", "L1"]);
    const replaced = pinSectionOnPlan(item, lecture, "A2", index.catalog.sections);
    expect(replaced.selectedCRNs).toEqual(["L1", "A2"]);
    expect(registrationText(new ResolvedPlan(replaced, index).selectedSections)).toBe("A2\nL1");
    const imported = new ResolvedPlan({ ...replaced, selectedCRNs: ["A1", "L1", "A2"] }, index);
    expect(registrationText(imported.selectedSections)).toBe("A2\nL1");
    expect(imported.orphanedCRNs).toEqual(["A1"]);
    const changed = selectSectionOnPlan(replaced, 0, "A1", index.catalog.sections);
    expect(registrationText(new ResolvedPlan(changed, index).selectedSections)).toBe("A1\nL1");
  });

  it.each(["Lab", "Recitation"])("keeps the selected lecture when applying a week with a pinned %s", (classType) => {
    const lecture = { ...section("12345", "CS", "3000", [1], 10, 11), creditHours: 4 };
    const companion = { ...section("23456", "CS", "3000", [3], 14, 16, { classType }), creditHours: 0 };
    const index = indexOf([catalogCourse("CS", "3000")], [lecture, companion]);
    const item = plan(["CS 3000"], [lecture.crn]);
    item.manualPinsMigrated = true;
    const pinned = selectSectionOnPlan(item, 0, companion.crn, index.catalog.sections);
    expect(pinned.selectedCRNs).toEqual([lecture.crn, companion.crn]);
    const generated = generateSchedules(courseInputsFor(pinned.courses, lookup(index)), pinned.filters);
    const applied = applyGeneratedCRNs(pinned, generated.schedules[0].crns, (crn) => index.sectionByCRN(crn));
    expect(applied.courses[0].pinnedCRN).toBe(companion.crn);
    const resolved = new ResolvedPlan(applied, index);
    expect(registrationText(resolved.selectedSections)).toBe("12345\n23456");
    expect(resolved.credits).toEqual({ min: 4, max: 4 });
  });

  it("replaces a generated lecture, keeping its lab and dropping an omitted optional course", () => {
    const lecture = section("A1", "CS", "3000", [1], 10, 11);
    const lab = section("L1", "CS", "3000", [3], 14, 16, { classType: "Lab" });
    const optional = section("B1", "MATH", "2331", [4], 9, 10);
    const index = indexOf([], [lecture, { ...lecture, crn: "A2" }, lab, optional]);
    const item = plan(["CS 3000", "MATH 2331"], ["A1", "L1", "B1"]);
    item.courses[1].isRequired = false;
    const applied = applyGeneratedCRNs(item, ["A2"], (crn) => index.sectionByCRN(crn));
    expect(applied.selectedCRNs).toEqual(["A2", "L1"]);
    expect(applied.courses[0].pinnedCRN).toBeUndefined();
  });

  it.each([undefined, "12345", "23456"])("uses the lecture first for credits and exports with pin %s", (pin) => {
    const lecture = { ...section("12345", "CS", "3000", [1], 10, 11), creditHours: 4 };
    const lab = { ...section("23456", "CS", "3000", [3], 14, 16, { classType: "Lab" }), creditHours: 0 };
    const index = indexOf([catalogCourse("CS", "3000")], [lecture, lab]);
    const item = plan(["CS 3000"], ["23456", "12345"]);
    item.courses[0].pinnedCRN = pin;
    const resolved = new ResolvedPlan(item, index);

    expect(resolved.entries[0].selected[0].crn).toBe("12345");
    expect(resolved.entries[0].creditChoice?.credits).toBe(4);
    expect(schedulePreferencesContext(item, index)).toMatchObject({ requiredCredits: 4, totalCredits: 4 });
    expect(registrationText(resolved.selectedSections)).toBe("12345\n23456");
    expect(resolved.orphanedCRNs).toEqual([]);
    const ics = sectionsToICS(resolved.selectedSections, item.name, "plan");
    expect(ics.match(/^UID:.*$/gm)).toEqual(["UID:plan-12345-0@neuclasssearch", "UID:plan-23456-0@neuclasssearch"]);
    const image = scheduleImage(resolved, index.catalog.term);
    expect(image.rows.map((row) => row.lines[1])).toEqual(["Lecture 01 · CRN 12345", "Lab 01 · CRN 23456"]);
    expect(image.blocks.map((block) => block.day)).toEqual([1, 3]);
    expect(image.subtitle).toBe("Fall 2026 · 4 credits");
  });

  it.each([true, false])("confirms a reassigned pin from section detail (destination exists: %s)", (exists) => {
    const index = clashingIndex();
    const item = plan(exists ? ["CS 3000", "MATH 2331"] : ["CS 3000"], ["B1", "A1"]);
    item.courses[0].pinnedCRN = "B1";
    const math = parseCourseKey("MATH 2331")!;
    const confirmed = pinSectionOnPlan(item, math, "B1", index.sectionsOf(math));
    expect(confirmed.courses.map((row) => row.pinnedCRN)).toEqual([undefined, "B1"]);
    expect(confirmed.selectedCRNs.filter((crn) => crn === "B1")).toHaveLength(1);
    const resolved = new ResolvedPlan(confirmed, index);
    expect(resolved.reassignedPins).toEqual([]);
    expect(registrationText(resolved.selectedSections)).toBe("A1\nB1");
    expect(pinSectionOnPlan(confirmed, math, "B1", index.sectionsOf(math))).toBe(confirmed);
  });

  it("rejects a reassigned pin and exports only the valid same-course selection", () => {
    const index = clashingIndex();
    const item = plan(["CS 3000"], ["B1", "A1"]);
    item.courses[0].pinnedCRN = "B1"; // Now belongs to MATH 2331.
    const resolved = new ResolvedPlan(item, index);

    expect(resolved.orphanedCRNs).toEqual(["B1"]);
    expect(registrationText(resolved.selectedSections)).toBe("A1");
    const ics = sectionsToICS(resolved.selectedSections, item.name, "plan");
    expect(ics.match(/^SUMMARY:.*$/gm)).toEqual(["SUMMARY:CS 3000 Lecture"]);
    expect(ics).not.toContain("CRN B1");
    const image = scheduleImage(resolved, index.catalog.term);
    expect(image.rows.map((row) => row.lines[1])).toEqual(["Lecture 01 · CRN A1"]);
    expect(image.blocks.every((block) => block.code === "CS 3000")).toBe(true);
  });

  it.each([true, false])("reserves a reassigned CRN before fallback (destination first: %s)", (destinationFirst) => {
    const index = clashingIndex();
    const item = plan(["CS 3000", "MATH 2331"], ["B1", "A1"]);
    item.courses[0].pinnedCRN = "B1";
    if (destinationFirst) item.courses.reverse();
    const resolved = new ResolvedPlan(item, index);
    expect(resolved.entryFor(parseCourseKey("MATH 2331")!)?.selected).toEqual([]);
    expect(registrationText(resolved.selectedSections)).toBe("A1");
    expect(sectionsToICS(resolved.selectedSections, item.name, "plan").match(/^UID:.*$/gm))
      .toEqual(["UID:plan-A1-0@neuclasssearch"]);
    const image = scheduleImage(resolved, index.catalog.term);
    expect(image.rows.map((row) => row.lines[1])).toEqual(["Lecture 01 · CRN A1"]);
    expect(image.blocks.every((block) => block.code === "CS 3000")).toBe(true);
    const notices = scheduleNotices(resolved, "Fall 2026", false);
    expect(notices).toMatchObject([{ id: "reassigned", severity: "warning", fix: { crns: ["B1"] } }]);
    const cleared = removeStaleCRNs(notices[0].fix!.crns, item, index);
    expect(cleared.courses.every((row) => !row.pinnedCRN)).toBe(true);
    expect(cleared.selectedCRNs).toEqual(["A1"]);
    expect(scheduleNotices(new ResolvedPlan(cleared, index), "Fall 2026", false)).toEqual([]);

    const math = destinationFirst ? 0 : 1;
    const confirmed = selectSectionOnPlan(item, math, "B1", resolved.entries[math].allSections);
    expect(confirmed.courses[1 - math].pinnedCRN).toBeUndefined();
    expect(new ResolvedPlan(confirmed, index).entries[math].selected[0].crn).toBe("B1");
    // Imported plans can already contain both pins. Only the mismatched one is stale.
    item.courses[math].pinnedCRN = "B1";
    const both = new ResolvedPlan(item, index);
    expect(both.entries[math].selected[0].crn).toBe("B1");
    const dismissed = removeStaleCRNs(["B1"], item, index);
    expect(dismissed.courses).toEqual(confirmed.courses);
    expect(dismissed.selectedCRNs).toEqual(["B1", "A1"]);
  });

  describe.each([true, false])("editing a stale pin (destination first: %s)", (destinationFirst) => {
    it.each(["replace", "clear", "remove", "move", "remove with undo"])("keeps the confirmed section on %s", (edit) => {
      const index = clashingIndex();
      const item = plan(["CS 3000", "MATH 2331"], ["B1", "A1"]);
      for (const row of item.courses) row.pinnedCRN = "B1";
      item.favoriteCombinations = [["B1"]];
      if (destinationFirst) item.courses.reverse();
      const cs = destinationFirst ? 1 : 0;
      const key = item.courses[cs].key;
      const sections = index.sectionsOf(key);
      let changed: SchedulePlan;
      if (edit === "remove") {
        changed = removePlanEntry(item, cs, sections);
      } else if (edit === "move") {
        changed = applyCourseMoves(item, [key], [], (course) => index.sectionsOf(course), ["B1"]);
      } else if (edit === "remove with undo") {
        const store = new PlanDataStore();
        store.plans.push(item);
        const removal = removePlanCourse(new ResolvedPlan(item, index).entries[cs], item, index, store);
        expect(removal.selectedCRNs).toEqual(["A1"]);
        expect(removal.favoriteCombinations).toEqual([]);
        changed = item;
      } else {
        changed = selectSectionOnPlan(item, cs, edit === "replace" ? "A1" : "", sections);
      }
      expect(changed.favoriteCombinations).toEqual([["B1"]]);
      expect(changed.selectedCRNs.filter((crn) => crn === "B1")).toHaveLength(1);
      const resolved = new ResolvedPlan(changed, index);
      expect(resolved.reassignedPins).toEqual([]);
      expect(resolved.orphanedCRNs).toEqual([]);
      expect(resolved.entryFor(parseCourseKey("MATH 2331")!)?.planCourse.pinnedCRN).toBe("B1");
      const expected = edit === "replace" ? (destinationFirst ? ["B1", "A1"] : ["A1", "B1"]) : ["B1"];
      expect(registrationText(resolved.selectedSections)).toBe(expected.join("\n"));
      expect(sectionsToICS(resolved.selectedSections, item.name, "plan").match(/^UID:.*$/gm))
        .toEqual(expected.map((crn) => `UID:plan-${crn}-0@neuclasssearch`));
      expect(scheduleImage(resolved, index.catalog.term).rows.map((row) => row.lines[1]))
        .toEqual(expected.map((crn) => `Lecture 01 · CRN ${crn}`));
    });
  });

  it("reserves a sibling's pin when another row needs a fallback", () => {
    const sections = ["A1", "A2", "A3"].map((crn) => section(crn, "CS", "3000", [1], 10, 11));
    const item = plan(["CS 3000", "CS 3000"], ["A2", "A1", "A3"]);
    item.courses[0].pinnedCRN = "gone";
    item.courses[1].pinnedCRN = "A2";
    const index = indexOf([], sections);
    const resolved = new ResolvedPlan(item, index);
    expect(resolved.entries.map((entry) => entry.selected.map((s) => s.crn))).toEqual([["A1"], ["A2"]]);
    expect(resolved.orphanedCRNs).toEqual(["A3"]);
    item.courses[0].pinnedCRN = "A1";
    const pinned = new ResolvedPlan(item, index);
    expect(registrationText(pinned.selectedSections)).toBe("A1\nA2");
    expect(pinned.orphanedCRNs).toEqual(["A3"]);
  });

  it("copies resolved CRNs in plan order, one per line, including untimed sections", () => {
    const sections = [
      section("00123", "CS", "3000", [], 0, 0, { campus: "Online" }),
      section("23456", "CS", "5000", [], 0, 0),
      section("34567", "CS", "6000", [1], 9, 10),
    ];
    const item = plan(["CS 5000", "CS 3000"], ["00123", "99999", "34567", "23456"]);
    const resolved = new ResolvedPlan(item, indexOf([], sections));
    expect(registrationText(resolved.selectedSections)).toBe("23456\n00123");
    expect(registrationText([])).toBe("");
  });
});

describe("schedule picture", () => {
  const term = { code: "202710", bannerDescription: "Fall 2026 Semester" };

  // Capture the canvas calls before encoding, including the real label positions and paint.
  async function draw(resolved: ResolvedPlan) {
    const labels: { text: string; x: number; y: number; ink: string; maxWidth: number }[] = [];
    const fills: string[] = [];
    const context = {
      fillStyle: "",
      scale: vi.fn(),
      fillRect() { fills.push(this.fillStyle); },
      fillText(text: string, x: number, y: number, maxWidth: number) {
        labels.push({ text, x, y, ink: this.fillStyle, maxWidth });
      },
    };
    const canvas = { height: 0, getContext: () => context, toBlob: (callback: BlobCallback) => callback(null) };
    vi.stubGlobal("document", { createElement: () => canvas });
    try {
      const downloaded = await shareImage(resolved, term);
      return { labels, fills, height: canvas.height / 3, downloaded };
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it("reports unavailable drawing contexts and failed PNG encoding", async () => {
    const resolved = new ResolvedPlan(plan(["CS 3000"], ["A1"]), clashingIndex());
    expect((await draw(resolved)).downloaded).toBe(false);
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => null }) });
    try {
      await expect(shareImage(resolved, term)).resolves.toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("prints the lecture and lab in their own rooms for Fall 2026 CIVE 2331", async () => {
    const catalog = await loadBundledCatalog("202710");
    const index = CatalogIndex.build(catalog!);
    const { labels } = await draw(new ResolvedPlan(plan(["CIVE 2331"], ["10379"]), index));
    expect(labels.map(({ text }) => text)).toEqual(expect.arrayContaining([
      "MWR 9:15 - 10:20 AM · WVH 110",
      "M 11:45 AM - 1:25 PM · SN 050",
    ]));
  }, 60_000);

  it("keeps the Oakland room and flags the online section label for Fall 2026 CS 6983", async () => {
    const catalog = await loadBundledCatalog("202710");
    const index = CatalogIndex.build(catalog!);
    const resolved = new ResolvedPlan(plan(["CS 6983"], ["24544"]), index);
    const grid = blocksFromSections(resolved.selectedSections, () => 0, term.code);
    expect(grid.map((block) => block.detail)).toEqual(["M54 027", "M54 027"]);
    const warning = "Online section lists M54 027. Confirm attendance with the instructor.";
    expect(scheduleNotices(resolved, "Fall 2026", false)).toContainEqual(expect.objectContaining({
      id: "locations", severity: "warning", lines: [`CS 6983 (CRN 24544) · ${warning}`],
    }));
    const calendar = sectionsToICS(resolved.selectedSections, "Week", "plan").replace(/\r\n /g, "");
    expect(calendar).toContain("LOCATION:Lucie Stern 027\r\n");
    expect(calendar).not.toContain("LOCATION:Online");
    expect(calendar).toContain(warning);
    const { labels } = await draw(resolved);
    expect(labels.map(({ text }) => text)).toEqual(expect.arrayContaining([
      "TF 10:35 AM - 12:15 PM · M54 027", warning,
    ]));
  }, 60_000);

  it("keeps a virtual Friday online across formats and leaves space for the next section", async () => {
    const mixed = section("A1", "CS", "3000", [1], 10, 11, { instructors: ["Instructor"] });
    const first = mixed.meetings[0];
    mixed.meetings.push(
      { ...first, startDate: "2026-09-21" },
      { ...first, room: "211" },
      { ...first, days: Day.friday, campusCode: "VTL" },
    );
    const next = section("B1", "MATH", "2331", [2], 9, 10);
    const item = plan(["CS 3000", "MATH 2331"], ["A1", "B1"]);
    const resolved = new ResolvedPlan(item, indexOf([], [mixed, next]));
    const grid = blocksFromSections([mixed], () => 0, term.code);
    expect(grid.map(({ day, detail }) => [day, detail])).toEqual([[1, "WVH 210"], [1, "WVH 211"], [5, "Online"]]);
    const calendar = sectionsToICS([mixed], "Week", "plan");
    expect(calendar.match(/^LOCATION:.*$/gm)).toEqual([
      "LOCATION:West Village H 210", "LOCATION:West Village H 210", "LOCATION:West Village H 211", "LOCATION:Online",
    ]);
    const { labels, height } = await draw(resolved);
    const legend = labels.filter(({ x }) => x === 30);
    expect(legend.slice(2, 6).map(({ text }) => text)).toEqual([
      "M 10:00 - 11:00 AM · WVH 210",
      "M 10:00 - 11:00 AM · WVH 211",
      "F 10:00 - 11:00 AM · Online",
      "Instructor",
    ]);
    expect(legend[6].text).toContain("MATH 2331");
    expect(legend[6].y - legend[5].y).toBeGreaterThan(17);
    expect(legend.at(-1)!.y).toBeLessThan(height);
  });

  it("paints simultaneous classes side by side and folds same-room weekly repeats in the grid and legend", async () => {
    const first = section("12345", "CS", "3000", [1], 14, 15, { startDate: "2026-09-14", endDate: "2026-09-14" });
    first.meetings.push({ ...first.meetings[0], startDate: "2026-09-21", endDate: "2026-09-21" });
    const second = section("23456", "MATH", "2331", [1], 14, 15);
    const item = plan(["CS 3000", "MATH 2331"], ["12345", "23456"]);
    const resolved = new ResolvedPlan(item, indexOf([], [first, second]));
    expect(sectionsToICS(resolved.selectedSections, item.name, "plan").match(/BEGIN:VEVENT/g)).toHaveLength(3);
    const { labels, fills } = await draw(resolved);
    expect(fills.filter((fill) => fill.startsWith("rgba"))).toEqual([COURSE_PALETTE[0].fill, COURSE_PALETTE[1].fill]);
    expect(labels.filter(({ text }) => text === "M 2:00 - 3:00 PM · WVH 210")).toHaveLength(2);
    const titles = labels.filter(({ text }) => text === "CS 3000" || text === "MATH 2331");
    expect(titles).toHaveLength(2);
    expect(titles[0].y).toBe(titles[1].y);
    expect(titles[0].x + titles[0].maxWidth).toBeLessThan(titles[1].x);
    const times = labels.filter(({ text, x }) => text === "2:00 PM" && x > 60);
    expect(times.map(({ x }) => x)).toEqual(titles.map(({ x }) => x));
    expect(times[0].x + times[0].maxWidth).toBeLessThan(times[1].x);
  });

  it("keeps different rooms, reuses columns and resets width for the next group and day", () => {
    const lecture = section("12345", "CS", "3000", [1, 2], 9, 10);
    const meeting = lecture.meetings[0];
    lecture.meetings.push(
      { ...meeting, days: Day.monday, room: "211" },
      { ...meeting, days: Day.monday, start: 570, end: 660 },
      { ...meeting, days: Day.monday, start: 600, end: 660 },
      { ...meeting, days: Day.monday, start: 660, end: 720 },
    );
    const resolved = new ResolvedPlan(plan(["CS 3000"], ["12345"]), indexOf([], [lecture]));
    const image = scheduleImage(resolved, term);
    expect(image.blocks.map(({ column, columns }) => [column, columns])).toEqual([
      [0, 3], [1, 3], [2, 3], [0, 3], [0, 1], [0, 1],
    ]);
  });

  it("keeps both 12px labels above 4.5 to 1 contrast on every composited palette fill", async () => {
    const rgb = (hex: string) => hex.slice(1).match(/../g)!.map((part) => parseInt(part, 16));
    function luminance(channels: number[]) {
      const [r, g, b] = channels.map((value) => {
        const s = value / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }

    const index = indexOf([], [section("12345", "CS", "3000", [1], 14, 15)]);
    for (const [colorIndex, color] of COURSE_PALETTE.entries()) {
      const item = plan(["CS 3000"], ["12345"]);
      item.courses[0].colorIndex = colorIndex;
      const { labels, fills } = await draw(new ResolvedPlan(item, index));
      const fill = fills.find((style) => style.startsWith("rgba"))!;
      expect(fill).toBe(color.fill);
      const rgba = fill.match(/[\d.]+/g)!.map(Number);
      const background = rgb(fills[0]).map((base, i) => Math.round(base * (1 - rgba[3]) + rgba[i] * rgba[3]));
      const block = labels.filter(({ text, x }) => x > 60 && (text === "CS 3000" || text === "2:00 PM"));
      expect(block).toHaveLength(2);
      for (const { ink } of block) {
        const ratio = (luminance(background) + 0.05) / (luminance(rgb(ink)) + 0.05);
        expect(ratio, color.name).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("fits an afternoon-only grid to a four-hour span and caps late evenings at midnight", () => {
    const item = plan(["CS 3000"], ["12345"]);
    for (const [start, end, lower, upper] of [[14.5, 15.5, 14, 18], [14, 19.5, 14, 20], [22, 23, 22, 24]]) {
      const index = indexOf([], [section("12345", "CS", "3000", [1], start, end)]);
      expect(scheduleImage(new ResolvedPlan(item, index), term)).toMatchObject({ startHour: lower, endHour: upper });
    }
  });

  it("draws the default weekday grid above untimed rows and ends at the legend", async () => {
    const online = section("12345", "CS", "3000", [], 0, 0, { campus: "Online" });
    const resolved = new ResolvedPlan(plan(["CS 3000"], ["12345"]), indexOf([], [online]));
    expect(scheduleImage(resolved, term)).toMatchObject({ startHour: 8, endHour: 18, blocks: [] });
    const { labels } = await draw(resolved);
    const text = labels.map((label) => label.text);
    expect(text).toEqual(expect.arrayContaining(["Mon", "Fri", "8:00 AM", "6:00 PM"]));
    expect(text.at(-1)).toBe("Asynchronous / online");
    expect(text.join(" ")).not.toMatch(/unofficial|Made with/i);
    expect(labels.at(-1)!.y).toBeGreaterThan(labels.find((label) => label.text === "6:00 PM")!.y);
  });

  it("uses ASCII hyphens in the timed legend and one resolved credit total in the subtitle", () => {
    const course = { ...catalogCourse("CS", "3000", 1), maxCredits: 8, defaultCredits: 4 };
    const lecture = section("12345", "CS", "3000", [1, 3], 11.5, 13);
    const item = plan(["CS 3000"], ["12345"]);
    const resolved = new ResolvedPlan(item, indexOf([course], [lecture]));
    const image = scheduleImage(resolved, term);
    expect(image.rows[0].lines[2]).toBe("MW 11:30 AM - 1:00 PM · WVH 210");
    expect(image.subtitle).toBe("Fall 2026 · 4 credits");
    expect(withAsciiHyphens(creditsLabel(1, 8))).toBe("1-8 credits");
    const text = [image.title, image.subtitle, ...image.rows[0].lines].join("\n");
    for (const code of [0x2013, 0x2014, 0x2212]) expect(text).not.toContain(String.fromCodePoint(code));
  });

  it.each([
    [undefined, 3],
    [1, 2],
    [2.6, 3],
    [8, 4],
  ])("resolves stored credits %s against the narrower pinned section", (credits, expected) => {
    const course = { ...catalogCourse("CS", "3000", 1), maxCredits: 8, defaultCredits: 5 };
    const pin = { ...section("12345", "CS", "3000", [1], 10, 11), creditLow: 2, creditHigh: 4, creditHours: 3 };
    const lab = { ...section("23456", "CS", "3000", [3], 14, 16), creditHours: 0 };
    const item = plan(["CS 3000"], ["23456", "12345"]);
    item.courses[0].pinnedCRN = "12345";
    item.courses[0].credits = credits;
    const index = indexOf([course], [lab, pin]);
    const resolved = new ResolvedPlan(item, index);
    expect(resolved.entries[0].creditChoice).toEqual({ low: 2, high: 4, credits: expected });
    expect(courseInputsFor(item.courses, lookup(index))[0]).toMatchObject({ minCredits: expected, maxCredits: expected });
    expect(resolved.credits).toEqual({ min: expected, max: expected });
    expect(scheduleImage(resolved, term).subtitle).toBe(`Fall 2026 · ${expected} credits`);
    expect(item.courses[0].credits).toBe(credits);
  });

  it.each([1.25, 1.75])("prints the selected fractional endpoint %s without rounding the image total", (credits) => {
    const course = { ...catalogCourse("CS", "3000", 1), maxCredits: 8 };
    const fractional = { ...section("A1", "CS", "3000", [1], 10, 11), creditLow: 1.25, creditHigh: 1.75 };
    const item = plan(["CS 3000"], ["A1"]);
    item.courses[0].credits = credits;
    const resolved = new ResolvedPlan(item, indexOf([course], [fractional]));
    expect(scheduleImage(resolved, term).subtitle).toBe(`Fall 2026 · ${credits} credits`);
  });

  it("checks unpinned candidates against their own bounds before and after applying a week", async () => {
    const course = { ...catalogCourse("CS", "3000", 1), maxCredits: 8 };
    const wide = { ...section("A1", "CS", "3000", [1], 10, 11), creditLow: 1, creditHigh: 8 };
    const narrow = { ...wide, crn: "A2", creditLow: 2, creditHigh: 4 };
    const index = indexOf([course], [wide, narrow]);
    const item = plan(["CS 3000"]);
    item.courses[0].credits = 8;
    item.courses[0].excludedCRNs = ["A1"];
    const search = (week: SchedulePlan, target: number) => generateSchedules(
      courseInputsFor(week.courses, lookup(index)), week.filters,
      { ...emptyPreferences(), creditTarget: { lower: target, upper: target } },
    );
    const checkNarrow = (week: SchedulePlan) => {
      const tooHigh = search(week, 8);
      expect(tooHigh.schedules).toEqual([]);
      expect(tooHigh.diagnostics.countProblem).toEqual({ kind: "creditsUnderTarget", available: 4, wanted: 8 });
      const fits = search(week, 4);
      expect(fits.schedules.map(({ crns }) => crns)).toEqual([["A2"]]);
      return fits.schedules[0].crns;
    };
    const applied = applyGeneratedCRNs(item, checkNarrow(item), (crn) => index.sectionByCRN(crn));
    checkNarrow(applied);
    expect(ensureManualPins(applied, (crn) => index.sectionByCRN(crn))).toBe(applied);
    expect(applied.courses[0].pinnedCRN).toBeUndefined();
    expect(applied.courses[0].credits).toBe(8);
    const resolved = new ResolvedPlan(applied, index);
    expect(resolved.entries[0].creditChoice).toEqual({ low: 2, high: 4, credits: 4 });
    expect(schedulePreferencesContext(applied, index)).toMatchObject({ requiredCredits: 4, totalCredits: 4 });
    expect((await draw(resolved)).labels[1].text).toBe("Fall 2026 · 4 credits");

    const both = { ...applied, courses: [{ ...applied.courses[0], excludedCRNs: [] }] };
    expect(search(both, 4).schedules.map(({ crns }) => crns)).toEqual([["A2"]]);
    expect(search(both, 6).schedules).toEqual([]);
    expect(search(both, 8).schedules.map(({ crns }) => crns)).toEqual([["A1"]]);
    const widened = applyGeneratedCRNs(both, ["A1"], (crn) => index.sectionByCRN(crn));
    expect(new ResolvedPlan(widened, index).entries[0].creditChoice).toEqual({ low: 1, high: 8, credits: 8 });
  });

  it("uses the same credit choice after each pin change for targets and the drawn subtitle", async () => {
    const course = { ...catalogCourse("CS", "3000", 1), maxCredits: 8 };
    const wide = { ...section("A1", "CS", "3000", [1], 10, 11), creditLow: 1, creditHigh: 8 };
    const narrow = { ...wide, crn: "A2", creditLow: 2, creditHigh: 4 };
    const fixed = { ...wide, crn: "A3", creditLow: 1, creditHigh: null };
    const index = indexOf([course], [wide, narrow, fixed]);
    let item = plan(["CS 3000"]);
    item.courses[0].credits = 8;
    for (const [pin, expected] of [[wide, 8], [narrow, 4], [fixed, 1], [wide, 8]] as const) {
      item = selectSectionOnPlan(item, 0, pin.crn, index.catalog.sections);
      const resolved = new ResolvedPlan(item, index);
      expect(resolved.entries[0].creditChoice?.credits).toBe(expected);
      expect(schedulePreferencesContext(item, index)).toMatchObject({ requiredCredits: expected, totalCredits: expected });
      const inputs = courseInputsFor(item.courses, lookup(index));
      const fits = (target: number) => generateSchedules(inputs, item.filters, {
        ...emptyPreferences(), creditTarget: { lower: target, upper: target },
      }).totalFound;
      expect(fits(expected)).toBe(1);
      expect(fits(expected + 1)).toBe(0);
      if (expected > 1) expect(fits(expected - 1)).toBe(0);
      const { labels } = await draw(resolved);
      expect(labels[1].text).toBe(`Fall 2026 · ${creditsLabel(expected, expected)}`);
    }
  });

  it("uses course defaults for a stale pin and skips unselected optional and unlisted courses", () => {
    const course = { ...catalogCourse("CS", "3000", 1), maxCredits: 8, defaultCredits: 3 };
    const stale = { ...section("12345", "MATH", "2331", [1], 10, 11), creditHours: 1 };
    const item = plan(["CS 3000", "CS 5000", "CS 6000"], ["12345"]);
    item.courses[0].pinnedCRN = "12345";
    item.courses[1].isRequired = false;
    item.courses[2].credits = 9;
    const index = indexOf([course, catalogCourse("CS", "5000")], [stale]);
    expect(new ResolvedPlan(item, index).credits).toEqual({ min: 3, max: 3 });
  });

  it("shows the weekly weekend grid and every chosen section in the legend", () => {
    const saturday = section("00123", "CS", "3000", [6], 18, 20, { instructors: ["Instructor"] });
    saturday.meetings.push({ kind: "Final Exam", days: Day.sunday, start: 360, end: 480 });
    const online = section("23456", "CS", "5000", [], 0, 0, { campus: "Online" });
    const tba = section("34567", "CS", "6000", [], 0, 0);
    const course = { ...catalogCourse("CS", "3000"), title: "Algorithms" };
    const index = indexOf([course], [saturday, online, tba]);
    const item = plan(["CS 3000", "CS 5000", "CS 6000"], ["34567", "00123", "23456"]);
    const image = scheduleImage(new ResolvedPlan(item, index), term);
    expect(image.filename).toBe("Plan A - Fall 2026.png");
    expect(image.subtitle).toContain("Fall 2026 · 4 credits");
    expect(image.days).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(image.startHour).toBe(18);
    expect(image.endHour).toBe(22);
    expect(image.blocks).toEqual([expect.objectContaining({ day: 6, code: "CS 3000" })]);
    expect(image.rows.map((row) => row.lines[1])).toEqual([
      "Lecture 01 · CRN 00123", "Lecture 01 · CRN 23456", "Lecture 01 · CRN 34567",
    ]);
    expect(image.rows[0].lines).toContain("CS 3000 · Algorithms");
    expect(image.rows[0].lines).toContain("Instructor");
    expect(image.rows[0].lines[2]).toContain("WVH 210");
    expect(image.rows[1].lines[2]).toContain("Asynchronous / online");
    expect(image.rows[2].lines[2]).toBe("Times TBA");
  });

  it("keeps a timed virtual class and ignores a weekend final when choosing columns", () => {
    const virtual = section("00123", "CS", "3000", [1], 7, 9);
    virtual.meetings[0].campusCode = "VTL";
    virtual.meetings.push({ kind: "Final Exam", days: Day.saturday, start: 600, end: 720 });
    const resolved = new ResolvedPlan(plan(["CS 3000"], ["00123"]), indexOf([], [virtual]));
    const image = scheduleImage(resolved, term);
    expect(image.startHour).toBe(7);
    expect(image.days).toEqual([1, 2, 3, 4, 5]);
    expect(image.blocks).toHaveLength(1);
    expect(image.rows[0].lines[2]).toContain(" · Online");
  });
});
