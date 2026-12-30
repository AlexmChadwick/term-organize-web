import { describe, expect, it } from "vitest";
import { agendaDayLabel, classAgenda, nextAgendaRefresh } from "./upcoming";
import { widgetISODay, type WidgetScheduleData } from "./widget-schedule";

const meeting = {
  id: "a", crn: "10001", courseCode: "CS 3000", title: "Algorithms and Data", classType: "Lecture",
  location: "WVH 210", weekday: 1, start: 540, end: 600, colorIndex: 0,
};
const data: WidgetScheduleData = {
  generatedAt: new Date("2026-08-01T15:00:00Z"), termCode: "202710", termName: "Fall 2026", planName: "Week",
  classesStart: new Date("2026-09-14T04:00:00Z"), classesEnd: new Date("2026-12-08T05:00:00Z"),
  meetings: [
    { ...meeting, id: "b", start: 780, end: 840 },
    meeting,
    { ...meeting, id: "c", weekday: 2 },
  ],
};

describe("Class Agenda", () => {
  it("keeps earlier classes in the agenda but skips them in Up next, then advances at the exact last end", () => {
    const gap = new Date("2026-09-14T14:00:00Z");
    const { items, upcoming } = classAgenda(data, gap);
    expect(items.map((item) => item.meeting.id)).toEqual(["a", "b"]);
    expect(upcoming.map((item) => item.meeting.id)).toEqual(["b", "c", "a"]);
    expect(agendaDayLabel(items[0]!.start, gap)).toBe("Today");
    expect(nextAgendaRefresh(items, gap)).toBe(Date.parse("2026-09-14T17:00:00Z"));
    const start = new Date("2026-09-14T17:00:00Z");
    expect(classAgenda(data, start).upcoming[0]?.meeting.id).toBe("b");
    expect(nextAgendaRefresh(items, start)).toBe(Date.parse("2026-09-14T18:00:00Z"));
    const end = new Date("2026-09-14T18:00:00Z");
    const tomorrow = classAgenda(data, end).items;
    expect(tomorrow.map((item) => item.meeting.id)).toEqual(["c"]);
    expect(agendaDayLabel(tomorrow[0]!.start, end)).toBe("Tomorrow");
    expect(nextAgendaRefresh(tomorrow, end)).toBe(Date.parse("2026-09-15T04:00:00Z"));
  });

  it("previews the first day before term and distinguishes the last day, an ended term and no meetings", () => {
    const before = data.generatedAt;
    const first = classAgenda(data, before);
    expect(first.items).toHaveLength(2);
    expect(agendaDayLabel(first.items[0]!.start, before)).toBe("Monday, Sep 14");
    expect(classAgenda(data, new Date("2026-12-08T14:00:00Z")).items).toHaveLength(1);
    expect(classAgenda(data, new Date("2026-12-09T04:59:59Z"))).toEqual({ ended: false, items: [], upcoming: [] });
    expect(classAgenda(data, new Date("2026-12-09T05:00:00Z")).ended).toBe(true);
    expect(classAgenda({ ...data, meetings: [] }, before).items).toEqual([]);
  });

  it.each([
    ["2026-11-01T04:00:00Z", "2026-11-01T14:00:00Z", "2026-11-02T05:00:00Z"],
    ["2027-03-14T05:00:00Z", "2027-03-14T13:00:00Z", "2027-03-15T04:00:00Z"],
  ])("uses campus wall time across the clock change on %s", (midnight, nine, tomorrow) => {
    const now = new Date(midnight);
    const schedule = { ...data, classesEnd: null, meetings: [{ ...meeting, weekday: 0 }] };
    const agenda = classAgenda(schedule, now);
    expect(agenda.items[0]?.start.toISOString()).toBe(new Date(nine).toISOString());
    expect(widgetISODay(agenda.items[0]!.start)).toBe(midnight.slice(0, 10));
    expect(nextAgendaRefresh([], now)).toBe(Date.parse(tomorrow));
    expect(agendaDayLabel(new Date(tomorrow), now)).toBe("Tomorrow");
  });

  it("uses the new UTC offset even before sunrise on a clock change day", () => {
    const schedule = { ...data, classesEnd: null, meetings: [{ ...meeting, weekday: 0, start: 300, end: 360 }] };
    const fall = classAgenda(schedule, new Date("2026-11-01T04:00:00Z"));
    const spring = classAgenda(schedule, new Date("2027-03-14T05:00:00Z"));
    expect(fall.items[0]?.start).toEqual(new Date("2026-11-01T10:00:00Z"));
    expect(spring.items[0]?.start).toEqual(new Date("2027-03-14T09:00:00Z"));
  });
});
