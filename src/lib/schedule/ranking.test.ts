import { describe, expect, it } from "vitest";
import { Day, type CourseSection } from "@/lib/models";
import { emptyPreferences } from "@/lib/preferences";
import { analyzeBlockers, GeneratedSchedule, reviveBlockerAnalysis, STANDARD_LIMITS, type ScheduleSortOption } from "./generator";
import { ScheduleNoResultsText } from "./no-results";
import { blockedTime, course, generate, limit, section, swiftTooClose } from "./swift-fixtures";

function candidate(crn: string, start = 10, days = [1], seats = 10) {
  return section(crn, "A", "1", days, start, start + 1, { seats });
}

function order(sort: ScheduleSortOption, sections: CourseSection[]) {
  return generate([course("A", "1", sections)], undefined, undefined, sort).schedules.map((s) => s.id);
}

describe("Swift ScheduleSortOption and bounded collection", () => {
  const sorts = ["best", "fewestDays", "latestStart", "earliestFinish", "fewestGaps", "mostSeats"] as const;

  it.each(sorts)("%s falls back to score, then discovery order even across heap eviction", (sort) => {
    const sections = ["Z", "X", "B", "A"].map((id) => candidate(id));
    // Same primary metrics and section points. Only the day-off score separates B.
    sections[2] = candidate("B", 10, [2]);
    const result = generate([course("A", "1", sections)], { ...emptyPreferences(), daysOff: Day.monday },
      undefined, sort, { ...STANDARD_LIMITS, maxResults: 2 });
    expect(result.totalFound).toBe(4);
    expect(result.isTruncated).toBe(true);
    expect(result.schedules.map((s) => [s.id, s.score])).toEqual([["B", 92], ["Z", 80]]);
  });

  it("uses section points before catalog order for equal final scores", () => {
    const preferred = section("Z", "A", "1", [1], 9, 10, { seats: 0, waitlist: 1 });
    const neutral = candidate("A", 12);
    const p = emptyPreferences();
    p.seats = "waitlistOK";
    p.timeOfDay = { morning: "prefer" };
    const result = generate([course("A", "1", [neutral, preferred])], p);
    expect(result.schedules.map((s) => [s.id, s.score])).toEqual([["Z", 92], ["A", 92]]);
  });

  it("ranks untimed sections first for both time sorts, then uses campus days for tied times", () => {
    const untimed = { ...candidate("async"), meetings: [] };
    const choices = [candidate("two", 10, [1, 2]), candidate("one"), candidate("late", 19), untimed];
    expect(order("latestStart", choices)).toEqual(["async", "late", "one", "two"]);
    expect(order("earliestFinish", choices)).toEqual(["async", "one", "two", "late"]);
  });

  it("compares campus days, class days and gaps before score for fewest days", () => {
    const online = { ...candidate("online", 10, [1, 2, 3]), campus: "Online" };
    const mixed = candidate("mixed");
    mixed.meetings.push({ ...candidate("extra", 10, [2]).meetings[0]!, campusCode: "VTL" });
    const gap = candidate("gap");
    gap.meetings.push(candidate("extra", 11.5).meetings[0]!);
    const full = candidate("full", 10, [1], 0);
    const choices = [mixed, gap, online, full];
    expect(order("fewestDays", choices)).toEqual(["online", "full", "gap", "mixed"]);
    expect(order("fewestGaps", choices)).toEqual(["online", "mixed", "full", "gap"]);
  });

  it("prefers the largest seat floor, then the total, even against a better score", () => {
    const a = course("A", "1", [candidate("A1", 9, [1], 4), candidate("A2", 8, [1], 5)]);
    const b = course("B", "1", [section("B1", "B", "1", [2], 10, 11, { seats: 5 }),
      section("B2", "B", "1", [2], 19, 20, { seats: 20 })]);
    const result = generate([a, b], undefined, undefined, "mostSeats");
    expect(result.schedules.map((s) => s.id)).toEqual(["A2-B2", "A2-B1", "A1-B2", "A1-B1"]);
  });
});

describe("Swift weekly and per-section scores", () => {
  it.each([
    [19, 0, 82], [20, 20, 80], [29, 29, 79.1], [30, 30, 89],
  ])("counts a %i minute break using independent gap and back-to-back thresholds", (minutes, gap, score) => {
    const b = section("2", "B", "1", [1], 11, 12);
    b.meetings[0]!.start = 660 + minutes;
    const p = emptyPreferences();
    p.breaks = "avoidBackToBack";
    const result = GeneratedSchedule.fromSections([b, candidate("1")], p);
    expect(result.totalGapMinutes).toBe(gap);
    expect(result.score).toBeCloseTo(score);
  });

  it("deduplicates date ranges, caps soft limits and charges blocked times per weekday", () => {
    const a = candidate("1", 8.5, [1, 3]);
    a.meetings.push({ ...a.meetings[0]!, startDate: "2026-11-01" });
    const p = emptyPreferences();
    p.timeOfDay = { earlyMorning: "avoid", morning: "prefer" };
    p.earliestStart = limit(720, "preferred");
    p.blockedTimes = [blockedTime("Busy", Day.monday | Day.wednesday, 510, 570, { strength: "preferred" })];
    const result = generate([course("A", "1", [a])], p).schedules[0]!;
    // Two campus days, two half-hours in each band, two capped limits and two overlaps.
    expect(result.score).toBe(100 - 16 - 6 + 3 - 40 - 30);
    expect(result.score).toBe(GeneratedSchedule.fromSections([a], p).score);
    expect(result.reasons.filter((r) => r.isCaveat)).toHaveLength(2);
    expect(result.reasons.map((r) => r.text)).not.toContain("Overlaps Busy");
  });

  it.each([[-1, 86], [0, 86], [1, 90], [3, 90], [4, 92]])("scores %i seats without stacking low and full penalties", (seats, score) => {
    expect(GeneratedSchedule.fromSections([candidate("1", 10, [1], seats)]).score).toBe(score);
  });
});

