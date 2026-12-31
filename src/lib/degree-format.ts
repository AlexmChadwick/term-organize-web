/**
 * Degree-audit "View Plan" text layout.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Web port of Logic/DegreePlan/DegreePlanFormat.swift. The layout was
 * reimplemented from Northeastern's planner export; no audit-system code is included.
 */

import type { CourseKey } from "./models";
import { catalogKey, identityLabel, plannerLabel, publicLabel, studentIdentities } from "./privacy";
import { newId } from "./user";
import type { DegreePlan, DegreePlanCourse, DegreePlanTerm, PlanSeason } from "./requirements";
import { DEFAULT_DEGREE_PLAN_NAME, parsePlanSeason, seasonStartMonth, sortPlanTerms, termCredits, visiblePlanName } from "./requirements";

export const DEGREE_SEPARATOR = "-".repeat(115);
export const TITLE_LENGTH = 30;

export class DegreeImportError extends Error {
  constructor(readonly code: "unreadable" | "notADegreePlan", message: string) {
    super(message);
  }
}

export interface ParseResult {
  plan: DegreePlan;
  skippedLineCount: number;
  removedFields: string[];
}

const studentHeader = new RegExp(`^${identityLabel.source}\\s*:\\s*(.*)$`, "i");
const embeddedHeader = new RegExp(`${identityLabel.source}:`, "i");

export function parseDegreePlanText(text: string): ParseResult {
  const now = Date.now();
  const plan: DegreePlan = {
    id: newId(),
    name: "",
    completed: [],
    terms: [],
    isPrimary: false,
    createdAt: now,
    updatedAt: now,
    substitutions: [],
    courseEquivalences: [],
  };
  let skippedLineCount = 0;
  // Split all View Plan newline forms before normalization can join two headers.
  const lines = text.split(/[\r\n\v\f\u0085\u2028\u2029]+/u).map(normalizePlanLine);
  const identities = lines.flatMap((line) => line.match(studentHeader)?.[1] || []);
  const privacy = { identities, removed: new Set<string>() };
  let sawStructure = false;
  type Section = "header" | "completed" | "term" | "between";
  let section: Section = "header";

  for (const line of lines) {
    if (!line || line === "-" || line === "•") continue;
    // Only accept a complete leading label. If spacing still hides a label
    // in another field, reject the import before any of its values are saved.
    const student = studentHeader.exec(line);
    const value = student?.[1] ?? line;
    const compact = value.normalize("NFKC").replaceAll(" ", "");
    if (embeddedHeader.test(compact) || (student && /(?:printed|planname|program):/i.test(compact))) {
      throw new DegreeImportError("unreadable", "Could not separate student details. Import text with each header on its own line.");
    }
    if (student) continue;
    const printed = headerValue(line, "Printed:");
    if (printed != null) {
      plan.printedAt = parsePrintedDate(printed) ?? undefined;
      continue;
    }
    const name = headerValue(line, "Degree Audit Plan Name:") ?? headerValue(line, "Plan Name:");
    if (name != null) {
      plan.name = plannerLabel("name", name, privacy, "Imported Plan");
      sawStructure = true;
      continue;
    }
    const program = headerValue(line, "Program:");
    if (program != null) {
      plan.program = plannerLabel("program", program.trim(), privacy) || null;
      continue;
    }
    if (line.toLowerCase().startsWith("completed courses")) {
      section = "completed";
      sawStructure = true;
      continue;
    }
    if (isSeparator(line)) {
      section = "between";
      continue;
    }
    const term = parseTermHeader(line);
    if (term) {
      plan.terms.push(term);
      section = "term";
      sawStructure = true;
      continue;
    }
    const course = parseCourseLine(line);
    if (course) {
      course.label = plannerLabel("label", course.label, privacy, "Course");
      course.title = plannerLabel("title", course.title, privacy);
      if (section === "term") plan.terms[plan.terms.length - 1]!.courses.push(course);
      else if (section === "between") {
        if (plan.terms.length === 0) plan.completed.push(course);
        else plan.terms[plan.terms.length - 1]!.courses.push(course);
      } else plan.completed.push(course);
      continue;
    }
    skippedLineCount++;
  }

  if (!sawStructure || (plan.completed.length === 0 && plan.terms.length === 0 && !plan.name)) {
    throw new DegreeImportError(
      "notADegreePlan",
      "This doesn't look like a degree audit plan. In the degree audit planner, open your plan and choose View Plan, then import the PDF it creates.",
    );
  }
  if (!plan.name) plan.name = "Imported Plan";
  sortPlanTerms(plan);
  return { plan, skippedLineCount, removedFields: [...privacy.removed] };
}

export function parseTermHeader(line: string): DegreePlanTerm | null {
  const match = line.match(/^(.+?)\s+(\d{4})\s*\(\s*\d+(?:\.\d+)?\s*Hours?\s*\)$/i);
  if (!match) return null;
  const season = parsePlanSeason(match[1]!);
  const year = Number(match[2]);
  if (!season || !year) return null;
  return { id: newId(), season, year, courses: [] };
}

export function parseCourseLine(line: string): DegreePlanCourse | null {
  const match = line.match(/^(.+?)\s*\(\s*(\d+(?:\.\d+)?)\s*Hours?\s*\)\s*(.*)$/i);
  if (!match) return null;
  const credits = Number(match[2]);
  if (!Number.isFinite(credits)) return null;
  const code = match[1]!.trim();
  const title = match[3]!.trim();
  const key = parseAuditCourseCode(code);
  if (key) return { id: newId(), key, label: `${key.subject} ${key.number}`, title, credits };
  if (code.length > 40 || code.includes(":")) return null;
  return { id: newId(), key: null, label: code, title, credits };
}

