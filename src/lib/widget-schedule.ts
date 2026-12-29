/**
 * Weekly meetings for Up Next.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Port of Shared/WidgetScheduleData.swift. Widgets themselves are iOS-only;
 * the same date-window rules answer “what’s next” in the browser.
 */

import {
  dayIndices, keyId, meetingIsOnline, meetingLocation, newYorkEpochMs, sameKey,
  sectionIsOnline, termApproximateWindow, termName, weeklyMeetings, type TermCatalog,
} from "@/lib/models";
import type { SchedulePlan } from "@/lib/user";

export interface WidgetMeeting {
  id: string;
  crn: string;
  courseCode: string;
  title: string;
  location: string;
  classType: string;
  weekday: number;
  start: number;
  end: number;
  colorIndex: number;
  startDate?: string | null;
  endDate?: string | null;
}

export interface WidgetScheduleData {
  generatedAt: Date;
  termCode: string;
  termName: string;
  planName: string;
  classesStart?: Date | null;
  classesEnd?: Date | null;
  meetings: WidgetMeeting[];
}

export interface WidgetOccurrence {
  meeting: WidgetMeeting;
  start: Date;
  end: Date;
}

/** ActiveSchedule.swift: browsing a different term must not hide today's classes. */
export function activePrimaryPlan(plans: readonly SchedulePlan[], now: number): SchedulePlan | null {
  const candidates = plans.flatMap((plan) => {
    if (!plan?.isPrimary || !plan.selectedCRNs?.length) return [];
    const window = termApproximateWindow(plan.termCode);
    return window ? [{ plan, ...window }] : [];
  });
  const current = candidates.filter(({ start, end }) => start <= now && now <= end);
  if (current.length) return current.sort((a, b) => b.plan.selectedCRNs.length - a.plan.selectedCRNs.length)[0]!.plan;
  const next = candidates.filter(({ start }) => start > now).sort((a, b) => a.start - b.start)[0];
  if (next) return next.plan;
  const cutoff = now - 14 * 86_400_000;
  return candidates.filter(({ end }) => end >= cutoff).sort((a, b) => b.end - a.end)[0]?.plan ?? null;
}

function campusDate(iso?: string | null): Date | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(newYorkEpochMs(year, month, day));
  return widgetISODay(date) === iso ? date : null;
}

/** ScheduleWidgetBuilder.make, without building a second search index for a background term. */
export function buildWidgetSchedule(
  plan: Pick<SchedulePlan, "name" | "termCode" | "selectedCRNs" | "courses">,
  catalog: Pick<TermCatalog, "term" | "sections" | "courses">,
  now: Date,
): WidgetScheduleData | null {
  if (catalog.term.code !== plan.termCode) return null;
  const selected = new Set(plan.selectedCRNs);
  const meetings: WidgetMeeting[] = [];
  const seen = new Set<string>();
  const ids = new Map<string, number>();
  let classesStart: Date | null = null;
  let classesEnd: Date | null = null;
  for (const section of catalog.sections) {
    if (!selected.has(section.crn)) continue;
    const row = plan.courses.find((course) => course.pinnedCRN === section.crn)
      ?? plan.courses.find((course) => sameKey(course.key, section));
    if (!row || !sameKey(row.key, section)) continue;
    const title = catalog.courses.find((course) => sameKey(course, section))?.title ?? section.title;
    for (const meeting of weeklyMeetings(section)) {
      const { start, end, startDate, endDate } = meeting;
      if (start == null || end == null || !Number.isInteger(start) || !Number.isInteger(end)
        || start < 0 || end <= start || end > 1440) continue;
      const first = campusDate(startDate);
      const last = campusDate(endDate);
      if ((startDate && !first) || (endDate && !last) || (first && last && last < first)) continue;
      if (first && (!classesStart || first < classesStart)) classesStart = first;
      if (last && (!classesEnd || last > classesEnd)) classesEnd = last;
      const location = meetingIsOnline(meeting) || sectionIsOnline(section) ? "Online" : meetingLocation(meeting);
      for (const weekday of dayIndices(meeting.days)) {
        const base = `${section.crn}-${weekday}-${start}`;
        const key = [base, end, startDate, endDate].join("|");
        if (seen.has(key)) continue;
        seen.add(key);
        const count = (ids.get(base) ?? 0) + 1;
        ids.set(base, count);
        meetings.push({
          id: count === 1 ? base : `${base}-${count}`,
          crn: section.crn, courseCode: keyId(section), title, location, classType: section.classType,
          colorIndex: Number.isInteger(row.colorIndex) ? row.colorIndex : 0, weekday, start, end, startDate, endDate,
        });
      }
    }
  }
  meetings.sort((a, b) => a.weekday - b.weekday || a.start - b.start || a.id.localeCompare(b.id));
  // Undated weekly records should not repeat through the break between terms.
  if (meetings.length && (!classesStart || !classesEnd)) {
    const window = termApproximateWindow(plan.termCode);
    if (window) {
      classesStart ??= new Date(window.start);
      classesEnd ??= new Date(window.end);
    }
  }
  return {
    generatedAt: now, termCode: plan.termCode, termName: termName(catalog.term), planName: plan.name,
    classesStart, classesEnd, meetings,
  };
}

const campusDay = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
});

export function widgetISODay(date: Date): string {
  const parts = Object.fromEntries(campusDay.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Shift calendar days, not 24-hour durations, across daylight saving changes. */
export function campusMidnight(date: Date, offset = 0): Date {
  const [year, month, day] = widgetISODay(date).split("-").map(Number);
  return new Date(newYorkEpochMs(year, month, day + offset));
}

/** Classes on the same campus day as `date`, including ones that have finished. */
export function widgetClassesOn(data: WidgetScheduleData, date: Date): WidgetOccurrence[] {
  const iso = widgetISODay(date);
  if (data.classesStart && iso < widgetISODay(data.classesStart)) return [];
  if (data.classesEnd && iso > widgetISODay(data.classesEnd)) return [];
  const [year, month, day] = iso.split("-").map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const at = (minutes: number) => new Date(newYorkEpochMs(year, month, day, 0, minutes));
  return data.meetings
    .filter((meeting) => meeting.weekday === weekday
      && (!meeting.startDate || meeting.startDate <= iso)
      && (!meeting.endDate || iso <= meeting.endDate))
    .sort((a, b) => a.start - b.start)
    .map((meeting) => ({ meeting, start: at(meeting.start), end: at(meeting.end) }));
}

/** Upcoming or in-progress classes, in order. Looks ahead two weeks. */
export function widgetOccurrences(data: WidgetScheduleData, date: Date, limit = 10): WidgetOccurrence[] {
  if (!data.meetings.length || limit <= 0) return [];
  const results: WidgetOccurrence[] = [];
  for (let offset = 0; offset < 14; offset++) {
    const day = campusMidnight(date, offset);
    for (const item of widgetClassesOn(data, day)) {
      if (item.end <= date) continue;
      results.push(item);
      if (results.length >= limit) return results;
    }
  }
  return results;
}
