/** Regression cases for RoomsTabView, RoomView and MacRoomsOverview. */
import { describe, expect, it } from "vitest";
import type { BuildingSummary, RoomBooking, RoomSchedule } from "./catalog-index";
import { Day, type Meeting } from "./models";
import {
  availabilityOf, bookingsOn, campusAvailability, campusTimeZone, freeRoomCounts, isShortSession, momentFromDate, roomCampuses, roomClassDates,
  roomDaySchedule, roomOverview, roomRows, selectedMoment, typicalTime,
} from "./rooms";
import { section } from "./schedule/swift-fixtures";

const now = momentFromDate(new Date("2026-09-15T14:14:53Z"));
const lecture: RoomBooking = {
  crn: "10001", course: { subject: "CS", number: "1000" }, days: Day.tuesday, start: 600, end: 665,
  startDate: "2026-09-15", endDate: "2026-10-06",
};

function room(number: string, ...bookings: RoomBooking[]): RoomSchedule {
  return { id: `A|${number}`, label: `A ${number}`, room: number, buildingCode: "A", buildingName: "Hall 2", bookings };
}

const hall: BuildingSummary = {
  code: "A", name: "Hall 2", campusCode: "BOS",
  rooms: [room("3", lecture), room("10", { ...lecture, start: 640 }), room("10A"), room("11")],
};

describe("room time selection", () => {
  it("uses the local zones for US, Canadian and London campuses", () => {
    for (const code of ["OAK", "SEA", "SFR", "SJO"]) expect(campusTimeZone(code)).toBe("America/Los_Angeles");
    expect(campusTimeZone("VAN")).toBe("America/Vancouver");
    expect(campusTimeZone("TOR")).toBe("America/Toronto");
    expect(campusTimeZone("LDN")).toBe("Europe/London");
    for (const code of ["BOS", "NYC", "PTL", "ARL", "CHL", "MIA", null]) expect(campusTimeZone(code)).toBe("America/New_York");
  });

  it("keeps the Oakland 12:25 to 2:05 class in progress at 5 PM in Boston", () => {
    const meeting = { ...lecture, start: 745, end: 845 };
    const east = { ...hall, rooms: [room("1", meeting)] };
    const west = { ...hall, campusCode: "OAK", rooms: [room("2", meeting)] };
    const instant = new Date("2026-09-15T21:00:00Z");
    const { items, mixed } = campusAvailability([east, west], "", { kind: "now" }, instant);
    expect(mixed).toBe(true);
    expect(items.map((b) => b.freeCount)).toEqual([1, 0]);
    expect(items[1].busy[0]).toMatchObject({ moment: { minutes: 840 }, status: { kind: "busy", until: 845 } });
    for (const choice of [{ kind: "date", date: "2026-09-15" }, { kind: "week", weekday: 2 }] as const) {
      const picked = campusAvailability([east, west], "", { ...choice, time: "14:00" }, instant);
      expect(picked.mixed).toBe(false);
      expect(picked.items.map((b) => b.freeCount)).toEqual([0, 0]);
    }
  });

  it("counts each local day when Boston has crossed midnight and Oakland has not", () => {
    const east = { ...hall, rooms: [room("1", lecture)] };
    const west = { ...hall, campusCode: "OAK", rooms: [room("2", lecture)] };
    const { items } = campusAvailability([east, west], "", { kind: "now" }, new Date("2026-09-16T04:30:00Z"));
    const { rooms } = roomOverview(items, "", true);
    expect(rooms.map((r) => r.moment)).toEqual([
      { date: "2026-09-16", weekday: 3, minutes: 30 },
      { date: "2026-09-15", weekday: 2, minutes: 1290 },
    ]);
    expect(freeRoomCounts(rooms)[3]).toBe(1);
  });

  it("breaks rest-of-day ties by building order and ranks timed openings by local minutes left", () => {
    const east = { ...hall, rooms: [room("1", { ...lecture, start: 660, end: 720 }), room("3")] };
    const west = { ...hall, name: "Hall 10", campusCode: "OAK", rooms: [room("2", lecture), room("4")] };
    const { items } = campusAvailability([east, west], "", { kind: "now" }, new Date("2026-09-15T14:00:00Z"));
    expect(roomOverview(items, "", true).longest.map((e) => e.room.room)).toEqual(["3", "4", "2", "1"]);
  });

  it("uses Boston local minutes and defaults to the last quarter hour or midmorning", () => {
    expect(selectedMoment({ kind: "now" }, now)).toEqual({ weekday: 2, minutes: 614, date: "2026-09-15" });
    expect(typicalTime(now)).toBe("10:00");
    expect(typicalTime({ weekday: 1, minutes: 1319 })).toBe("21:45");
    expect(typicalTime({ weekday: 1, minutes: 1320 })).toBe("10:00");
    expect(typicalTime({ weekday: 1, minutes: 419 })).toBe("10:00");
    expect(selectedMoment({ kind: "week", weekday: 0, time: "00:00" }, now)).toEqual({ weekday: 0, minutes: 0 });
    expect(selectedMoment({ kind: "date", date: "2027-03-14", time: "09:25" }, now))
      .toEqual({ weekday: 0, minutes: 565, date: "2027-03-14" });
  });

  it("withholds results until both inputs are complete", () => {
    for (const date of ["", "2026-02-29", "2026-13-01", "2026-1-1"]) {
      expect(selectedMoment({ kind: "date", date, time: "11:00" }, now)).toBeNull();
    }
    for (const time of ["", "24:00", "16:60"]) {
      expect(selectedMoment({ kind: "week", weekday: 1, time }, now)).toBeNull();
    }
  });

  it("estimates class dates from recurring in-person meetings and resolves ties independently", () => {
    const base = section("10001", "CS", "1000", [2], 10, 11);
    const meeting = base.meetings[0]!;
    const excluded: Meeting[] = [{ kind: "Final" }, { campusCode: "VTL" }, { days: 0 }, { start: null }, { building: "Online" }]
      .map((overrides) => ({ ...meeting, startDate: "2026-07-01", endDate: "2026-12-30", ...overrides }));
    excluded.push({ ...meeting, endDate: meeting.startDate });
    expect(roomClassDates([{ ...base, meetings: excluded }])).toBeNull();
    expect(roomClassDates([{ ...base, meetings: [
      ...excluded, meeting, { ...meeting, startDate: "2026-09-10", endDate: "2026-12-12" },
    ] }])).toEqual({ start: "2026-09-09", end: "2026-12-12" });
    expect(roomClassDates([{ ...base, meetings: [
      meeting, meeting, { ...meeting, startDate: "2026-09-01", endDate: "2026-10-01" },
    ] }])).toEqual({ start: "2026-09-09", end: "2026-12-13" });
  });

  it("distinguishes the full term, typical week and exact day for the same room and CRN", () => {
    const lab = { ...lecture, start: 510, end: 600, endDate: "2026-09-15" };
    const schedule = room("2", lecture, lab, { ...lecture, end: 600 }, { ...lecture, days: Day.monday });
    expect(roomDaySchedule(schedule, 2)).toEqual([lab, lecture]);
    expect(isShortSession(lab)).toBe(true);
    expect(isShortSession(lecture)).toBe(false);
    expect(bookingsOn(schedule, 2)).toEqual([lecture]);
    expect(bookingsOn(schedule, 2, "2026-09-15")).toEqual([lab, lecture]);
    expect(bookingsOn(schedule, 2, "2026-10-06")).toEqual([lecture]);
    expect(bookingsOn(schedule, 2, "2026-10-13")).toEqual([]);
  });
});

