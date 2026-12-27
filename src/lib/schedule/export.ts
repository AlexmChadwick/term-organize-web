/**
 * Schedule exports for registration and sharing.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { calendarName, scheduleFileName } from "../ics";
import {
  DAY_SHORT, courseColorAt, creditsLabel, dayIndices, instructorLabel, keyId,
  meetingIsOnline, meetingLocation, scheduleSummary, sectionIsOnline, termName,
  termShortName, timeLabel, weeklyMeetings, withAsciiHyphens, type CourseSection, type Term,
} from "../models";
import type { ResolvedPlan } from "./plan-edits";

export function registrationText(sections: CourseSection[]): string {
  return sections.map((section) => section.crn).join("\n");
}

function legendDetails(section: CourseSection): string {
  const weekly = weeklyMeetings(section);
  if (!weekly.length) return scheduleSummary(section);
  const physical = weekly.find((m) => !meetingIsOnline(m) && (m.buildingCode || m.building));
  const location = physical ? meetingLocation(physical)
    : sectionIsOnline(section) || weekly.some(meetingIsOnline) ? "Online"
    : "Location TBA";
  return `${scheduleSummary(section)} · ${location}`;
}

export function scheduleImage(resolved: ResolvedPlan, term: Term) {
  const rows = resolved.entries.flatMap((entry) => entry.selected.map((section) => {
    const code = withAsciiHyphens(keyId(section));
    const color = courseColorAt(entry.planCourse.colorIndex);
    const sectionTitle = [section.classType, section.sectionNumber].filter(Boolean).join(" ");
    const lines = [
      `${code} · ${entry.course?.title || section.title}`,
      `${sectionTitle} · CRN ${section.crn}`,
      legendDetails(section),
    ];
    if (section.instructors?.length) lines.push(instructorLabel(section));
    const blocks = weeklyMeetings(section).flatMap(({ days, start, end }) =>
      start == null || end == null ? [] : dayIndices(days).map((day) => ({ day, start, end, code, color })),
    );
    return { lines: lines.map(withAsciiHyphens), color, blocks };
  }));
  const blocks = rows.flatMap((row) => row.blocks);
  const weekends = blocks.some(({ day }) => day === 0 || day === 6);
  const startHour = Math.floor(Math.min(...blocks.map((b) => b.start), 8 * 60) / 60);
  const endHour = Math.ceil(Math.max(...blocks.map((b) => b.end), 17 * 60) / 60);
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
  const columnWidth = 104;
  const width = 84 + days.length * columnWidth;
  const hourHeight = 40;
  const top = 92;
  const legendTop = blocks.length ? top + (endHour - startHour) * hourHeight + 24 : 76;
  const height = legendTop + rows.length * 84 + 36;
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

  if (blocks.length) {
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
      const x = 64 + days.indexOf(block.day) * columnWidth;
      const y = top + (block.start / 60 - startHour) * hourHeight;
      const h = Math.max(1, (block.end - block.start) * hourHeight / 60);
      ctx.fillStyle = block.color.fill;
      ctx.fillRect(x, y, columnWidth - 4, h);
      ctx.fillStyle = block.color.text;
      if (h >= 15) ctx.fillText(block.code, x + 4, y + 13, columnWidth - 12);
      if (h >= 30) ctx.fillText(timeLabel(block.start), x + 4, y + 27);
    }
  }

  rows.forEach(({ lines, color }, i) => {
    const y = legendTop + i * 84;
    ctx.fillStyle = color.stroke;
    ctx.fillRect(16, y, 4, lines.length * 17);
    lines.forEach((line, j) => {
      ctx.fillStyle = j ? "#6e6164" : "#1c1416";
      ctx.font = j ? "13px sans-serif" : "600 14px sans-serif";
      ctx.fillText(line, 30, y + 13 + j * 17, width - 46);
    });
  });
  ctx.font = "12px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("Made with Term Organize · unofficial", width / 2, height - 16);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
