/**
 * Schedule exports for registration and sharing.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { calendarName, scheduleFileName } from "../ics";
import {
  DAY_SHORT, courseColorAt, creditsLabel, dayCompactLabel, instructorLabel, keyId,
  meetingIsOnline, meetingLocation, meetingTimeLabel, scheduleSummary, sectionIsOnline, termName,
  termShortName, timeLabel, weeklyMeetings, withAsciiHyphens, type CourseSection, type Term,
} from "../models";
import { placeColumns, weeklyBlocks } from "./calendar-layout";
import type { ResolvedPlan } from "./plan-edits";

export function registrationText(sections: CourseSection[]): string {
  return sections.map((section) => section.crn).join("\n");
}

function legendDetails(section: CourseSection): string[] {
  const weekly = weeklyMeetings(section);
  if (!weekly.length) return [scheduleSummary(section)];
  const lines = weekly.map((meeting) => {
    const online = meetingIsOnline(meeting) || (!meeting.buildingCode && !meeting.building && sectionIsOnline(section));
    const location = online ? "Online" : meetingLocation(meeting);
    return `${dayCompactLabel(meeting.days)} ${meetingTimeLabel(meeting)} · ${location}`;
  });
  return [...new Set(lines)];
}

export function scheduleImage(resolved: ResolvedPlan, term: Term) {
  const rows = resolved.entries.flatMap((entry) => entry.selected.map((section) => {
    const code = withAsciiHyphens(keyId(section));
    const color = courseColorAt(entry.planCourse.colorIndex);
    const sectionTitle = [section.classType, section.sectionNumber].filter(Boolean).join(" ");
    const lines = [
      `${code} · ${entry.course?.title || section.title}`,
      `${sectionTitle} · CRN ${section.crn}`,
      ...legendDetails(section),
    ];
    if (section.instructors?.length) lines.push(instructorLabel(section));
    const blocks = weeklyBlocks(section).map((block) => ({ ...block, code, color }));
    return { lines: lines.map(withAsciiHyphens), color, blocks };
  }));
  const blocks = placeColumns(rows.flatMap((row) => row.blocks));
  const weekends = blocks.some(({ day }) => day === 0 || day === 6);
  const startHour = blocks.length ? Math.max(0, Math.floor(Math.min(...blocks.map((b) => b.start)) / 60)) : 8;
  const endHour = blocks.length
    ? Math.min(24, Math.max(startHour + 4, Math.ceil(Math.max(...blocks.map((b) => b.end)) / 60)))
    : 18;
  return {
    title: withAsciiHyphens(resolved.plan.name.trim() || "Schedule"),
    subtitle: withAsciiHyphens(`${termName(term)} · ${creditsLabel(resolved.credits.min, resolved.credits.max)}`),
    filename: scheduleFileName(calendarName(resolved.plan.name, termShortName(term)), "png"),
    rows, blocks, startHour, endHour,
    days: weekends ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5],
  };
}

export async function shareImage(resolved: ResolvedPlan, term: Term) {
  const { title, subtitle, filename, rows, blocks, days, startHour, endHour } = scheduleImage(resolved, term);
  if (!rows.length) return;
  const columnWidth = Math.max(104, ...blocks.map((block) => block.columns * 72));
  const width = 84 + days.length * columnWidth;
  const hourHeight = 40;
  const top = 92;
  const legendTop = top + (endHour - startHour) * hourHeight + 24;
  const lineHeight = 17;
  const rowGap = 16;
  const height = rows.reduce((y, row) => y + row.lines.length * lineHeight + rowGap, legendTop);
  const canvas = document.createElement("canvas");
  canvas.width = width * 3;
  canvas.height = height * 3;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(3, 3);
  ctx.fillStyle = "#fffcf8";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#1c1416";
  ctx.font = "600 20px sans-serif";
  ctx.fillText(title, 16, 32, width - 32);
  ctx.font = "14px sans-serif";
  ctx.fillStyle = "#6e6164";
  ctx.fillText(subtitle, 16, 54, width - 32);

  ctx.font = "12px sans-serif";
  days.forEach((day, i) => ctx.fillText(DAY_SHORT[day], 68 + i * columnWidth, top - 10));
  for (let hour = startHour; hour <= endHour; hour++) {
    const y = top + (hour - startHour) * hourHeight;
    ctx.fillStyle = "#6e6164";
    ctx.fillText(timeLabel(hour * 60), 8, y + 4, 50);
    ctx.fillStyle = "#eae3df";
    ctx.fillRect(64, y, width - 80, 1);
  }
  for (const block of blocks) {
    const laneWidth = columnWidth / block.columns;
    const x = 64 + days.indexOf(block.day) * columnWidth + block.column * laneWidth;
    const y = top + (block.start / 60 - startHour) * hourHeight;
    const h = Math.max(1, (block.end - block.start) * hourHeight / 60);
    ctx.fillStyle = block.color.fill;
    ctx.fillRect(x, y, laneWidth - 4, h);
    ctx.fillStyle = "#1c1416";
    if (h >= 15) ctx.fillText(block.code, x + 4, y + 13, laneWidth - 12);
    if (h >= 30) ctx.fillText(timeLabel(block.start), x + 4, y + 27, laneWidth - 12);
  }

  let y = legendTop;
  for (const { lines, color } of rows) {
    ctx.fillStyle = color.stroke;
    ctx.fillRect(16, y, 4, lines.length * lineHeight);
    lines.forEach((line, j) => {
      ctx.fillStyle = j ? "#6e6164" : "#1c1416";
      ctx.font = j ? "13px sans-serif" : "600 14px sans-serif";
      ctx.fillText(line, 30, y + 13 + j * lineHeight, width - 46);
    });
    y += lines.length * lineHeight + rowGap;
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
