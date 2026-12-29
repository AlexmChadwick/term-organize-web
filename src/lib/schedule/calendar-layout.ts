/**
 * Weekly layout shared by the on-screen calendar and schedule image.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { dayIndices, meetingAttendance, weeklyMeetings, type CourseSection } from "../models";

interface TimeBlock {
  day: number;
  start: number;
  end: number;
}

/** Fold single-date records only in the weekly view. ICS keeps the original dates. */
export function weeklyBlocks(section: CourseSection) {
  const seen = new Set<string>();
  const blocks: (TimeBlock & { location: string })[] = [];
  for (const meeting of weeklyMeetings(section)) {
    const { start, end } = meeting;
    if (start == null || end == null) continue;
    const location = meetingAttendance(section, meeting).short;
    for (const day of dayIndices(meeting.days)) {
      const key = `${day}|${start}|${end}|${location}`;
      if (seen.has(key)) continue;
      seen.add(key);
      blocks.push({ day, start, end, location });
    }
  }
  return blocks;
}

/** Reuse free columns within each overlap group, then restore full width after a gap. */
export function placeColumns<T extends TimeBlock>(blocks: readonly T[]) {
  const placed = blocks.map((block) => ({ ...block, column: 0, columns: 1 }));
  placed.sort((a, b) => a.day - b.day || a.start - b.start || a.end - b.end);
  const group: typeof placed = [];
  const ends: number[] = [];
  let groupEnd = 0;

  function finishGroup() {
    for (const block of group) block.columns = ends.length;
    group.length = ends.length = 0;
    groupEnd = 0;
  }

  for (const block of placed) {
    if (block.day !== group[0]?.day || block.start >= groupEnd) finishGroup();
    const free = ends.findIndex((end) => end <= block.start);
    block.column = free < 0 ? ends.length : free;
    ends[block.column] = block.end;
    groupEnd = Math.max(groupEnd, block.end);
    group.push(block);
  }
  finishGroup();
  return placed;
}
