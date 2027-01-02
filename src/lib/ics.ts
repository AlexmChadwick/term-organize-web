/**
 * iCalendar export for a chosen set of sections.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { catalogKey, isCRN, isPlanId, publicLabel } from "./privacy";
import type { CourseKey, CourseSection, Meeting } from "./models";
import {
  dayIndices,
  finalExam,
  instructorLabel,
  keyId,
  meetingHasTime,
  meetingIsOnline,
  meetingLongLocation,
  sectionIsOnline,
  sectionKey,
  weeklyMeetings,
} from "./models";

function escapeText(text: string): string {
  return text
    .replace(/\r\n|[\r\n\u0085\u2028\u2029]/g, "\n")
    .replace(/\p{Cc}/gu, (ch) => ch === "\n" ? ch : " ")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

function foldLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;

  let result = "";
  let current = "";
  let bytes = 0;
  let limit = 75;

  for (const ch of line) {
    const chBytes = encoder.encode(ch).length;
    if (bytes + chBytes > limit) {
      result += current + "\r\n ";
      current = "";
      bytes = 1;
      limit = 75;
    }
    current += ch;
    bytes += chBytes;
  }
  return result + current;
}

function parseIso(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y!, (m ?? 1) - 1, d!));
}

function validDate(iso: string | null | undefined): iso is string {
  if (typeof iso !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(iso)) return false;
  return parseIso(iso).toISOString().slice(0, 10) === iso;
}

function validTime(start: number, end: number): boolean {
  return Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end < 1440;
}

function icsDateTime(iso: string, minutes: number): string {
  const [y, m, d] = iso.split("-");
  const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
  const mm = String(minutes % 60).padStart(2, "0");
  return `${y}${m}${d}T${hh}${mm}00`;
}

function dateStamp(iso: string): string {
  return iso.replace(/-/g, "");
}

function nextDay(iso: string): string {
  const date = parseIso(iso);
  date.setUTCDate(date.getUTCDate() + 1);
  const yy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yy}${mm}${dd}`;
}

function firstMeetingDate(
  startIso: string,
  endIso: string | undefined | null,
  weekdays: number[],
): string | null {
  if (weekdays.length === 0) return null;
  const current = parseIso(startIso);
  const end = endIso ? parseIso(endIso) : null;

  for (let i = 0; i < 7; i++) {
    if (weekdays.includes(current.getUTCDay())) {
      if (end && current.getTime() > end.getTime()) return null;
      const y = current.getUTCFullYear();
      const m = String(current.getUTCMonth() + 1).padStart(2, "0");
      const d = String(current.getUTCDate()).padStart(2, "0");
      return `${y}-${m}-${d}`;
    }
    current.setUTCDate(current.getUTCDate() + 1);
  }
  return null;
}

function untilStamp(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const noonUtc = new Date(Date.UTC(y!, (m ?? 1) - 1, d!, 12, 0, 0));
  const tzPart = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    timeZoneName: "longOffset",
  })
    .formatToParts(noonUtc)
    .find((p) => p.type === "timeZoneName")?.value;
  const match = tzPart?.match(/^GMT([+-])(\d{2}):(\d{2})$/);
  if (!match) throw new Error(`Unable to determine New York UTC offset: ${tzPart}`);
  const sign = match[1] === "+" ? 1 : -1;
  const offsetMinutes = sign * (Number(match[2]) * 60 + Number(match[3]));
  const targetUtc = new Date(
    Date.UTC(y!, (m ?? 1) - 1, d!, 23, 59, 59) - offsetMinutes * 60_000,
  );
  return utcStamp(targetUtc);
}

function utcStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function eventLocation(section: CourseSection, meeting: Meeting): string | null {
  if (meetingIsOnline(meeting) || sectionIsOnline(section)) return "Online";
  const location = meetingLongLocation(meeting);
  return location === "Location TBA" ? null : publicLabel(location);
}

function eventDescription(section: CourseSection, title: string, final: boolean): string {
  const sectionTitle = section.sectionNumber
    ? `${section.classType} ${section.sectionNumber}`
    : section.classType;
  const notes = [publicLabel(title, keyId(sectionKey(section))), `CRN ${section.crn} · ${publicLabel(sectionTitle, "Class")}`];
  if (section.instructors?.length) {
    const instructors = publicLabel(instructorLabel(section));
    if (instructors) notes.push(`Instructor: ${instructors}`);
  }
  notes.push("Added from Term Organize");
  if (final) notes.unshift("Final exam");
  return notes.join("\n");
}

const DAY_ICS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

function eventForWeekly(
  section: CourseSection,
  meeting: Meeting,
  index: number,
  calendarId: string,
  stamp: string,
  title: string,
): string[] | null {
  if (
    !meetingHasTime(meeting) ||
    meeting.start == null ||
    meeting.end == null ||
    !validTime(meeting.start, meeting.end) ||
    !validDate(meeting.startDate) ||
    !validDate(meeting.endDate)
  ) {
    return null;
  }

  const weekdays = dayIndices(meeting.days);
  if (weekdays.length === 0) return null;

  const firstDate = firstMeetingDate(meeting.startDate, meeting.endDate, weekdays);
  if (!firstDate) return null;

  const days = weekdays.map((d) => DAY_ICS[d]).join(",");
  const code = keyId(sectionKey(section));
  const uid = `${calendarId}-${section.crn}-${index}@neuclasssearch`;
  const summary = escapeText(`${code} ${publicLabel(section.classType, "Class")}`);
  const description = escapeText(eventDescription(section, title, false));
  const location = eventLocation(section, meeting);

  const lines = [
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${stamp}`,
    `SUMMARY:${summary}`,
    `DTSTART;TZID=America/New_York:${icsDateTime(firstDate, meeting.start)}`,
    `DTEND;TZID=America/New_York:${icsDateTime(firstDate, meeting.end)}`,
    `RRULE:FREQ=WEEKLY;BYDAY=${days};UNTIL=${untilStamp(meeting.endDate)}`,
    ...(location ? [`LOCATION:${escapeText(location)}`] : []),
    `DESCRIPTION:${description}`,
    "TRANSP:OPAQUE",
    "END:VEVENT",
  ];
  return lines;
}

function eventForFinal(
  section: CourseSection,
  exam: Meeting,
  calendarId: string,
  stamp: string,
  title: string,
): string[] | null {
  if (!validDate(exam.startDate)) return null;
  if (exam.start != null || exam.end != null) {
    if (exam.start == null || exam.end == null || !validTime(exam.start, exam.end)) return null;
  }
  const code = keyId(sectionKey(section));
  const uid = `${calendarId}-${section.crn}-final@neuclasssearch`;
  const summary = escapeText(`${code} Final Exam`);
  const description = escapeText(eventDescription(section, title, true));
  const location = eventLocation(section, exam);

  const timed = exam.start != null && exam.end != null;
  const lines = [
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${stamp}`,
    `SUMMARY:${summary}`,
  ];

  if (timed) {
    lines.push(
      `DTSTART;TZID=America/New_York:${icsDateTime(exam.startDate, exam.start!)}`,
      `DTEND;TZID=America/New_York:${icsDateTime(exam.startDate, exam.end!)}`,
    );
  } else {
    lines.push(
      `DTSTART;VALUE=DATE:${dateStamp(exam.startDate)}`,
      `DTEND;VALUE=DATE:${nextDay(exam.startDate)}`,
    );
  }

  lines.push(
    ...(location ? [`LOCATION:${escapeText(location)}`] : []),
    `DESCRIPTION:${description}`,
    "TRANSP:OPAQUE",
    "END:VEVENT",
  );
  return lines;
}

/** The clipboard format is a single comma-separated list of five-digit CRNs. */
export function crnList(sections: readonly Pick<CourseSection, "crn">[]): string {
  return sections.map(({ crn }) => crn).filter(isCRN).join(", ");
}

