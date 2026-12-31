/**
 * Free-room status from weekly bookings.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Web port of Logic/Rooms/RoomAvailability.swift.
 */

import type { BuildingSummary, RoomBooking, RoomSchedule } from "./catalog-index";
import { DAY_FULL, dayHas, keyId, meetingIsOnline, timeLabel, weeklyMeetings, type Campus, type CourseSection } from "./models";

export const FIRST_CLASS_MINUTE = 7 * 60;
export const LAST_CLASS_MINUTE = 22 * 60;

export interface RoomMoment {
  weekday: number;
  minutes: number;
  /** yyyy-MM-dd when the moment is a real day. */
  date?: string;
}

export type RoomStatus =
  | { kind: "free"; until: number | null }
  | { kind: "busy"; booking: RoomBooking; until: number; freeUntil: number | null };

export function roomStatusSummary(status: RoomStatus): string {
  if (status.kind === "free") return status.until == null ? "Free for the rest of the day" : `Free until ${timeLabel(status.until)}`;
  return `In use until ${timeLabel(status.until)}`;
}

export function roomStatusDetail(status: RoomStatus): string {
  if (status.kind === "free") return roomStatusSummary(status);
  return `In use: ${keyId(status.booking.course)} until ${timeLabel(status.until)}`;
}

