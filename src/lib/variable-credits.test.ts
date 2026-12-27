import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CreditStepper } from "@/components/credit-stepper";
import { CatalogIndex } from "@/lib/catalog-index";
import { mergeCatalog, sectionsFromBanner, stubCourses } from "@/lib/banner";
import { describe, expect, it } from "vitest";
import { scheduleForDegreePlan } from "@/lib/degree/plan-edit";
import { courseCopyLabel, newDegreePlanDraft } from "@/lib/degree-logic";
import { runDegreeAudit } from "@/lib/degree/audit";
import { course, emptyPlan, requirements, term } from "@/lib/degree/swift-fixtures";
import { ResolvedPlan } from "@/lib/schedule/plan-edits";
import { courseInputsFor } from "@/lib/schedule/generator";
import { generate } from "@/lib/schedule/swift-fixtures";
import { emptyPreferences, schedulePreferencesContext } from "@/lib/preferences";
import { termCredits } from "@/lib/requirements";
import { emptyPlanFilters, emptyUserData, mergeUserData, type PlanCourse, type SchedulePlan, type UserData } from "@/lib/user";
import { refreshCreditsFromCatalog, setDegreeRowCredits, setScheduleRowCredits } from "@/lib/credit-sync";
import { clampChosenCredits, creditChoices, creditMark, creditsCaption, defaultChosenCredits } from "@/lib/variable-credits";

