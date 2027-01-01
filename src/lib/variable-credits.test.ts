import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CreditStepper } from "@/components/credit-stepper";
import { scheduleForDegreePlan } from "@/lib/degree/plan-edit";
import { courseCopyLabel, newDegreePlanDraft } from "@/lib/degree-logic";
import { runDegreeAudit } from "@/lib/degree/audit";
import { course, emptyPlan, requirements, term } from "@/lib/degree/swift-fixtures";
import { ResolvedPlan } from "@/lib/schedule/plan-edits";
import { courseInputsFor } from "@/lib/schedule/generator";
import { termCredits } from "@/lib/requirements";
import { emptyPlanFilters, emptyUserData, mergeUserData, type PlanCourse, type SchedulePlan, type UserData } from "@/lib/user";
import { refreshCreditsFromCatalog, setDegreeRowCredits, setScheduleRowCredits } from "@/lib/credit-sync";
import { arrowKeyCredits, clampChosenCredits, creditsCaption, defaultChosenCredits, scheduleCreditChoice, stepChosenCredits } from "@/lib/variable-credits";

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

  it("keeps fixed fractional credits and the nearer endpoint when no whole number fits", () => {
    expect(clampChosenCredits(1, 0.5, 0.5)).toBe(0.5);
    expect(clampChosenCredits(1.4, 1.25, 1.75)).toBe(1.25);
    expect(clampChosenCredits(1.7, 1.25, 1.75)).toBe(1.75);
    expect(clampChosenCredits(Number.NaN, 1.25, 1.75)).toBe(1.25);
    expect(defaultChosenCredits({ low: 1.25, high: 1.75, creditHours: 1.6 })).toBe(1.75);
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

  it.each(["12345", undefined])("clamps the edit but keeps catalog bounds on both rows with pin %s", (crn) => {
    const plan = emptyPlan("Readings");
    const reading = { ...course("CS 8982", 8, "Readings"), crn, creditLow: 1, creditHigh: 8, creditsFromImport: true };
    plan.terms = [term("fall", "fall", 2026, [reading])];
    const schedule = makeSchedule([{ ...row("8982", 8, [1, 8]), pinnedCRN: reading.crn }]);
    schedule.selectedCRNs = ["12345"];
    const updated = setScheduleRowCredits(withData(plan, [schedule]), schedule.id, 0, 8, { low: 2, high: 4 });
    const expected = { credits: 4, creditLow: 1, creditHigh: 8 };
    expect(updated.plans[0].courses[0]).toMatchObject(expected);
    expect(updated.degreePlans[0].terms[0].courses[0]).toMatchObject(expected);
    expect(updated.degreePlans[0].terms[0].courses[0].creditsFromImport).toBeUndefined();
    const widened = setScheduleRowCredits(updated, schedule.id, 0, 7, { low: 1, high: 8 });
    expect(widened.plans[0].courses[0].credits).toBe(7);
    expect(widened.degreePlans[0].terms[0].courses[0].credits).toBe(7);
  });

  it.each([
    [2.5, 2.75, 2.5],
    [1.5, 1.75, 1.5],
    [1.25, 1.75, 1.75],
  ])("keeps a %s to %s section's %s credits on both rows through reload and refresh", (low, high, credits) => {
    const plan = emptyPlan("Readings");
    const catalog = { minCredits: 0, maxCredits: 8 };
    const reading = { ...course("CS 8982", 8, "Readings"), crn: "12345", creditLow: 0, creditHigh: 8 };
    plan.terms = [term("fall", "fall", 2026, [reading])];
    const schedule = makeSchedule([{ ...row("8982", 8, [0, 8]), pinnedCRN: reading.crn }]);
    schedule.selectedCRNs = [reading.crn];
    const saved = setScheduleRowCredits(withData(plan, [schedule]), schedule.id, 0, credits, { low, high });
    const loaded = mergeUserData(JSON.parse(JSON.stringify(saved)));
    const refreshed = refreshCreditsFromCatalog(loaded, schedule.termCode, () => catalog);
    for (const data of [saved, loaded, refreshed]) {
      const scheduled = data.plans[0].courses[0];
      const expected = { credits, creditLow: 0, creditHigh: 8 };
      expect(scheduled).toMatchObject(expected);
      expect(data.degreePlans[0].terms[0].courses[0]).toMatchObject(expected);
      expect(scheduleCreditChoice(scheduled.credits, catalog, { creditLow: low, creditHigh: high }).credits).toBe(credits);
    }
  });

  it("lists a saved value between the endpoints of a fractional-only range and selects it", () => {
    const html = (credits: number) => renderToStaticMarkup(createElement(CreditStepper, { credits, low: 1.25, high: 1.75, onChange: () => {} }));
    const between = html(1.5);
    expect([...between.matchAll(/<option value="([^"]+)"( selected="")?/g)].map((match) => [match[1], Boolean(match[2])]))
      .toEqual([["1.25", false], ["1.5", true], ["1.75", false]]);
    expect(between).toContain("Credits: 1.5 (1.25 to 1.75)");
    expect([...html(1.75).matchAll(/<option value="([^"]+)"/g)].map((match) => match[1])).toEqual(["1.25", "1.75"]);
  });

  it.each([
    [2.5, 1, 3],
    [2.5, -1, 2],
    [2.25, 1, 3],
    [2.75, -1, 2],
    [3, 1, 4],
    [3, -1, 2],
    [7.5, 1, 8],
    [1.5, -1, 1],
    [0.5, -1, 0],
    [0.5, 1, 1],
  ])("steps %s by %s to %s in a 0 to 8 range", (value, direction, expected) => {
    expect(stepChosenCredits(value, direction as 1 | -1, 0, 8)).toBe(expected);
  });

  it("keeps a step inside the range", () => {
    expect(stepChosenCredits(8, 1, 0, 8)).toBe(8);
    expect(stepChosenCredits(2.5, -1, 2.5, 4)).toBe(2.5);
    expect(stepChosenCredits(2.5, 1, 1, 2.75)).toBe(2.5);
    expect(stepChosenCredits(3.5, 1, 1, 3.75)).toBe(3.5);
  });

  it("steps an out-of-range fractional value toward the range", () => {
    expect(stepChosenCredits(4.5, -1, 1, 3)).toBe(3);
    expect(stepChosenCredits(2.5, -1, 0.5, 1)).toBe(1);
    expect(stepChosenCredits(0.5, 1, 2, 4)).toBe(2);
    expect(stepChosenCredits(4.5, 1, 1, 3)).toBe(4.5);
    expect(stepChosenCredits(0.5, -1, 2, 4)).toBe(0.5);
  });

  it.each([
    [2.5, "ArrowUp", 1, 2.75],
    [3.5, "ArrowUp", 1, 3.75],
    [2.5, "ArrowDown", 2.5, 4],
    [0.5, "ArrowDown", 0.5, 1],
    [4.5, "ArrowUp", 1, 3],
  ])("saves nothing for %s on %s at a limit of %s to %s", (value, key, low, high) => {
    const saved = { ...course("LAW 7934", value, "Seminar"), creditLow: low, creditHigh: high, creditsFromImport: true };
    const plan = emptyPlan("Seminar");
    plan.terms = [term("fall", "fall", 2026, [saved])];
    const user = withData(plan, []);
    const next = arrowKeyCredits(value, key, low, high);
    expect(next).toBeNull();
    const after = next == null ? user : setDegreeRowCredits(user, plan.id, saved.id, next);
    expect(after.degreePlans[0]!.terms[0]!.courses[0]).toMatchObject({ credits: value, creditsFromImport: true });
  });

  it.each([
    [4.5, "ArrowDown", 1, 3, 3],
    [2.5, "ArrowDown", 0.5, 1, 1],
    [0.5, "ArrowUp", 2, 4, 2],
  ])("moves an imported %s on %s in a %s to %s range to %s", (value, key, low, high, expected) => {
    const saved = { ...course("LAW 7934", value, "Seminar"), creditLow: low, creditHigh: high, creditsFromImport: true };
    const plan = emptyPlan("Seminar");
    plan.terms = [term("fall", "fall", 2026, [saved])];
    const user = withData(plan, []);
    const next = arrowKeyCredits(value, key, low, high);
    expect(next).toBe(expected);
    const after = next == null ? user : setDegreeRowCredits(user, plan.id, saved.id, next);
    expect(after.degreePlans[0]!.terms[0]!.courses[0].credits).toBe(expected);
    expect(after.degreePlans[0]!.terms[0]!.courses[0].creditsFromImport).toBeUndefined();
  });

  it("returns the next arrow key value only when it changes", () => {
    expect(arrowKeyCredits(2.5, "ArrowUp", 0, 8)).toBe(3);
    expect(arrowKeyCredits(2.5, "ArrowDown", 0, 8)).toBe(2);
    expect(arrowKeyCredits(0.5, "ArrowUp", 0.5, 1)).toBe(1);
    expect(arrowKeyCredits(3, "ArrowUp", 0, 8)).toBeNull();
    expect(arrowKeyCredits(2.5, "Enter", 0, 8)).toBeNull();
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
    expect(loaded.plans[0]!.courses[0]!.credits).toBe(1);
  });

  it("clamps a chosen value into a new catalog range and leaves other edits alone", () => {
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
    const schedule = makeSchedule([row("8982", 8, [1, 8]), row("6966", 3, [2, 4])]);
    const other = makeSchedule([row("8982", 8, [1, 8])], "202730");
    other.id = "other";
    const refreshed = refreshCreditsFromCatalog(withData(plan, [schedule, other]), "202710", (key) => {
      if (key.number === "8982") return { minCredits: 1, maxCredits: 6, defaultCredits: 4 };
      if (key.number === "6966") return { minCredits: 2, maxCredits: 4, defaultCredits: 4 };
      if (key.number === "2500") return { minCredits: 4, maxCredits: 4, defaultCredits: 4 };
      return null;
    });
    const fall = refreshed.degreePlans[0]!.terms[0]!.courses;
    expect(fall.map((item) => item.credits)).toEqual([6, 3, 3]);
    expect(fall[0]!.creditHigh).toBe(6);
    expect(fall[2]!.creditLow).toBeUndefined();
    expect(refreshed.degreePlans[0]!.completed[0]!.credits).toBe(7);
    expect(refreshed.degreePlans[0]!.terms[1]!.courses[0]!.credits).toBe(8);
    expect(refreshed.plans[0]!.courses.map((item) => item.credits)).toEqual([6, 3]);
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