/** Use the term alone when the plan name is blank or contains personal details. */
export function calendarName(planName: string, termLabel: string): string {
  const plan = publicLabel(planName).replace(/\p{Cc}/gu, " ").trim();
  const term = publicLabel(termLabel, "Schedule").replace(/\p{Cc}/gu, " ").trim();
  return plan ? `${plan} - ${term}` : term;
}

export function sectionsToICS(
  sections: CourseSection[],
  calendarName: string,
  calendarId: string,
  now: Date = new Date(),
  courseTitle?: (key: CourseKey) => string | undefined,
): string {
  const stamp = utcStamp(now);
  const planId = isPlanId(calendarId) ? calendarId.toLowerCase() : "schedule";
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Term Organize//Web//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(publicLabel(calendarName, "Schedule"))}`,
    "X-WR-TIMEZONE:America/New_York",
    "BEGIN:VTIMEZONE",
    "TZID:America/New_York",
    "X-LIC-LOCATION:America/New_York",
    "BEGIN:DAYLIGHT",
    "TZOFFSETFROM:-0500",
    "TZOFFSETTO:-0400",
    "TZNAME:EDT",
    "DTSTART:19700308T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
    "END:DAYLIGHT",
    "BEGIN:STANDARD",
    "TZOFFSETFROM:-0400",
    "TZOFFSETTO:-0500",
    "TZNAME:EST",
    "DTSTART:19701101T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
    "END:STANDARD",
    "END:VTIMEZONE",
  ];

  for (const section of sections) {
    if (!isCRN(section.crn) || !catalogKey(section)) continue;
    const title = courseTitle?.(sectionKey(section)) || section.title;
    const weekly = weeklyMeetings(section);
    weekly.forEach((m, i) => {
      const eventLines = eventForWeekly(section, m, i, planId, stamp, title);
      if (eventLines) lines.push(...eventLines);
    });

    const exam = finalExam(section);
    if (exam && exam.startDate) {
      const examLines = eventForFinal(section, exam, planId, stamp, title);
      if (examLines) lines.push(...examLines);
    }
  }

  lines.push("END:VCALENDAR");
  lines.push("");
  return lines.map(foldLine).join("\r\n");
}

export const NOTHING_TO_EXPORT_NOTICE =
  "Nothing to export. Choose a section for at least one course, then export your schedule.";

/** Number of VEVENTs an export of these sections would contain. */
export function exportableEventCount(sections: CourseSection[]): number {
  if (sections.length === 0) return 0;
  const ics = sectionsToICS(sections, "count", "count");
  return ics.split("\r\n").filter((line) => line === "BEGIN:VEVENT").length;
}

export function downloadText(
  filename: string,
  contents: string,
  type: string,
): void {
  const blob = new Blob([contents], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
