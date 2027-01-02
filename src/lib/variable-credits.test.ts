import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CreditStepper } from "@/components/credit-stepper";
import { CatalogIndex } from "@/lib/catalog-index";
import { mergeCatalog, sectionsFromBanner, stubCourses } from "@/lib/banner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { autofillCatalogs } from "@/lib/app-state";
import { scheduleForDegreePlan } from "@/lib/degree/plan-edit";
import { addScheduleCourses, courseCopyLabel, newDegreePlanDraft } from "@/lib/degree-logic";
import { runDegreeAudit } from "@/lib/degree/audit";
import { course, emptyPlan, requirements, term } from "@/lib/degree/swift-fixtures";
import { ResolvedPlan } from "@/lib/schedule/plan-edits";
import { courseInputsFor } from "@/lib/schedule/generator";
import { generate } from "@/lib/schedule/swift-fixtures";
import { emptyPreferences, schedulePreferencesContext } from "@/lib/preferences";
import { termCredits } from "@/lib/requirements";
import { emptyPlanFilters, emptyUserData, mergeUserData, type PlanCourse, type SchedulePlan, type UserData } from "@/lib/user";
import { refreshCreditsFromCatalog, setDegreeRowCredits, setScheduleRowCredits } from "@/lib/credit-sync";
import { clampChosenCredits, creditChoices, creditMark, creditsCaption, defaultChosenCredits, importCreditWarning } from "@/lib/variable-credits";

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

  it("syncs one matching row in either direction and does not merge copies", ({ onTestFinished }) => {
    vi.setSystemTime(new Date("2026-11-15T12:00:00-05:00"));
    onTestFinished(() => { vi.useRealTimers(); });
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

    const draft = newDegreePlanDraft("From schedule", null, [makeSchedule([row("8982", 6, [1, 8])])], () => null);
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

  it.each([
    ["202740", 1],
    ["202750", 4],
    ["202760", 2],
  ] as const)("isolates refresh and edits for %s when summer terms share a course and CRN", (code, fixed) => {
    const summers = [
      ["202740", "summerA", 1],
      ["202750", "summerFull", 4],
      ["202760", "summerB", 2],
    ] as const;
    const plan = emptyPlan("Summer");
    const crn = "10001";
    const schedules = summers.map(([id, season, credits]) => {
      const initial = id === code ? 3 : credits;
      plan.terms.push(term(id, season, 2027, [{ ...course("CS 8982", initial), crn }, course("CS 8982", initial)]));
      return { ...makeSchedule([{ ...row("8982", initial), pinnedCRN: crn }, row("8982", initial)], id), id };
    });
    const data = withData(plan, schedules);
    const refreshed = refreshCreditsFromCatalog(data, code,
      () => ({ minCredits: fixed, maxCredits: fixed }),
      () => ({ subject: "CS", number: "8982", creditHours: fixed }),
    );
    const degreeRows = refreshed.degreePlans[0]!.terms;
    for (const rows of [degreeRows, refreshed.plans]) {
      expect(rows.map(({ courses }) => courses.map((item) => item.credits))).toEqual([[1, 1], [4, 4], [2, 2]]);
    }

    const courseId = degreeRows.find((semester) => semester.id === code)!.courses[0]!.id;
    const fromDegree = setDegreeRowCredits(refreshed, plan.id, courseId, 3);
    const fromSchedule = setScheduleRowCredits(refreshed, code, 0, 3);
    const expected = summers.map(([id, , credits]) => [id === code ? 3 : credits, credits]);
    for (const rows of [fromDegree.plans, fromSchedule.degreePlans[0]!.terms]) {
      expect(rows.map(({ courses }) => courses.map((item) => item.credits))).toEqual(expected);
    }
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

describe("schedule credits in degree autofill", () => {
  const base = { subject: "CS", courseNumber: "8982", courseTitle: "Readings" };
  const fall = CatalogIndex.build(mergeCatalog({
    term: { code: "202710", bannerDescription: "Fall" },
    fresh: [
      { ...base, courseReferenceNumber: "10001", creditHourLow: 2, creditHourHigh: 4, creditHours: 4 },
      { ...base, courseReferenceNumber: "10002", creditHours: 1 },
      { ...base, courseReferenceNumber: "10003", courseNumber: "2500", creditHours: 4 },
    ],
  }));

  beforeEach(() => {
    vi.setSystemTime(new Date("2026-11-15T12:00:00-05:00"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("skips ended terms before fetching, matching completed work or creating semesters", async () => {
    vi.setSystemTime(new Date("2026-12-27T12:00:00-05:00"));
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    const schedules = [makeSchedule([row("4535", 4)]), makeSchedule([row("8982")], "invalid")];
    const draft = emptyPlan("Existing");
    draft.completed = [course("CS 4535", 0)];
    const original = structuredClone(draft);
    expect((await autofillCatalogs(schedules, null)).size).toBe(0);
    expect((await autofillCatalogs(schedules, fall)).size).toBe(0);
    expect(request).not.toHaveBeenCalled();
    const lookup = vi.fn();
    addScheduleCourses(draft, schedules, lookup);
    expect(lookup).not.toHaveBeenCalled();
    expect(draft).toEqual(original);
    expect(runDegreeAudit(draft, requirements()).completedHours).toBe(0);
  });

  it.each([4, undefined])("keeps a withdrawal and a planned retake separate across reloads (choice %s)", (credits) => {
    const draft = emptyPlan("Retake");
    const withdrawal = course("CS 4535", 0);
    draft.completed = [{ ...withdrawal }];
    const spring = CatalogIndex.build(mergeCatalog({
      term: { code: "202730", bannerDescription: "Spring" },
      fresh: [{ ...base, courseNumber: "4535", courseReferenceNumber: "10004", creditHourLow: 1, creditHourHigh: 4, creditHours: 3 }],
    }));
    let data = withData(draft, [makeSchedule([row("4535", credits)], "202730")]);
    let retakeId: string | undefined;
    for (let pass = 0; pass < 2; pass++) {
      addScheduleCourses(data.degreePlans[0]!, data.plans, () => spring);
      data = mergeUserData(JSON.parse(JSON.stringify(data)));
      const plan = data.degreePlans[0]!;
      expect(plan.completed).toEqual([withdrawal]);
      expect(plan.terms).toMatchObject([{ season: "spring", year: 2027, courses: [{ credits: credits ?? 3, key: withdrawal.key }] }]);
      const retake = plan.terms[0]!.courses[0]!;
      retakeId ??= retake.id;
      expect(retake.id).toBe(retakeId);
      expect(retake.id).not.toBe(withdrawal.id);
      expect(runDegreeAudit(plan, requirements())).toMatchObject({ completedHours: 0, plannedHours: credits ?? 3 });
    }
  });

  it("keeps the last moment of the term in campus time eligible", () => {
    const schedules = [makeSchedule([row("8982", 4)])];
    vi.setSystemTime(new Date("2026-12-24T04:59:59Z"));
    expect(newDegreePlanDraft("Current", null, schedules, () => fall).terms).toHaveLength(1);
    vi.setSystemTime(new Date("2026-12-24T05:00:00Z"));
    expect(newDegreePlanDraft("Ended", null, schedules, () => fall).terms).toHaveLength(0);
  });

  it("loads the other primary term before resolving its unset choice", async () => {
    const spring = mergeCatalog({
      term: { code: "202730", bannerDescription: "Spring" },
      fresh: [{ ...base, courseReferenceNumber: "10001", creditHourLow: 1, creditHourHigh: 3, creditHours: 2 }],
    });
    const request = vi.fn(async () => Response.json(spring));
    vi.stubGlobal("fetch", request);
    const schedules = [
      makeSchedule([row("8982")]),
      makeSchedule([row("8982", undefined, [1, 3])], "202730"),
      { ...makeSchedule([row("8982")], "202740"), isPrimary: false },
    ];
    const catalogs = await autofillCatalogs(schedules, fall);
    const draft = newDegreePlanDraft("Two terms", null, schedules, (code) => catalogs.get(code));
    expect(request).toHaveBeenCalledExactlyOnceWith("/api/catalog/202730");
    expect(draft.terms.map((item) => item.courses[0])).toMatchObject([
      { credits: 4, creditLow: 1, creditHigh: 4 },
      { credits: 2, creditLow: 1, creditHigh: 3 },
    ]);
    expect(schedules[1]!.courses[0]!.credits).toBeUndefined();
    expect(runDegreeAudit(draft, requirements()).plannedHours).toBe(6);
  });

  it("falls back within saved bounds when the catalog is unavailable", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
    const schedules = [makeSchedule([row("8982", undefined, [1, 3])], "202730")];
    const catalogs = await autofillCatalogs(schedules, fall);
    expect(catalogs.has("202730")).toBe(false);
    const draft = newDegreePlanDraft("Offline", null, schedules, (code) => catalogs.get(code));
    expect(draft.terms[0]!.courses[0]).toMatchObject({ credits: 1, creditLow: 1, creditHigh: 3 });
  });

  it("uses the matched row's range offline so the control and audit agree across reloads", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
    const schedules = [makeSchedule([row("8982", 4)], "202730")];
    const catalogs = await autofillCatalogs(schedules, fall);
    const draft = emptyPlan("Saved range");
    const existing = { ...course("CS 8982", 2), creditLow: 1, creditHigh: 3 };
    draft.terms = [term("spring", "spring", 2027, [existing])];
    addScheduleCourses(draft, schedules, (code) => catalogs.get(code));
    const saved = withData(draft, schedules);
    for (const data of [saved, mergeUserData(JSON.parse(JSON.stringify(saved)))]) {
      const plan = data.degreePlans[0]!;
      const rows = plan.terms[0]!.courses;
      expect(rows).toMatchObject([{ id: existing.id, credits: 3, creditLow: 1, creditHigh: 3 }]);
      expect(data.plans[0]!.courses[0]!.credits).toBe(4);
      expect(runDegreeAudit(plan, requirements()).plannedHours).toBe(3);
      const { credits, creditLow, creditHigh } = rows[0]!;
      const control = createElement(CreditStepper, { credits, low: creditLow!, high: creditHigh!, onChange: () => {} });
      expect(renderToStaticMarkup(control)).toContain('value="3"');
    }
  });

  it("uses saved bounds consistently for an unset choice when all fresh credit fields disappear", () => {
    const index = CatalogIndex.build(mergeCatalog({
      existing: fall.catalog,
      term: fall.catalog.term,
      fresh: [{ ...base, courseReferenceNumber: "10001" }],
    }));
    const schedule = makeSchedule([{ ...row("8982", undefined, [1, 3]), pinnedCRN: "10001" }]);
    const draft = newDegreePlanDraft("No new bounds", null, [schedule], () => index);
    expect(draft.terms[0]!.courses[0]).toMatchObject({ credits: 1, creditLow: 1, creditHigh: 3 });
    expect(new ResolvedPlan(schedule, index).credits).toEqual({ min: 1, max: 1 });
    expect(schedulePreferencesContext(schedule, index)).toMatchObject({ requiredCredits: 1, totalCredits: 1 });
    expect(schedule.courses[0]!.credits).toBeUndefined();
  });

  it("imports a sole generated CRN with section bounds unless a manual pin wins", () => {
    const plan = makeSchedule([row("8982", undefined, [1, 8])]);
    plan.selectedCRNs = ["10003", "10002"];
    const fromSchedule = () => newDegreePlanDraft("Sections", null, [plan], () => fall).terms[0]!.courses;
    const [fixed] = fromSchedule();
    expect(fixed).toMatchObject({ crn: "10002", credits: 1 });
    expect(fixed?.creditHigh).toBeUndefined();
    expect(plan.courses[0]?.pinnedCRN).toBeUndefined();
    plan.courses[0]!.pinnedCRN = " 10001 ";
    expect(fromSchedule()[0]).toMatchObject({ crn: "10001", credits: 4, creditLow: 2, creditHigh: 4 });
  });

  it.each([undefined, 4])("reconciles a generated row across failure, recovery and failure (choice %s)", (credits) => {
    const schedule = makeSchedule([row("8982", credits)]);
    schedule.selectedCRNs = ["10002"];
    let data = withData(emptyPlan("Retry"), [schedule]);
    let id: string | undefined;
    for (const [catalog, expected] of [[null, 4], [fall, 1], [null, 1], [fall, 1]] as const) {
      addScheduleCourses(data.degreePlans[0]!, data.plans, () => catalog);
      data = mergeUserData(JSON.parse(JSON.stringify(data)));
      const plan = data.degreePlans[0]!;
      const rows = plan.terms[0]!.courses;
      id ??= rows[0]!.id;
      expect(rows).toMatchObject([{ id, credits: expected }]);
      expect(rows[0]!.crn).toBe(expected === 1 ? "10002" : undefined);
      expect(runDegreeAudit(plan, requirements()).plannedHours).toBe(expected);
    }
  });

  it("keeps an intentional repeat separate when a generated choice goes offline", () => {
    const schedule = makeSchedule([row("8982", 4)]);
    schedule.selectedCRNs = ["10002"];
    const draft = emptyPlan("Repeated readings");
    const separate = course("CS 8982", 3, "Other readings");
    draft.terms = [term("fall", "fall", 2026, [{ ...separate }])];
    addScheduleCourses(draft, [schedule], () => fall);
    const id = draft.terms[0]!.courses[1]!.id;
    for (const catalog of [null, fall]) {
      addScheduleCourses(draft, [schedule], () => catalog);
      expect(draft.terms[0]!.courses).toMatchObject([separate, { id, crn: "10002", credits: 1 }]);
      expect(runDegreeAudit(draft, requirements()).plannedHours).toBe(4);
    }
  });

  it.each(["sibling pin", "optional course", "completed course"])("matches online autofill after an offline start (%s)", (scenario) => {
    const pinned = scenario === "sibling pin";
    const completed = scenario === "completed course";
    const schedule = makeSchedule([
      { ...row("2500"), pinnedCRN: pinned ? " 10003 " : undefined },
      { ...row("8982"), isRequired: scenario !== "optional course" },
    ]);
    schedule.selectedCRNs = ["10003"];
    const draft = emptyPlan("Other selection");
    const existing = course("CS 8982", 3);
    const sibling = { ...course("CS 2500", 4), crn: "10003" };
    draft.terms = [term("fall", "fall", 2026, completed ? [sibling] : [sibling, existing])];
    if (completed) draft.completed = [existing];
    const online = structuredClone(draft);
    addScheduleCourses(online, [schedule], () => fall);

    addScheduleCourses(draft, [schedule], () => null);
    expect(draft.terms[0]!.courses).toHaveLength(completed ? 1 : 2);
    expect(existing.credits).toBe(3);
    expect(existing.autofillScheduleId).toBe(pinned ? schedule.id : undefined);
    for (let pass = 0; pass < 2; pass++) {
      addScheduleCourses(draft, [schedule], () => fall);
      expect(draft.terms).toEqual(online.terms);
      expect(draft.completed).toEqual(online.completed);
    }
  });

  it.each([["10001", "same section"], ["10002", "different section"]])("matches online autofill when the offline row came from another schedule (%s, %s)", (crn) => {
    const schedule = { ...makeSchedule([row("8982")]), id: "schedB", selectedCRNs: [crn] };
    const draft = emptyPlan("Other schedule");
    const existing = { ...course("CS 8982", 4), crn: "10001", autofillScheduleId: "schedA" };
    draft.terms = [term("fall", "fall", 2026, [existing])];
    const online = structuredClone(draft);
    addScheduleCourses(online, [schedule], () => fall);
    // New rows get random IDs, so compare everything else.
    const withoutNewIds = (terms: typeof draft.terms) => terms.map((item) => ({
      ...item,
      courses: item.courses.map((row) => (row.id === existing.id ? row : { ...row, id: "new" })),
    }));

    addScheduleCourses(draft, [schedule], () => null);
    expect(draft.terms[0]!.courses).toHaveLength(1);
    expect(draft.terms[0]!.courses[0]).toMatchObject({ id: existing.id, crn: "10001", credits: 4, autofillScheduleId: "schedA" });
    for (let pass = 0; pass < 2; pass++) {
      addScheduleCourses(draft, [schedule], () => fall);
      expect(withoutNewIds(draft.terms)).toEqual(withoutNewIds(online.terms));
      expect(runDegreeAudit(draft, requirements()).plannedHours).toBe(runDegreeAudit(online, requirements()).plannedHours);
    }
    expect(draft.terms[0]!.courses).toHaveLength(crn === "10001" ? 1 : 2);
  });

  it.each([4, undefined])("keeps an untagged planned repeat separate across offline-first autofill and recovery (choice %s)", (credits) => {
    const schedule = makeSchedule([row("8982", credits)]);
    schedule.selectedCRNs = ["10002"];
    const draft = emptyPlan("Offline first");
    const manual = course("CS 8982", 3, "Other readings");
    draft.terms = [term("fall", "fall", 2026, [{ ...manual }])];
    let data = withData(draft, [schedule]);
    let generatedId: string | undefined;
    for (const [catalog, expected] of [[null, 0], [fall, 1], [null, 1]] as const) {
      addScheduleCourses(data.degreePlans[0]!, data.plans, () => catalog);
      data = mergeUserData(JSON.parse(JSON.stringify(data)));
      const plan = data.degreePlans[0]!;
      const rows = plan.terms[0]!.courses;
      expect(rows).toHaveLength(expected ? 2 : 1);
      expect(rows[0]).toMatchObject({ id: manual.id, credits: 3 });
      expect(rows[0]!.crn).toBeUndefined();
      expect(rows[0]!.autofillScheduleId).toBeUndefined();
      expect(runDegreeAudit(plan, requirements()).plannedHours).toBe(3 + expected);
      if (!expected) continue;
      const generated = rows[1]!;
      generatedId ??= generated.id;
      expect(generated.id).toBe(generatedId);
      expect(generated.autofillScheduleId).toBe(schedule.id);
      expect(generated.credits).toBe(expected);
      expect(generated.crn).toBe("10002");
    }
  });

  it("keeps a positive-credit completed repeat separate across offline-first autofill and recovery", () => {
    const schedule = makeSchedule([row("8982", 4)]);
    schedule.selectedCRNs = ["10002"];
    const draft = emptyPlan("Completed repeat");
    const completed = course("CS 8982", 3, "Earlier readings");
    draft.completed = [{ ...completed }];
    let data = withData(draft, [schedule]);
    let generatedId: string | undefined;
    for (const [catalog, expected] of [[null, 0], [fall, 1], [null, 1]] as const) {
      addScheduleCourses(data.degreePlans[0]!, data.plans, () => catalog);
      data = mergeUserData(JSON.parse(JSON.stringify(data)));
      const plan = data.degreePlans[0]!;
      expect(plan.completed).toMatchObject([{ id: completed.id, credits: 3 }]);
      expect(plan.completed[0]!.crn).toBeUndefined();
      expect(plan.completed[0]!.autofillScheduleId).toBeUndefined();
      const rows = plan.terms[0]!.courses;
      expect(rows).toHaveLength(expected ? 1 : 0);
      expect(runDegreeAudit(plan, requirements())).toMatchObject({ completedHours: 3, plannedHours: expected });
      if (!expected) continue;
      const generated = rows[0]!;
      generatedId ??= generated.id;
      expect(generated.id).toBe(generatedId);
      expect(generated.autofillScheduleId).toBe(schedule.id);
      expect(generated.credits).toBe(expected);
      expect(generated.crn).toBe("10002");
    }
  });

  it("remembers a matched variable section and its limits on an offline retry", () => {
    const plan = makeSchedule([row("8982")]);
    plan.selectedCRNs = ["10001"];
    const draft = emptyPlan("Existing");
    const existing = { ...course("CS 8982", 3), crn: "10001", creditLow: 2, creditHigh: 4 };
    draft.terms = [term("fall", "fall", 2026, [{ ...existing }])];
    addScheduleCourses(draft, [plan], () => fall);
    expect(draft.terms[0]!.courses).toMatchObject([existing]);
    plan.courses[0]!.credits = 1;
    addScheduleCourses(draft, [plan], () => null);
    expect(draft.terms[0]!.courses).toMatchObject([{ ...existing, credits: 2 }]);
  });

  it.each([undefined, 4])("uses the active generated section for totals and repeated autofill (choice %s)", (credits) => {
    const plan = makeSchedule([row("8982", credits, [1, 4])]);
    const draft = emptyPlan("Active week");
    let id: string | undefined;
    for (const [crn, expected] of [["10002", 1], ["10001", 4], ["10002", 1]] as const) {
      plan.selectedCRNs = [crn];
      const resolved = new ResolvedPlan(plan, fall);
      expect(resolved.credits).toEqual({ min: expected, max: expected });
      expect(schedulePreferencesContext(plan, fall)).toMatchObject({ requiredCredits: expected, totalCredits: expected });
      addScheduleCourses(draft, [plan], () => fall);
      const rows = draft.terms[0]!.courses;
      id ??= rows[0]!.id;
      expect(rows).toMatchObject([{ id, crn, credits: expected }]);
      expect(rows[0]!.creditLow).toBe(expected === 1 ? undefined : 2);
      expect(runDegreeAudit(draft, requirements()).plannedHours).toBe(expected);
      expect(plan.courses[0]!.pinnedCRN).toBeUndefined();
    }
    plan.courses[0]!.pinnedCRN = " 10001 ";
    expect(new ResolvedPlan(plan, fall).credits.min).toBe(4);
    expect(schedulePreferencesContext(plan, fall).totalCredits).toBe(4);
    addScheduleCourses(draft, [plan], () => fall);
    expect(draft.terms[0]!.courses).toMatchObject([{ id, crn: "10001", credits: 4 }]);
  });

  it("does not guess a section for ambiguous selections or sibling rows", () => {
    const plan = makeSchedule([row("8982")]);
    plan.selectedCRNs = ["10001", "10002"];
    const fromSchedule = () => newDegreePlanDraft("Sections", null, [plan], () => fall).terms[0]!.courses;
    expect(fromSchedule()[0]?.crn).toBeUndefined();
    expect(new ResolvedPlan(plan, fall).entries[0]?.chosenSection).toBeUndefined();
    expect(new ResolvedPlan(plan, fall).credits.min).toBe(4);
    plan.selectedCRNs = ["10002"];
    plan.courses.push(row("8982", 3));
    expect(fromSchedule().map((item) => [item.crn, item.credits])).toEqual([[undefined, 4], [undefined, 3]]);
    expect(new ResolvedPlan(plan, fall).credits.min).toBe(7);
  });

  it("syncs edits for the active generated section without touching a separate unpinned attempt", () => {
    const plan = makeSchedule([row("8982", 4)]);
    plan.selectedCRNs = ["10001"];
    const draft = emptyPlan("Sync");
    draft.terms = [term("fall", "fall", 2026, [course("CS 8982", 2)])];
    addScheduleCourses(draft, [plan], () => fall);
    const sectionOf = (crn: string) => fall.sectionByCRN(crn);
    const refresh = (data: UserData) => refreshCreditsFromCatalog(data, plan.termCode, (key) => fall.course(key), sectionOf);
    const data = refresh(withData(draft, [plan]));
    expect(data.plans[0]!.courses[0]).toMatchObject({ creditLow: 2, creditHigh: 4 });
    const fromSchedule = setScheduleRowCredits(data, plan.id, 0, 3, "10001");
    const rows = fromSchedule.degreePlans[0]!.terms[0]!.courses;
    expect(rows.map((item) => item.credits)).toEqual([2, 3]);
    expect(setDegreeRowCredits(fromSchedule, draft.id, rows[0]!.id, 4, sectionOf).plans[0]!.courses[0]!.credits).toBe(3);
    const fromDegree = setDegreeRowCredits(fromSchedule, draft.id, rows[1]!.id, 4, sectionOf);
    expect(fromDegree.plans[0]!.courses[0]!.credits).toBe(4);
    fromDegree.plans[0]!.selectedCRNs = ["10002"];
    const fixed = refresh(fromDegree);
    const saved = mergeUserData(JSON.parse(JSON.stringify(fixed)));
    expect(saved.plans[0]!.courses[0]!.credits).toBe(1);
    expect(saved.plans[0]!.courses[0]!.creditHigh).toBeUndefined();
    expect(setDegreeRowCredits(saved, draft.id, rows[1]!.id, 3, sectionOf).plans[0]!.courses[0]!.credits).toBe(1);
  });

  it("keeps edits on the right repeat when a saved generated row still has no CRN", () => {
    const schedule = makeSchedule([row("8982", 4, [1, 4])]);
    schedule.selectedCRNs = ["10001"];
    const draft = emptyPlan("Saved offline");
    const manual = { ...course("CS 8982", 3), creditLow: 1, creditHigh: 4 };
    const generated = { ...course("CS 8982", 4), creditLow: 1, creditHigh: 4, autofillScheduleId: schedule.id };
    draft.terms = [term("fall", "fall", 2026, [manual, generated])];
    const saved = withData(draft, [schedule]);
    const first = setDegreeRowCredits(saved, draft.id, manual.id, 2);
    expect.soft(first.plans[0]).toEqual(schedule);
    const second = setDegreeRowCredits(first, draft.id, generated.id, 3);
    expect.soft(second.plans[0]!.courses[0]!.credits).toBe(3);
    const edited = setScheduleRowCredits(second, schedule.id, 0, 4);
    expect.soft(edited.degreePlans[0]!.terms[0]!.courses.map((item) => item.credits)).toEqual([2, 4]);
    addScheduleCourses(second.degreePlans[0]!, second.plans, () => fall);
    expect(second.degreePlans[0]!.terms[0]!.courses).toMatchObject([
      { id: manual.id, credits: 2 }, { id: generated.id, crn: "10001", credits: 3 },
    ]);
  });

  it("syncs a credit edit on a second pinned section and keeps it through the next autofill", () => {
    const ranged = CatalogIndex.build(mergeCatalog({
      term: { code: "202710", bannerDescription: "Fall" },
      fresh: ["10001", "10002"].map((courseReferenceNumber) => ({ ...base, courseReferenceNumber, creditHourLow: 1, creditHourHigh: 4, creditHours: 4 })),
    }));
    const schedule = makeSchedule([row("8982", undefined, [1, 4])]);
    schedule.selectedCRNs = ["10001"];
    const draft = emptyPlan("Two sections");
    addScheduleCourses(draft, [schedule], () => ranged);
    const first = draft.terms[0]!.courses[0]!;
    expect(first).toMatchObject({ crn: "10001", autofillScheduleId: schedule.id });
    schedule.courses = [
      { ...row("8982", 4, [2, 4]), pinnedCRN: "10001" },
      { ...row("8982", 4, [2, 4]), pinnedCRN: "10002" },
    ];
    schedule.selectedCRNs = ["10001", "10002"];
    addScheduleCourses(draft, [schedule], () => ranged);
    const rows = draft.terms[0]!.courses;
    expect(rows).toMatchObject([{ id: first.id, crn: "10001" }, { crn: "10002" }]);
    expect(rows[0]!.autofillScheduleId).toBeUndefined();

    const sectionOf = (crn: string) => ranged.sectionByCRN(crn);
    const edited = setDegreeRowCredits(withData(draft, [schedule]), draft.id, rows[1]!.id, 2, sectionOf);
    expect(edited.plans[0]!.courses.map((item) => item.credits)).toEqual([4, 2]);
    addScheduleCourses(edited.degreePlans[0]!, edited.plans, () => ranged);
    expect(edited.degreePlans[0]!.terms[0]!.courses.map((item) => item.credits)).toEqual([4, 2]);
    expect(setScheduleRowCredits(edited, schedule.id, 0, 3).degreePlans[0]!.terms[0]!.courses.map((item) => item.credits)).toEqual([3, 2]);
  });

  it("syncs a pinned sibling credit edit while another row stays linked to the schedule", () => {
    const ranged = CatalogIndex.build(mergeCatalog({
      term: { code: "202710", bannerDescription: "Fall" },
      fresh: ["10001", "10002"].map((courseReferenceNumber) => ({ ...base, courseReferenceNumber, creditHourLow: 1, creditHourHigh: 4, creditHours: 4 })),
    }));
    const schedule = makeSchedule([
      { ...row("8982", 4, [1, 4]), pinnedCRN: "10001" },
      { ...row("8982", 4, [1, 4]), pinnedCRN: "10002" },
      row("8982", 4, [1, 4]),
    ]);
    schedule.selectedCRNs = ["10001", "10002"];
    const linked = { ...course("CS 8982", 4), crn: "10001", creditLow: 1, creditHigh: 4, autofillScheduleId: schedule.id };
    const pinnedSibling = { ...course("CS 8982", 4), crn: "10002", creditLow: 1, creditHigh: 4 };
    const unpinnedSibling = { ...course("CS 8982", 4), creditLow: 1, creditHigh: 4 };
    const blankCrnSibling = { ...course("CS 8982", 4), crn: "   ", creditLow: 1, creditHigh: 4 };
    const draft = emptyPlan("Linked sibling");
    draft.terms = [term("fall", "fall", 2026, [linked, pinnedSibling, unpinnedSibling])];
    const data = withData(draft, [schedule]);
    const sectionOf = (crn: string) => ranged.sectionByCRN(crn);

    expect(data.degreePlans[0]!.terms[0]!.courses[0]!.autofillScheduleId).toBe(schedule.id);

    const editedPinned = setDegreeRowCredits(data, draft.id, pinnedSibling.id, 2, sectionOf);
    expect(editedPinned.degreePlans[0]!.terms[0]!.courses[1]!.credits).toBe(2);
    expect(editedPinned.plans[0]!.courses.map((item) => item.credits)).toEqual([4, 2, 4]);

    const paddedDraft = {
      ...draft,
      terms: [term("fall", "fall", 2026, [linked, { ...pinnedSibling, crn: " 10002 " }])],
    };
    const editedPadded = setDegreeRowCredits(withData(paddedDraft, [schedule]), paddedDraft.id, pinnedSibling.id, 3, sectionOf);
    expect(editedPadded.plans[0]!.courses.map((item) => item.credits)).toEqual([4, 3, 4]);

    const editedUnpinned = setDegreeRowCredits(data, draft.id, unpinnedSibling.id, 3, sectionOf);
    expect(editedUnpinned.degreePlans[0]!.terms[0]!.courses[2]!.credits).toBe(3);
    expect(editedUnpinned.plans[0]).toEqual(schedule);

    const blankDraft = {
      ...draft,
      terms: [term("fall", "fall", 2026, [linked, blankCrnSibling])],
    };
    const editedBlank = setDegreeRowCredits(withData(blankDraft, [schedule]), blankDraft.id, blankCrnSibling.id, 3, sectionOf);
    expect(editedBlank.degreePlans[0]!.terms[0]!.courses[1]!.credits).toBe(3);
    expect(editedBlank.plans[0]).toEqual(schedule);
  });

  it("writes degree edits through only when the generated section is uniquely resolved", () => {
    const schedule = makeSchedule([row("8982", 4, [1, 4])]);
    schedule.selectedCRNs = ["10001"];
    const draft = newDegreePlanDraft("Generated", null, [schedule], () => fall);
    const generated = draft.terms[0]!.courses[0]!;
    const data = withData(draft, [schedule]);
    const sectionOf = (crn: string, code: string) => code === fall.catalog.term.code ? fall.sectionByCRN(crn) : null;

    schedule.selectedCRNs = ["10001", "10002"];
    for (const lookup of [sectionOf, undefined]) {
      const edited = setDegreeRowCredits(data, draft.id, generated.id, 3, lookup);
      expect(edited.degreePlans[0]!.terms[0]!.courses[0]!.credits).toBe(3);
      expect(edited.plans[0]).toEqual(schedule);
    }

    // A second selection for a different course leaves exactly one matching section.
    schedule.selectedCRNs = ["10001", "10003"];
    const unique = setDegreeRowCredits(data, draft.id, generated.id, 3, sectionOf);
    expect(unique.plans[0]!.courses[0]).toMatchObject({ credits: 3, creditLow: 2, creditHigh: 4 });
  });

  it("updates a matched generated section only for an explicit choice and keeps its identity", () => {
    const draft = emptyPlan("Existing");
    const existing = { ...course("CS 8982", 3), crn: " 10002 ", creditLow: 1, creditHigh: 8 };
    draft.terms = [term("fall", "fall", 2026, [existing])];
    const plan = makeSchedule([row("8982", undefined, [1, 8])]);
    plan.selectedCRNs = ["10002"];
    addScheduleCourses(draft, [plan], () => fall);
    expect(draft.terms[0]!.courses[0]!.credits).toBe(3);
    plan.courses[0]!.credits = 6;
    addScheduleCourses(draft, [plan], () => fall);
    expect(draft.terms[0]!.courses).toMatchObject([{ id: existing.id, credits: 1 }]);
    expect(draft.terms[0]!.courses[0]!.creditHigh).toBeUndefined();
  });

  it.each(["explicit choice", "changed section", "offline choice"])("clears the import flag when autofill replaces printed hours (%s)", (scenario) => {
    const schedule = makeSchedule([row("8982", scenario === "changed section" ? undefined : 3)]);
    schedule.selectedCRNs = ["10001"];
    const imported = {
      ...course("CS 8982", 1.5), creditsFromImport: true, creditLow: 1, creditHigh: 4,
      crn: scenario === "changed section" ? "10002" : "10001",
      autofillScheduleId: schedule.id,
    };
    const draft = emptyPlan("Imported");
    draft.terms = [term("fall", "fall", 2026, [imported])];
    addScheduleCourses(draft, [schedule], () => scenario === "offline choice" ? null : fall);
    expect(imported.credits).toBe(scenario === "changed section" ? 4 : 3);
    expect.soft(imported.creditsFromImport).toBeUndefined();
    const refreshed = refreshCreditsFromCatalog(withData(draft, [schedule]), "202710", () => ({ minCredits: 5, maxCredits: 6 }));
    const updated = refreshed.degreePlans[0]!.terms[0]!.courses[0]!;
    expect(updated.credits).toBe(5);
    expect(importCreditWarning(updated)).toBeNull();
  });

  it("pairs explicit repeated choices with planned then completed rows once each", () => {
    const source = emptyPlan("Source");
    source.terms = [term("fall", "fall", 2026, [course("CS 8982", 1)])];
    source.completed = [course("CS 8982", 1)];
    const plan = makeSchedule([row("8982", 2), row("8982", 3), row("8982", 8)]);
    const draft = newDegreePlanDraft("Copy", source, [plan], () => fall);
    expect(draft.terms[0]!.courses.map((item) => item.credits)).toEqual([2, 4]);
    expect(draft.completed[0]!.credits).toBe(3);
    expect(source.completed[0]!.credits).toBe(1);
  });
});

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
    expect(importCreditWarning({ ...course("CS 8982", credits), creditsFromImport: true, creditLow: 0.25, creditHigh: 0.75 })).toBeNull();
    const html = renderToStaticMarkup(createElement(CreditStepper, { credits, low: 0.25, high: 0.75, onChange: () => {} }));
    const label = `Credits: ${credits} (0.25 to 0.75)`;
    expect(html).toContain(`<span>${label}</span>`);
    expect(html).toContain(`aria-label="${label}"`);
    expect(html).toContain(`<option value="${credits}" selected="">${credits}</option>`);
  });

  it("shows an imported value between endpoints until the user picks a valid value", () => {
    const imported = { ...course("CS 8982", 0.5), creditsFromImport: true, creditLow: 0.25, creditHigh: 0.75 };
    expect(importCreditWarning(imported)).toContain("0.25 or 0.75 credits");
    const html = renderToStaticMarkup(createElement(CreditStepper, {
      credits: imported.credits, creditsFromImport: true, low: 0.25, high: 0.75, onChange: () => {},
    }));
    expect(html).toContain('aria-label="Credits: 0.5 (0.25 to 0.75)"');
    expect(html).toContain('<option disabled="" value="0.5" selected="">0.5</option>');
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
