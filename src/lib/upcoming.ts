/**
 * The home page's Class Agenda and Up Next views.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import {
  campusMidnight, widgetClassesOn, widgetISODay, widgetOccurrences,
  type WidgetOccurrence, type WidgetScheduleData,
} from "./widget-schedule";

const calendarDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", weekday: "long", month: "short", day: "numeric",
});

export function agendaDayLabel(date: Date, now: Date): string {
  const day = widgetISODay(date);
  if (day === widgetISODay(now)) return "Today";
  if (day === widgetISODay(campusMidnight(now, 1))) return "Tomorrow";
  return calendarDate.format(date);
}

/** TodayScheduleWidget shows the whole day of the first unfinished class. */
export function classAgenda(data: WidgetScheduleData, now: Date) {
  // Like UpNextClass, preview the first class even when the term is weeks away.
  const anchor = data.classesStart && data.classesStart > now ? data.classesStart : now;
  const upcoming = widgetOccurrences(data, anchor, 3);
  const next = upcoming[0];
  const items = next ? widgetClassesOn(data, next.start) : [];
  const ended = data.classesEnd != null && widgetISODay(now) > widgetISODay(data.classesEnd);
  return { items, upcoming, ended };
}

/** ScheduleTimelineProvider refreshes on every start, end and local midnight. */
export function nextAgendaRefresh(items: readonly WidgetOccurrence[], now: Date): number {
  let next = campusMidnight(now, 1).getTime();
  for (const item of items) {
    if (item.start > now) next = Math.min(next, item.start.getTime());
    if (item.end > now) next = Math.min(next, item.end.getTime());
  }
  return next;
}
