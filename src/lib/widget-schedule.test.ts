import { describe, expect, it } from "vitest";
import { termApproximateWindow } from "./models";
import { section } from "./schedule/swift-fixtures";
import { emptyPlanFilters, type SchedulePlan } from "./user";
import { activePrimaryPlan, buildWidgetSchedule, widgetClassesOn } from "./widget-schedule";

const now = new Date("2026-09-14T14:00:00Z");
const term = { code: "202710", bannerDescription: "Fall 2026 Semester" };

function plan(termCode = term.code, selectedCRNs = ["10001"]): SchedulePlan {
  return {
    id: termCode, name: "Week", termCode, isPrimary: true, selectedCRNs,
    courses: [{ key: { subject: "CS", number: "3000" }, isRequired: true, excludedCRNs: [], colorIndex: 4 }],
    filters: emptyPlanFilters(), favoriteCombinations: [], createdAt: 0, updatedAt: 0,
  };
}

describe("ActiveSchedule", () => {
  it("ignores empty, non-primary and unrecognized plans and prefers more sections in overlapping terms", () => {
    const full = plan("202750");
    const half = plan("202740", ["10001", "10002"]);
    const plans = [plan("202740", []), { ...half, isPrimary: false }, plan("invalid"), full];
    const june = Date.parse("2027-06-14T13:00:00Z");
    expect(activePrimaryPlan(plans, june)).toBe(full);
    expect(activePrimaryPlan([...plans, half], june)).toBe(half);
    expect(activePrimaryPlan([half, full], Date.parse("2027-07-02T13:00:00Z"))).toBe(full);
  });

  it("selects the nearest future term before a recent plan and keeps the latter for only two weeks", () => {
    const fall = plan();
    const spring = plan("202730");
    const end = termApproximateWindow(term.code)!.end;
    expect(activePrimaryPlan([spring, fall], end)).toBe(fall);
    expect(activePrimaryPlan([plan("202750"), fall, spring], end + 1)).toBe(spring);
    const cutoff = end + 14 * 86_400_000;
    expect(activePrimaryPlan([fall], cutoff)).toBe(fall);
    expect(activePrimaryPlan([fall], cutoff + 1)).toBeNull();
  });
});

describe("ScheduleWidgetBuilder", () => {
  it("bounds undated meetings by the term and ignores invalid times and dates", () => {
    const lecture = section("10001", "CS", "3000", [1], 10, 11);
    const weekly = { ...lecture.meetings[0]!, startDate: null, endDate: null };
    lecture.meetings = [weekly, { ...weekly, startDate: "2026-02-30" }, { ...weekly, end: 500 }];
    const data = buildWidgetSchedule(plan(), { term, courses: [], sections: [lecture] }, now)!;
    expect(data.meetings).toHaveLength(1);
    expect(widgetClassesOn(data, now)).toHaveLength(1);
    expect(widgetClassesOn(data, new Date("2026-08-31T14:00:00Z"))).toHaveLength(0);
    expect(widgetClassesOn(data, new Date("2026-12-28T15:00:00Z"))).toHaveLength(0);
  });

  it("deduplicates weekly rows but keeps distinct date windows and end times", () => {
    const lecture = section("10001", "CS", "3000", [1, 3], 10, 11, { endDate: "2026-10-27" });
    const first = lecture.meetings[0]!;
    lecture.meetings.push(
      { ...first, room: "211" },
      { ...first, startDate: "2026-10-28", endDate: "2026-12-13", campusCode: "VTL" },
      { ...first, end: 675 },
      { ...first, kind: "Final Exam", endDate: "2026-12-20" },
      { ...first, start: null },
    );
    const courses = [{
      subject: "CS", number: "3000", title: "Algorithms and Data", description: "",
      minCredits: 4, maxCredits: 4, attributes: [], postreqs: [], specialTopics: false, detailsLoaded: true,
    }];
    const data = buildWidgetSchedule(plan(), { term, sections: [lecture], courses }, now)!;
    expect(data).toMatchObject({
      planName: "Week", termName: "Fall 2026", generatedAt: now,
      classesStart: new Date("2026-09-09T04:00:00Z"), classesEnd: new Date("2026-12-13T05:00:00Z"),
    });
    expect(data.meetings).toHaveLength(6);
    expect(new Set(data.meetings.map((meeting) => meeting.id)).size).toBe(6);
    expect(data.meetings[0]).toMatchObject({
      id: "10001-1-600", title: "Algorithms and Data", colorIndex: 4, location: "WVH 210", classType: "Lecture",
    });
    expect(widgetClassesOn(data, now).map((item) => item.meeting.end)).toEqual([660, 675]);
    expect(widgetClassesOn(data, new Date("2026-11-02T14:00:00Z")).map((item) => item.meeting.location)).toEqual(["Online"]);
  });

  it("requires matching terms, courses and pins, and uses the matching row's color for repeat sections", () => {
    const schedule = plan(term.code, ["10001", "10002", "10003", "10004"]);
    schedule.courses.push(
      { ...schedule.courses[0]!, pinnedCRN: "10002", colorIndex: 1 },
      { ...schedule.courses[0]!, key: { subject: "DS", number: "2000" }, pinnedCRN: "10003" },
    );
    const catalog = {
      term, courses: [],
      sections: [
        section("10002", "CS", "3000", [1], 10, 11, { campus: "Online" }),
        section("10003", "CS", "3000", [1], 11, 12),
        section("10004", "CS", "4500", [1], 12, 13),
        section("10005", "CS", "3000", [1], 13, 14),
      ],
    };
    expect(buildWidgetSchedule(plan("202730"), catalog, now)).toBeNull();
    const data = buildWidgetSchedule(schedule, catalog, now)!;
    expect(data.meetings).toMatchObject([{ crn: "10002", title: "CS 3000", colorIndex: 1, location: "Online" }]);
  });
});