export function parseAuditCourseCode(code: string): CourseKey | null {
  const match = code.toUpperCase().match(/^([A-Z]{2,5})\s*(\d{4}[A-Z]?)$/);
  return match ? catalogKey({ subject: match[1], number: match[2] }) : null;
}

export function normalizePlanLine(line: string): string {
  let text = "";
  for (const ch of line) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f || /\s/u.test(ch)) text += " ";
    else if (categoryFormat(ch)) continue;
    else text += ch;
  }
  text = text.replace(/ {2,}/g, " ").trim();
  const bullets = new Set(["-", "•", "–", "—"]);
  if (text && bullets.has(text[0]!) && !isSeparator(text)) {
    text = text.replace(/^[-•–—]+/, "").trim();
  }
  return text;
}

function categoryFormat(ch: string): boolean {
  return /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/.test(ch);
}

function headerValue(line: string, label: string): string | null {
  if (!line.toLowerCase().startsWith(label.toLowerCase())) return null;
  return line.slice(label.length).trim();
}

function isSeparator(line: string): boolean {
  return line.length >= 10 && [...line].every((c) => c === "-" || c === "_" || c === "=");
}

export function parsePrintedDate(value: string): number | null {
  const formats = [/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?:\s*([AP]M))?)?$/i];
  const m = value.trim().match(formats[0]!);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  const year = Number(m[3]);
  let hour = m[4] != null ? Number(m[4]) : 0;
  const minute = m[5] != null ? Number(m[5]) : 0;
  const ampm = m[6]?.toUpperCase();
  if (ampm === "PM" && hour < 12) hour += 12;
  if (ampm === "AM" && hour === 12) hour = 0;
  // Interpret as America/New_York. Approximate with a fixed offset check via Intl.
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute);
  const tz = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  // Find the UTC instant whose New York wall clock matches.
  for (const offset of [4, 5]) {
    const instant = Date.UTC(year, month - 1, day, hour + offset, minute);
    const parts = Object.fromEntries(tz.formatToParts(new Date(instant)).map((p) => [p.type, p.value]));
    if (Number(parts.year) === year && Number(parts.month) === month && Number(parts.day) === day && Number(parts.hour) === hour && Number(parts.minute) === minute) {
      return instant;
    }
  }
  return utcGuess;
}

// Keep the audit's decimal point for whole hours. Use plain decimal notation
// even when Number.toString() would use an exponent the parser cannot read.
const hoursFormat = new Intl.NumberFormat("en-US", { useGrouping: false, maximumSignificantDigits: 21 });

export function hoursLabel(credits: number): string {
  const number = hoursFormat.format(credits) + (Number.isInteger(credits) ? ".0" : "");
  return `(${number} ${credits === 1 ? "Hour" : "Hours"})`;
}

export function exportCode(course: DegreePlanCourse): string {
  if (!course.key) return course.label;
  const subject = course.key.subject.length < 4 ? course.key.subject.padEnd(4, " ") : course.key.subject;
  return subject + course.key.number;
}

export function courseLine(course: DegreePlanCourse, identities: readonly string[] = []): string {
  const label = publicLabel(exportCode(course), "Course", identities);
  const title = publicLabel(course.title, "", identities);
  return `${label} ${hoursLabel(course.credits)} ${title.slice(0, TITLE_LENGTH)}`;
}

export function termHeader(term: DegreePlanTerm): string {
  const name = {
    winter: "Winter",
    spring: "Spring",
    summerA: "Summer Session A",
    summerFull: "Summer Full",
    summerB: "Summer Session B",
    fall: "Fall",
  }[term.season];
  const gap = name.includes(" ") ? " " : "  ";
  return `${name}${gap}${term.year} ${hoursLabel(termCredits(term))} `;
}

export function printedLine(date: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return `Printed:  ${parts.month}/${parts.day}/${parts.year} ${parts.hour}:${parts.minute}`;
}

export function headerLines(plan: DegreePlan, printedAt = new Date()): string[] {
  const identities = studentIdentities(plan);
  return [
    printedLine(printedAt),
    `Degree Audit Plan Name:\t${visiblePlanName(publicLabel(plan.name, "", identities), DEFAULT_DEGREE_PLAN_NAME)}`,
    `Program:\t\t${publicLabel(plan.program ?? "", "", identities)}`,
  ];
}

/** Indent 1 is a section or separator; indent 2 is a course. */
export function bodyLines(plan: DegreePlan): { indent: number; text: string }[] {
  const identities = studentIdentities(plan);
  const lines: { indent: number; text: string }[] = [{ indent: 1, text: "Completed Courses:  " }];
  for (const course of plan.completed) lines.push({ indent: 2, text: courseLine(course, identities) });
  for (const term of plan.terms) {
    lines.push({ indent: 1, text: DEGREE_SEPARATOR });
    lines.push({ indent: 1, text: termHeader(term) });
    for (const course of term.courses) lines.push({ indent: 2, text: courseLine(course, identities) });
  }
  return lines;
}

export function degreePlanText(plan: DegreePlan, printedAt = new Date()): string {
  const header = headerLines(plan, printedAt);
  const body = bodyLines(plan).map((line) => `${"  ".repeat(line.indent)}${line.text}`);
  return [...header, ...body].join("\n");
}

export function bannerCodeForSeason(season: PlanSeason, year: number): string {
  switch (season) {
    case "fall":
      return `${year + 1}10`;
    case "winter":
      return `${year}20`;
    case "spring":
      return `${year}30`;
    case "summerA":
      return `${year}40`;
    case "summerFull":
      return `${year}50`;
    case "summerB":
      return `${year}60`;
  }
}

export { seasonStartMonth };