describe("variable credits", () => {
  it("defaults to creditHours inside the range and otherwise the low end", () => {
    expect(defaultChosenCredits({ low: 1, high: 8, creditHours: 4 })).toBe(4);
    expect(defaultChosenCredits({ low: 2, high: 4, creditHours: 4 })).toBe(4);
    expect(defaultChosenCredits({ low: 2, high: 4, creditHours: 1 })).toBe(2);
    expect(defaultChosenCredits({ low: 1, high: 8, creditHours: null })).toBe(1);
  });

  it("clamps to a whole number inside the range", () => {
    expect(clampChosenCredits(4.2, 1, 8)).toBe(4);
    expect(clampChosenCredits(0, 1, 8)).toBe(1);
    expect(clampChosenCredits(9, 1, 8)).toBe(8);
    expect(clampChosenCredits(Number.NaN, 2, 4)).toBe(2);
    expect(creditsCaption(4, 1, 8)).toBe("Credits: 4 (1 to 8)");
  });

  it("counts each duplicate at its own chosen value", () => {
    const plan = emptyPlan("Readings");
    const first = { ...course("CS 8982", 1, "Readings"), creditLow: 1, creditHigh: 8 };
    const second = { ...course("CS 8982", 8, "Readings"), creditLow: 1, creditHigh: 8 };
    const fixed = course("CS 2500", 4, "Fundamentals");
    plan.terms = [term("fall", "fall", 2026, [first, second, fixed])];
    expect(courseCopyLabel(plan, first)).toBe("CS 8982");
    expect(courseCopyLabel(plan, second)).toBe("CS 8982 (2)");
    expect(termCredits(plan.terms[0]!)).toBe(13);
    expect(runDegreeAudit(plan, requirements()).plannedHours).toBe(13);

    const schedule = makeSchedule([row("8982", 1, [1, 8]), row("8982", 8, [1, 8])]);
    const user = withData(plan, [schedule]);
    const changed = setDegreeRowCredits(user, plan.id, second.id, 3);
    const degree = changed.degreePlans[0]!.terms[0]!.courses;
    expect(degree.map((item) => item.credits)).toEqual([1, 3, 4]);
    expect(changed.plans[0]!.courses.map((item) => item.credits)).toEqual([1, 3]);
    expect(termCredits(changed.degreePlans[0]!.terms[0]!)).toBe(8);
    expect(setDegreeRowCredits(user, plan.id, second.id, 40).degreePlans[0]!.terms[0]!.courses[1]!.credits).toBe(8);
  });

  it("syncs one matching row in either direction and does not merge copies", () => {
    const first = { ...course("CS 6966", 2, "Practicum"), creditLow: 2, creditHigh: 4 };
    const second = { ...course("CS 6966", 4, "Practicum"), creditLow: 2, creditHigh: 4 };
    const plan = emptyPlan("Practicum");
    plan.terms = [term("fall", "fall", 2026, [first, second])];
    const schedule = makeSchedule([row("6966", 2, [2, 4]), row("6966", 4, [2, 4])]);
    const fromSchedule = setScheduleRowCredits(withData(plan, [schedule]), schedule.id, 0, 3);
    expect(fromSchedule.plans[0]!.courses.map((item) => item.credits)).toEqual([3, 4]);
    expect(fromSchedule.degreePlans[0]!.terms[0]!.courses.map((item) => item.credits)).toEqual([3, 4]);

    const plans = [makeSchedule([row("6966", 1), row("6966", 1)])];
    const synced = scheduleForDegreePlan(plans, plan.terms[0]!, "202710");
    expect(synced?.isNew).toBe(false);
    expect(plans).toHaveLength(1);
    expect(plans[0]!.courses.map((item) => item.credits)).toEqual([2, 4]);

    const created = scheduleForDegreePlan([], plan.terms[0]!, "202710");
    expect(created?.plan.courses.map((item) => item.credits)).toEqual([2, 4]);
    expect(created?.plan.courses.map((item) => item.creditHigh)).toEqual([4, 4]);

    const draft = newDegreePlanDraft("From schedule", null, [makeSchedule([row("8982", 6, [1, 8])])], () => ({
      title: "Readings",
      credits: 4,
      creditLow: 1,
      creditHigh: 8,
    }));
    expect(draft.terms[0]!.courses.map((item) => [item.credits, item.creditLow, item.creditHigh])).toEqual([[6, 1, 8]]);
  });

  it("uses the chosen value for schedule totals and overload", () => {
    const heavy = makeSchedule([row("8982", 8, [1, 8]), row("6966", 4, [2, 4]), row("2500", 8)]);
    const resolved = new ResolvedPlan(heavy, null);
    expect(resolved.credits).toEqual({ min: 20, max: 20 });
    expect(resolved.isOverCreditLimit).toBe(true);
    const inputs = courseInputsFor(heavy.courses, { course: () => null, sectionsFor: () => [] });
    expect(inputs.map((input) => [input.minCredits, input.maxCredits])).toEqual([
      [8, 8],
      [4, 4],
      [8, 8],
    ]);
  });

  it.each([[0.25, 16], [0.5, 17], [0.75, 17]])("rounds %s credits once per row for the survey and generator cap", (fraction, total) => {
    const index = CatalogIndex.build(mergeCatalog({
      term: { code: "202710", bannerDescription: "Fall" },
      fresh: [
        { subject: "CS", courseNumber: "8982", courseReferenceNumber: "10001", creditHours: 16 },
        { subject: "CS", courseNumber: "8983", courseReferenceNumber: "10002", creditHours: fraction },
      ],
    }));
    const schedule = makeSchedule([row("8982"), row("8983")]);
    expect(new ResolvedPlan(schedule, index).credits.min).toBe(16 + fraction);
    expect(schedulePreferencesContext(schedule, index)).toMatchObject({ requiredCredits: total, totalCredits: total });
    const inputs = courseInputsFor(schedule.courses, { course: index.course.bind(index), sectionsFor: index.sectionsOf.bind(index) });
    const result = generate(inputs, { ...emptyPreferences(), creditTarget: { lower: 16, upper: 16 } });
    if (total === 16) expect(result.totalFound).toBe(1);
    else expect(result.diagnostics.countProblem).toEqual({ kind: "creditsOverTarget", required: 17, limit: 16 });
  });

  it("counts a fixed pin on a variable course and the optional row's chosen credits", () => {
    const base = { subject: "CS", courseNumber: "8982" };
    const index = CatalogIndex.build(mergeCatalog({
      term: { code: "202710", bannerDescription: "Fall" },
      fresh: [
        { ...base, courseReferenceNumber: "10001", creditHourLow: 1, creditHourHigh: 4, creditHours: 4 },
        { ...base, courseReferenceNumber: "10002", creditHours: 1 },
        { ...base, courseReferenceNumber: "10003", courseNumber: "8983", creditHourLow: 1, creditHourHigh: 8, creditHours: 4 },
      ],
    }));
    const schedule = makeSchedule([{ ...row("8982"), pinnedCRN: " 10002 " }, { ...row("8983", 3), isRequired: false }]);
    const inputs = courseInputsFor(schedule.courses, { course: index.course.bind(index), sectionsFor: index.sectionsOf.bind(index) });
    expect(inputs.map(({ minCredits, maxCredits }) => [minCredits, maxCredits])).toEqual([[1, 1], [3, 3]]);
    expect(schedulePreferencesContext(schedule, index)).toMatchObject({ requiredCredits: 1, totalCredits: 4, optionalCourseCount: 1 });
  });

  it("migrates saved rows and still loads them", () => {
    const loaded = mergeUserData({
      version: 1,
      degreePlans: [
        {
          id: "plan-old",
          name: "Old",
          isPrimary: true,
          completed: [{ id: "done", label: "CS 8982", title: "Readings", credits: 5, creditLow: 1, creditHigh: 8 }],
          terms: [
            {
              id: "fall",
              season: "fall",
              year: 2026,
              courses: [
                { id: "kept", label: "CS 2500", title: "Fundamentals", credits: 4 },
                { id: "clamped", label: "CS 6966", title: "Practicum", credits: 9, creditLow: 2, creditHigh: 4 },
                { id: "missing", label: "CS 8982", title: "Readings", creditLow: 1, creditHigh: 8 },
              ],
            },
          ],
        },
      ],
      plans: [
        {
          id: "sched-old",
          name: "Fall",
          termCode: "202710",
          courses: [{ key: { subject: "CS", number: "8982" }, isRequired: true, excludedCRNs: [], colorIndex: 0, creditLow: 1, creditHigh: 8 }],
          selectedCRNs: [],
          filters: emptyPlanFilters(),
          favoriteCombinations: [],
          isPrimary: true,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    expect(loaded.degreePlans[0]!.completed[0]!.credits).toBe(5);
    const rows = loaded.degreePlans[0]!.terms[0]!.courses;
    expect(rows.map((item) => item.credits)).toEqual([4, 4, 4]);
    expect(rows[0]!.creditLow).toBeUndefined();
    expect(loaded.plans[0]!.courses[0]!.credits).toBeUndefined();
  });

  it("clamps both fixed and variable planned rows in the refreshed term only", () => {
    const readings = { ...course("CS 8982", 8, "Readings"), creditLow: 1, creditHigh: 8 };
    const practicum = { ...course("CS 6966", 3, "Practicum"), creditLow: 2, creditHigh: 4 };
    const manual = course("CS 2500", 3, "Fundamentals");
    const done = { ...course("CS 8982", 7, "Readings"), creditLow: 1, creditHigh: 8 };
    const plan = emptyPlan("Refresh");
    plan.completed = [done];
    plan.terms = [
      term("fall", "fall", 2026, [readings, practicum, manual]),
      term("spring", "spring", 2027, [{ ...course("CS 8982", 8, "Readings"), creditLow: 1, creditHigh: 8 }]),
    ];
    const schedule = makeSchedule([row("8982", 8, [1, 8]), row("6966", 3, [2, 4]), row("2500", 3)]);
    const other = makeSchedule([row("8982", 8, [1, 8])], "202730");
    other.id = "other";
    const refreshed = refreshCreditsFromCatalog(withData(plan, [schedule, other]), "202710", (key) => {
      if (key.number === "8982") return { minCredits: 1, maxCredits: 6, defaultCredits: 4 };
      if (key.number === "6966") return { minCredits: 2, maxCredits: 4, defaultCredits: 4 };
      if (key.number === "2500") return { minCredits: 4, maxCredits: 4, defaultCredits: 4 };
      return null;
    });
    const fall = refreshed.degreePlans[0]!.terms[0]!.courses;
    expect(fall.map((item) => item.credits)).toEqual([6, 3, 4]);
    expect(fall[0]!.creditHigh).toBe(6);
    expect(fall[2]!.creditLow).toBeUndefined();
    expect(refreshed.degreePlans[0]!.completed[0]!.credits).toBe(7);
    expect(refreshed.degreePlans[0]!.terms[1]!.courses[0]!.credits).toBe(8);
    expect(refreshed.plans[0]!.courses.map((item) => item.credits)).toEqual([6, 3, 4]);
    expect(refreshed.plans[1]!.courses[0]!.credits).toBe(8);
  });
});

function row(number: string, credits?: number, range?: [number, number]): PlanCourse {
  return {
    key: { subject: "CS", number },
    isRequired: true,
    excludedCRNs: [],
    colorIndex: 0,
    ...(credits != null ? { credits } : {}),
    ...(range ? { creditLow: range[0], creditHigh: range[1] } : {}),
  };
}

function makeSchedule(courses: PlanCourse[], termCode = "202710"): SchedulePlan {
  return {
    id: "sched",
    name: "Fall",
    termCode,
    courses,
    selectedCRNs: [],
    filters: emptyPlanFilters(),
    favoriteCombinations: [],
    isPrimary: true,
    createdAt: 1,
    updatedAt: 1,
  };
}

function withData(plan: ReturnType<typeof emptyPlan>, plans: SchedulePlan[]): UserData {
  return { ...emptyUserData(), degreePlans: [plan], plans };
}

describe("Swift CreditSpan", () => {
  it("normalizes reversed bounds for defaults, controls and saved choices", () => {
    expect(defaultChosenCredits({ low: 8, high: 1, creditHours: 4 })).toBe(4);
    expect(defaultChosenCredits({ low: 8, high: 1, creditHours: 10 })).toBe(1);
    expect(creditChoices(4.5, 1.5)).toEqual({ min: 2, max: 4, step: 1 });
    expect(creditsCaption(7, 4, 1)).toBe("Credits: 4 (1 to 4)");
  });

  it("keeps fractional spans in bounds and breaks ties toward the lower endpoint", () => {
    expect(clampChosenCredits(3, 0.5, 0.5)).toBe(0.5);
    expect(creditChoices(0.75, 0.25)).toEqual({ min: 0.25, max: 0.75, step: 0.5 });
    expect(clampChosenCredits(0.5, 0.25, 0.75)).toBe(0.25);
    expect(clampChosenCredits(0.6, 0.25, 0.75)).toBe(0.75);
    expect(defaultChosenCredits({ low: 1.2, high: 1.8, creditHours: 1.7 })).toBe(1.8);
    expect(clampChosenCredits(1, 1.2, 2.1)).toBe(2);
  });

  it.each([0.25, 0.75])("labels the stepper with its exact value %s", (credits) => {
    const html = renderToStaticMarkup(createElement(CreditStepper, { credits, low: 0.25, high: 0.75, onChange: () => {} }));
    const label = `Credits: ${credits} (0.25 to 0.75)`;
    expect(html).toContain(`<span>${label}</span>`);
    expect(html).toContain(`aria-label="${label}"`);
    expect(html).toContain(`value="${credits}"`);
  });

  it("clamps totals and generator inputs before refresh without writing the schedule", () => {
    const base = { subject: "CS", courseNumber: "8982" };
    const index = CatalogIndex.build(mergeCatalog({
      term: { code: "202710", bannerDescription: "Fall" },
      fresh: [
        { ...base, courseReferenceNumber: "10001", creditHours: 4 },
        { ...base, courseReferenceNumber: "10002", creditHours: 1 },
        { ...base, courseReferenceNumber: "10003", courseNumber: "2500", creditHours: 4 },
      ],
    }));
    const schedule = makeSchedule([row("2500", 3), { ...row("8982", 3), pinnedCRN: " 10002 " }]);
    expect(new ResolvedPlan(schedule, index).credits).toEqual({ min: 5, max: 5 });
    const inputs = courseInputsFor(schedule.courses, { course: index.course.bind(index), sectionsFor: index.sectionsOf.bind(index) });
    expect(inputs.map(({ minCredits, maxCredits }) => [minCredits, maxCredits])).toEqual([[4, 4], [1, 1]]);
    expect(schedule.courses.map((item) => item.credits)).toEqual([3, 3]);
  });

  it.each([
    { fields: {}, expected: 4 },
    { fields: { creditHours: 0 }, expected: 0 },
    { fields: { creditHourLow: 0, creditHourHigh: 0 }, expected: 0 },
  ])("refreshes pinned rows from Banner fields $fields", ({ fields, expected }) => {
    const crn = "10001";
    const catalog = mergeCatalog({
      term: { code: "202710", bannerDescription: "Fall" },
      fresh: [{ courseReferenceNumber: crn, subject: "CS", courseNumber: "8982", ...fields }],
    });
    const index = CatalogIndex.build(catalog);
    if (!Object.keys(fields).length) {
      expect(catalog.sections[0]).toMatchObject({ creditLow: null, creditHigh: null, creditHours: null });
      expect(catalog.courses[0]).toMatchObject({ minCredits: null, maxCredits: null });
    }
    const plan = emptyPlan("Banner");
    plan.terms = [term("fall", "fall", 2026, [{ ...course("CS 8982", 4), crn, creditLow: 1, creditHigh: 8 }])];
    const schedule = makeSchedule([{ ...row("8982", 4, [1, 8]), pinnedCRN: crn }]);
    expect(new ResolvedPlan(schedule, index).credits).toEqual({ min: expected, max: expected });
    const refreshed = refreshCreditsFromCatalog(withData(plan, [schedule]), "202710",
      index.course.bind(index), index.sectionByCRN.bind(index));
    for (const item of [refreshed.plans[0]!.courses[0]!, refreshed.degreePlans[0]!.terms[0]!.courses[0]!]) {
      expect(item.credits).toBe(expected);
      expect([item.creditLow, item.creditHigh]).toEqual(expected === 0 ? [undefined, undefined] : [1, 8]);
    }
    expect(runDegreeAudit(refreshed.degreePlans[0]!, requirements()).plannedHours).toBe(expected);
  });

  it("ignores missing spans on either side of a known section and clears stale defaults", () => {
    const term = { code: "202710", bannerDescription: "Fall" };
    const base = { subject: "CS", courseNumber: "8982" };
    const known = { ...base, courseReferenceNumber: "10001", creditHourLow: 2, creditHourHigh: 4 };
    const existing = mergeCatalog({ term, fresh: [{ ...known, creditHours: 4 }] });
    const fresh = [{ ...base, courseReferenceNumber: "10002" }, known, { ...base, courseReferenceNumber: "10003" }];
    const knowledge = new Map([["CS 8982", existing.courses[0]!]]);
    for (const source of [{ existing }, { knowledge }]) {
      const catalog = mergeCatalog({ term, fresh, ...source });
      expect(catalog.courses[0]).toMatchObject({ minCredits: 2, maxCredits: 4, defaultCredits: null });
      const schedule = makeSchedule([row("8982")]);
      expect(new ResolvedPlan(schedule, CatalogIndex.build(catalog)).credits).toEqual({ min: 2, max: 2 });
    }
  });

  it("reads changing section defaults until the user chooses credits", () => {
    const pinnedCRN = "10001";
    const schedule = makeSchedule([{ ...row("8982"), pinnedCRN }]);
    let data = withData(emptyPlan("Defaults"), [schedule]);
    for (const creditHours of [2, 4]) {
      const banner = [{ courseReferenceNumber: pinnedCRN, subject: "CS", courseNumber: "8982", creditHourLow: 2, creditHourHigh: 4, creditHours }];
      const index = CatalogIndex.build({
        version: 1, term: { code: "202710", bannerDescription: "Fall" }, generatedAt: 1, sectionsUpdatedAt: 1,
        subjects: [], campuses: [], attributes: [], sections: sectionsFromBanner(banner),
        courses: stubCourses(banner).courses.map((course) => ({ ...course, defaultCredits: 3 })),
      });
      const lookup = { course: index.course.bind(index), sectionsFor: index.sectionsOf.bind(index) };
      data = refreshCreditsFromCatalog(mergeUserData(data), "202710", lookup.course, index.sectionByCRN.bind(index));
      const plan = data.plans[0]!;
      expect(plan.courses[0]!.credits).toBeUndefined();
      expect(new ResolvedPlan(plan, index).credits).toEqual({ min: creditHours, max: creditHours });
      expect(courseInputsFor(plan.courses, lookup)[0]).toMatchObject({ minCredits: creditHours, maxCredits: creditHours });
      const edited = setScheduleRowCredits(data, plan.id, 0, 3);
      expect(new ResolvedPlan(edited.plans[0]!, index).credits).toEqual({ min: 3, max: 3 });
    }
  });

  it("refreshes each pinned copy from its own section and falls back for missing or stale pins", () => {
    const plan = emptyPlan("Sections");
    const pins = [" 10001 ", "10002", "10003", "10004", undefined];
    const rows = pins.map((crn) => ({ ...course("CS 8982", 7), crn, creditLow: 1, creditHigh: 8 }));
    plan.terms = [term("fall", "fall", 2026, rows)];
    const schedule = makeSchedule(pins.map((pinnedCRN) => ({ ...row("8982", 7, [1, 8]), pinnedCRN })));
    const key = { subject: "CS", number: "8982" };
    expect(creditMark(key, " 10001 ")).toBe(creditMark(key, "10001"));
    expect(creditMark(key, " ")).toBe(creditMark(key));
    const refreshed = refreshCreditsFromCatalog(withData(plan, [schedule]), "202710",
      () => ({ minCredits: 1, maxCredits: 6 }),
      (crn) => {
        if (crn === "10001") return { ...key, creditLow: 1, creditHigh: 3, creditHours: 2 };
        if (crn === "10002") return { ...key, creditHours: 0.5 };
        if (crn === "10003") return { ...key, number: "2500", creditHours: 4 };
        return key;
      },
    );
    const degree = refreshed.degreePlans[0]!;
    for (const courses of [degree.terms[0]!.courses, refreshed.plans[0]!.courses]) {
      expect(courses.map((item) => item.credits)).toEqual([3, 0.5, 6, 6, 6]);
      expect(courses[0]?.creditHigh).toBe(3);
      expect(courses[1]?.creditHigh).toBeUndefined();
    }
    expect(runDegreeAudit(degree, requirements()).plannedHours).toBe(21.5);
  });
});