describe("rooms overview", () => {
  const other = { ...hall, code: "B", name: "Hall 10", rooms: [room("8"), room("12"), room("14"), room("15")] };
  const items = [availabilityOf(other, now), availabilityOf(hall, now)];

  it("offers only campuses with buildings, largest first, falling back to codes", () => {
    expect(roomCampuses([hall, other, { ...other, campusCode: "NEW" }, { ...hall, campusCode: null }],
      [{ code: "BOS", name: "Boston" }, { code: "VTL", name: "Online" }]))
      .toMatchObject([{ code: "BOS", name: "Boston" }, { code: "NEW", name: "NEW" }]);
  });

  it("sorts buildings and rooms independently and keeps the six longest openings in stable order", () => {
    const byName = roomOverview(items, "", false);
    expect(byName.buildings.map((b) => b.building.code)).toEqual(["A", "B"]);
    expect(byName.longest.map((e) => e.room.room)).toEqual(["10A", "11", "8", "12", "14", "15"]);
    const byAvailability = roomOverview(items, "", true);
    expect(byAvailability.buildings.map((b) => b.building.code)).toEqual(["B", "A"]);
    expect(byAvailability.longest.map((e) => e.room.room)).toEqual(["8", "12", "14", "15", "10A", "11"]);
    const building = items[1]!;
    expect(roomRows(building, false, true).map((e) => e.room.room)).toEqual(["3", "10", "10A", "11"]);
    expect(roomRows(building, true, true).map((e) => e.room.room)).toEqual(["10", "10A", "11"]);
    expect(roomRows(building, false, false).map((e) => e.room.room)).toEqual(["10A", "11", "10", "3"]);
  });

  it("uses the matching rooms for hourly counts while preserving building totals", () => {
    const result = roomOverview(items, "A 10", true);
    expect(result.rooms.map(({ room }) => room.room)).toEqual(["10A", "10"]);
    expect(result.freeCount).toBe(2);
    expect(result.buildings[0]).toMatchObject({ freeCount: 3, roomCount: 4 });
    expect(freeRoomCounts(result.rooms)[3]).toBe(1);
    const busy = roomOverview(items, "A 3", true);
    expect(busy.longest).toEqual([]);
    expect(busy.rooms).toHaveLength(1);
    expect(freeRoomCounts(busy.rooms)[3]).toBe(0);
  });
});