export function isShortSession(booking: RoomBooking): boolean {
  if (!booking.startDate || !booking.endDate) return false;
  const a = Date.parse(`${booking.startDate}T00:00:00Z`);
  const b = Date.parse(`${booking.endDate}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return false;
  return b - a < 21 * 24 * 3600 * 1000;
}

function activeOn(booking: RoomBooking, date: string): boolean {
  if (booking.startDate && date < booking.startDate) return false;
  if (booking.endDate && date > booking.endDate) return false;
  return true;
}

/** The term calendar includes short sessions even when the typical weekday skips them. */
export function roomDaySchedule(room: RoomSchedule, weekday: number): RoomBooking[] {
  return room.bookings
    .filter((b) => dayHas(b.days, weekday) && b.end > b.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

export function bookingsOn(room: RoomSchedule, weekday: number, date?: string): RoomBooking[] {
  return roomDaySchedule(room, weekday).filter((b) => (date ? activeOn(b, date) : !isShortSession(b)));
}

export function statusAt(day: RoomBooking[], minutes: number): RoomStatus {
  const current = day.find((b) => b.start <= minutes && minutes < b.end);
  if (!current) return { kind: "free", until: day.find((b) => b.start > minutes)?.start ?? null };
  let until = current.end;
  for (const booking of day) {
    if (booking.start <= until && booking.end > until) until = booking.end;
  }
  return { kind: "busy", booking: current, until, freeUntil: day.find((b) => b.start >= until)?.start ?? null };
}

export function statusOfRoom(room: RoomSchedule, moment: RoomMoment): RoomStatus {
  return statusAt(bookingsOn(room, moment.weekday, moment.date), moment.minutes);
}

export function minutesRemaining(status: RoomStatus, minutes: number): number {
  if (status.kind === "free") return (status.until ?? 24 * 60) - minutes;
  return status.until - minutes;
}

export interface RoomEntry {
  room: RoomSchedule;
  moment: RoomMoment;
  status: RoomStatus;
}

export interface BuildingAvailability {
  building: BuildingSummary;
  free: RoomEntry[];
  busy: RoomEntry[];
  freeCount: number;
  roomCount: number;
}

export function availabilityOf(building: BuildingSummary, moment: RoomMoment): BuildingAvailability {
  const free: { entry: RoomEntry; order: number }[] = [];
  const busy: { entry: RoomEntry; order: number }[] = [];
  building.rooms.forEach((room, order) => {
    const entry = { room, moment, status: statusOfRoom(room, moment) };
    if (entry.status.kind === "free") free.push({ entry, order });
    else busy.push({ entry, order });
  });
  free.sort((a, b) => {
    const l = minutesRemaining(a.entry.status, moment.minutes);
    const r = minutesRemaining(b.entry.status, moment.minutes);
    return l !== r ? r - l : a.order - b.order;
  });
  busy.sort((a, b) => {
    const l = minutesRemaining(a.entry.status, moment.minutes);
    const r = minutesRemaining(b.entry.status, moment.minutes);
    return l !== r ? l - r : a.order - b.order;
  });
  return { building, free: free.map((f) => f.entry), busy: busy.map((f) => f.entry), freeCount: free.length, roomCount: building.rooms.length };
}

export function filterBuildings(items: BuildingAvailability[], query: string): BuildingAvailability[] {
  const tokens = query
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.length) return items;
  return items.flatMap((item) => {
    const name = item.building.name.toLowerCase();
    const code = item.building.code.toLowerCase();
    const nameWords = name.split(/[^a-z0-9]+/).filter(Boolean);
    const buildingHits = tokens.map((token) => code.startsWith(token) || nameWords.some((w) => w.startsWith(token)) || (token.length >= 3 && name.includes(token)));
    if (buildingHits.every(Boolean)) return [item];
    const matches = (entry: RoomEntry) => {
      const number = entry.room.room.toLowerCase();
      return tokens.every((token, i) => buildingHits[i] || number.startsWith(token) || (token.length >= 2 && number.includes(token)));
    };
    const free = item.free.filter(matches);
    const busy = item.busy.filter(matches);
    if (!free.length && !busy.length) return [];
    return [{ ...item, free, busy }];
  });
}

/** A picked date and time have the same clock values at every campus. */
export function momentFromCampusClock(date: string, time: string): RoomMoment {
  const [hour, minute] = time.split(":").map(Number);
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return { weekday, minutes: hour * 60 + minute, date };
}

/** A point in a typical week. Weekdays wrap, and minutes stay inside one day. */
export function roomMoment(weekday: number, minutes: number): RoomMoment {
  const wrapped = ((weekday % 7) + 7) % 7;
  return { weekday: wrapped, minutes: Math.min(Math.max(minutes, 0), 24 * 60 - 1) };
}

/** Classes run from 7 AM to 10 PM; outside that, buildings are usually locked. */
export function isWithinClassHours(moment: RoomMoment): boolean {
  return moment.minutes >= FIRST_CLASS_MINUTE && moment.minutes < LAST_CLASS_MINUTE;
}

/** `Tuesday at 2:30 PM`. */
export function momentLabel(moment: RoomMoment): string {
  return `${DAY_FULL[moment.weekday] ?? "Sunday"} at ${timeLabel(moment.minutes)}`;
}

/** A free room that will be taken within half an hour isn't much use. */
export function isFreeOnlyBriefly(status: RoomStatus, moment: RoomMoment): boolean {
  return status.kind === "free" && minutesRemaining(status, moment.minutes) < 30;
}

/**
 * Stretches of a day without a class between `start` and `end` (minutes after midnight).
 * Each pair is a half-open interval `[from, to)`.
 */
export function freeStretches(day: RoomBooking[], start: number, end: number): [number, number][] {
  if (start >= end) return [];
  const stretches: [number, number][] = [];
  let cursor = start;
  const sorted = [...day].sort((a, b) => a.start - b.start || a.end - b.end);
  for (const booking of sorted) {
    if (booking.start >= end) break;
    if (booking.start > cursor) stretches.push([cursor, booking.start]);
    cursor = Math.max(cursor, booking.end);
    if (cursor >= end) return stretches;
  }
  if (cursor < end) stretches.push([cursor, end]);
  return stretches;
}

/**
 * Count rooms free for each whole hour from 7 AM to 10 PM on their local day.
 */
export function freeRoomCounts(rooms: Pick<RoomEntry, "room" | "moment">[]): number[] {
  const hours = (LAST_CLASS_MINUTE - FIRST_CLASS_MINUTE) / 60;
  const counts = Array.from({ length: hours }, () => 0);
  for (const { room, moment } of rooms) {
    const day = bookingsOn(room, moment.weekday, moment.date);
    for (let hour = 0; hour < hours; hour++) {
      const start = FIRST_CLASS_MINUTE + hour * 60;
      const end = start + 60;
      if (!day.some((booking) => booking.start < end && booking.end > start)) counts[hour] = (counts[hour] ?? 0) + 1;
    }
  }
  return counts;
}

/** Other physical campuses in the bundled catalogs are in the eastern US. */
export function campusTimeZone(code?: string | null): string {
  switch (code) {
    case "OAK":
    case "SEA":
    case "SFR":
    case "SJO": return "America/Los_Angeles";
    case "VAN": return "America/Vancouver";
    case "TOR": return "America/Toronto";
    case "LDN": return "Europe/London";
    default: return "America/New_York";
  }
}

export function momentFromDate(date: Date, timeZone = "America/New_York"): RoomMoment {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday!.slice(0, 3));
  return {
    weekday: weekday < 0 ? 0 : weekday,
    minutes: Math.min(24 * 60 - 1, Number(parts.hour) * 60 + Number(parts.minute)),
    date: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

export type RoomSelection =
  | { kind: "now" }
  | { kind: "date"; date: string; time: string }
  | { kind: "week"; weekday: number; time: string };

export function roomClock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

export function typicalTime(now: RoomMoment): string {
  return isWithinClassHours(now) ? roomClock(Math.floor(now.minutes / 15) * 15) : "10:00";
}

function isCalendarDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Clearing an input must not quietly change availability to midnight or a typical week. */
export function selectedMoment(selection: RoomSelection, now: RoomMoment): RoomMoment | null {
  if (selection.kind === "now") return now;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(selection.time)) return null;
  if (selection.kind === "date") {
    return isCalendarDay(selection.date) ? momentFromCampusClock(selection.date, selection.time) : null;
  }
  const [hour, minute] = selection.time.split(":").map(Number);
  return roomMoment(selection.weekday, hour * 60 + minute);
}

/** Read a single instant once per zone. Only live availability varies by zone. */
export function campusAvailability(buildings: BuildingSummary[], campus: string, selection: RoomSelection, instant: Date) {
  const scope = buildings.filter((building) => !campus || building.campusCode === campus);
  const clocks = new Map<string, RoomMoment>();
  function clock(code?: string | null) {
    const zone = campusTimeZone(code);
    if (!clocks.has(zone)) clocks.set(zone, momentFromDate(instant, zone));
    return clocks.get(zone)!;
  }
  const now = clock(scope[0]?.campusCode);
  const moment = selectedMoment(selection, now);
  const items = moment ? scope.map((building) =>
    availabilityOf(building, selection.kind === "now" ? clock(building.campusCode) : moment),
  ) : [];
  return { items, now, moment, mixed: clocks.size > 1 };
}

/** Swift ClassDates uses the most common first and last days, breaking ties toward earlier dates. */
export function roomClassDates(sections: CourseSection[]): { start: string; end: string } | null {
  const starts = new Map<string, number>();
  const ends = new Map<string, number>();
  for (const section of sections) {
    for (const meeting of weeklyMeetings(section)) {
      const { startDate, endDate } = meeting;
      if (meetingIsOnline(meeting) || !startDate || !endDate || startDate >= endDate) continue;
      starts.set(startDate, (starts.get(startDate) ?? 0) + 1);
      ends.set(endDate, (ends.get(endDate) ?? 0) + 1);
    }
  }
  function mostCommon(counts: Map<string, number>) {
    return [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))[0]?.[0];
  }
  const start = mostCommon(starts);
  const end = mostCommon(ends);
  return start && end && start <= end && isCalendarDay(start) && isCalendarDay(end) ? { start, end } : null;
}

export function roomCampuses(buildings: BuildingSummary[], campuses: Campus[]): Campus[] {
  const counts = new Map<string, number>();
  for (const { campusCode } of buildings) {
    if (campusCode) counts.set(campusCode, (counts.get(campusCode) ?? 0) + 1);
  }
  return [...counts].map(([code, count]) => ({ code, count, name: campuses.find((c) => c.code === code)?.name || code }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

const naturalOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function roomRows(building: BuildingAvailability, freeOnly: boolean, byNumber: boolean): RoomEntry[] {
  const entries = freeOnly ? [...building.free] : building.free.concat(building.busy);
  return byNumber ? entries.sort((a, b) => naturalOrder.compare(a.room.room, b.room.room)) : entries;
}

/** Count all matching rooms for the hour chart, even when the list hides rooms in use. */
export function roomOverview(items: BuildingAvailability[], query: string, mostFree: boolean) {
  const buildings = [...filterBuildings(items, query)].sort((a, b) =>
    (mostFree && b.freeCount - a.freeCount) || naturalOrder.compare(a.building.name, b.building.name),
  );
  const rooms = buildings.flatMap((building) => roomRows(building, false, false));
  const free = buildings.flatMap((building) => building.free);
  // Keep rest-of-day openings in building order regardless of when local midnight falls.
  free.sort((a, b) => {
    if (a.status.until === null) return b.status.until === null ? 0 : -1;
    if (b.status.until === null) return 1;
    return minutesRemaining(b.status, b.moment.minutes) - minutesRemaining(a.status, a.moment.minutes);
  });
  return { buildings, rooms, freeCount: free.length, longest: free.slice(0, 6) };
}