describe("Conflict explanations", () => {
  it("names each pair sharing a CRN but explains the shortage once per option", () => {
    const untimed = { ...section("111", "CS", "5976", [], 0, 0), meetings: [] };
    const courses = [1, 2, 4].map((credits) => course("CS", "5976", [untimed], { credits }));
    const { diagnostics } = generate(courses);
    const blockers = analyzeBlockers(courses, diagnostics.filters, diagnostics.preferences, diagnostics);
    expect(blockers.options).toHaveLength(3);
    for (const option of blockers.options) {
      expect(ScheduleNoResultsText.detail(option, blockers, "Fall")).toBe("1 schedule · these CS 5976 rows need different sections");
    }
    expect(ScheduleNoResultsText.reasons(diagnostics, "Fall").map((reason) => reason.title)).toEqual([
      "CS 5976 (row 1) and CS 5976 (row 2) need different sections",
      "CS 5976 (row 1) and CS 5976 (row 3) need different sections",
      "CS 5976 (row 2) and CS 5976 (row 3) need different sections",
    ]);
  });

  it.each([0, 15])("requires distinct CRNs for two untimed rows with a %i minute gap", (gap) => {
    const untimed = { ...section("111", "CS", "5976", [], 0, 0), meetings: [] };
    const courses = [2, 4].map((credits) => course("CS", "5976", [untimed], { credits }));
    const p = emptyPreferences();
    if (gap) {
      p.breaks = "atLeast";
      p.minimumBreakStrength = "required";
      p.minimumBreakMinutes = gap;
    }
    const result = generate(courses, p);
    expect(result.totalFound).toBe(0);
    expect(result.diagnostics.conflictingPairs.map((pair) => pair.reason)).toEqual(["noDistinctSections"]);
    expect(ScheduleNoResultsText.reasons(result.diagnostics, "Fall")).toEqual([{
      symbol: "number.circle",
      title: "These CS 5976 rows need different sections",
      detail: "Both rows can only use the same CRN. Make one optional or allow another section.",
    }]);
    const blockers = reviveBlockerAnalysis(structuredClone(analyzeBlockers(courses, result.diagnostics.filters, p, result.diagnostics)));
    expect(blockers.options.map((option) => ScheduleNoResultsText.list(option.courses))).toEqual([
      "CS 5976 (row 1)", "CS 5976 (row 2)",
    ]);
    expect(blockers.options.map((option) => ScheduleNoResultsText.detail(option, blockers, "Fall"))).toEqual([
      "1 schedule · these CS 5976 rows need different sections",
      "1 schedule · these CS 5976 rows need different sections",
    ]);
    const another = course("CS", "5976", [{ ...untimed, crn: "222" }]);
    expect(generate([courses[0]!, another], p).totalFound).toBe(1);
  });

  it.each([
    [9.5, "overlap", "A 1 and B 1 always overlap", "A 1 (CRN 1) overlaps B 1 (CRN 2)"],
    [10, "travelTime", "A 1 and B 1 are always too close together", "not enough travel time between A 1 (CRN 1) and B 1 (CRN 2)"],
  ] as const)("distinguishes an overlap from a tight walk at %s", (start, reason, title, detail) => {
    const a = candidate("1", 9);
    const b = section("2", "B", "1", [1], start, 11);
    for (const s of [a, b]) {
      s.meetings[0]!.building = null;
      s.meetings[0]!.buildingCode = null;
    }
    const p = emptyPreferences();
    p.breaks = "atLeast";
    p.minimumBreakStrength = "required";
    const courses = [{ ...course("A", "1", [a]), pinnedCRN: "1" }, { ...course("B", "1", [b]), pinnedCRN: "2" }];
    const result = generate(courses, p);
    expect(result.diagnostics.conflictingPairs.map((pair) => pair.reason)).toEqual([reason]);
    expect(ScheduleNoResultsText.reasons(result.diagnostics, "Fall")[0]?.title).toBe(title);
    const blockers = reviveBlockerAnalysis(structuredClone(analyzeBlockers(courses, result.diagnostics.filters, p, result.diagnostics)));
    expect(ScheduleNoResultsText.detail(blockers.options[0]!, blockers, "Fall")).toBe(`1 schedule · ${detail}`);
    expect(swiftTooClose(a, b, 15)).toBe(reason === "travelTime");
    if (reason === "travelTime") {
      p.minimumBreakStrength = "preferred";
      expect(generate(courses, p).schedules[0]?.score).toBe(82);
      b.meetings[0]!.start = 615;
      expect(generate(courses, p).schedules[0]?.score).toBe(92);
    }
  });
});
