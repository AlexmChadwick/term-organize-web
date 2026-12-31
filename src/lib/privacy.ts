/** SPDX-License-Identifier: AGPL-3.0-only */

import type { CourseKey } from "./models";

// PDF columns and View Plan lines must recognize the same identity labels.
export const identityLabel = /(?:student(?:\s*(?:name|id|number|e-?mail))?|nu\s*id|e-?mail)/i;

function normalized(text: string): string {
  return text.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function hasEmail(value: string): boolean {
  const address = value
    .replace(/%(?:25)*40|\[\s*at\s*\]|\(\s*at\s*\)/g, "@")
    .replace(/\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\))\s*| dot /g, ".");
  return /(?:^|[^\p{L}\p{N}._%+-])[\p{L}\p{N}_%+-][\p{L}\p{N}._%+-]*\s*@\s*(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?![\p{L}\p{N}_-])/u.test(address);
}

function hasIdentifier(value: string): boolean {
  // A reminder to bring an ID is ordinary planner text. A labeled number can be short.
  if (/\b(?:student[ _-]*(?:id|number)|nu[ _-]*id)\s*[:#-]?\s*\p{Nd}/u.test(value)) return true;
  // Older imports can have a short labeled ID joined directly to a plan name.
  if (/(?:student[ _-]*(?:id|number)|nu[ _-]*id)\s*:\s*\p{Nd}/u.test(value)) return true;
  // Room and course lists also use spaces. Only accept those groups after an ID label.
  return /(?<!\p{Nd})\p{Nd}{9}(?!\p{Nd})/u.test(value)
    || /(?<!\p{Nd})\p{Nd}{3}([._\p{Pd}])(?:\p{Nd}{3}\1\p{Nd}{3}|\p{Nd}{2}\1\p{Nd}{4})(?!\p{Nd})/u.test(value)
    || /\bid\s*[:#-]?\s*\p{Nd}{3} (?:\p{Nd}{3} \p{Nd}{3}|\p{Nd}{2} \p{Nd}{4})(?!\p{Nd})/u.test(value);
}

/** Drop the entire field before truncation or filename conversion can hide a match. */
export function privateText(text: string, identities: readonly string[] = []): boolean {
  const value = normalized(text);
  // Quotes and punctuation can start a path in pasted prose. Catalog
  // routes such as undergraduate/... and /graduate/... are public.
  if (/(?:^|[^\p{L}\p{N}_/])(?:file:(?:[\\/]|[a-z]:)|[a-z]:[\\/]|\\\\|(?:~|\.{1,2})[\\/])/u.test(value)) return true;
  if (/(?:^|[^\p{L}\p{N}_/])\/(?:users|home|root|private|tmp|var|workspace|mnt|volumes|media|storage|run\/media|[a-z]\/users|cygdrive)\//u.test(value)) return true;
  return /\bstudent(?:[ _-]*name)?\s*:\s*\p{L}/u.test(value)
    || hasEmail(value)
    || hasIdentifier(value)
    || identities.some((identity) => {
      const token = normalized(identity);
      if (!token || !value.includes(token)) return false;
      // A short name like Al is a word in "Ask Al", but only part of "Fall" or "Algebra".
      if (/^[\p{L}\p{M}]{1,4}$/u.test(token)) return value.split(/[^\p{L}\p{M}\p{N}]+/u).includes(token);
      return token.length >= 2;
    });
}

export function publicLabel(text: string, fallback = "", identities: readonly string[] = []): string {
  return privateText(text, identities) ? fallback : text;
}

export interface PlannerPrivacy {
  identities?: readonly string[];
  removed?: Set<string>;
}

/** Only report field names from the planner schema, never the matched text. */
export function plannerLabel(field: string, text: string, privacy: PlannerPrivacy, fallback = ""): string {
  const label = publicLabel(text, fallback, privacy.identities);
  if (label !== text) {
    const name = field === "name" ? "plan name" : field === "title" ? "course title" : field;
    privacy.removed?.add(name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase());
  }
  return label;
}

/** Legacy imports can repeat a student header in a plan name or row title. */
export function studentIdentities(raw: unknown): string[] {
  if (!raw || typeof raw !== "object") return [];
  return Object.entries(raw).flatMap(([field, value]) =>
    /^(?:student(?:name|id|number|email)?|nuid)$/i.test(field.replace(/[ _-]/g, "")) && typeof value === "string" && value.trim()
      ? [value.trim()] : [],
  );
}

/** Only catalog identifiers belong in course links and Banner requests. */
export function catalogKey(value: unknown): CourseKey | null {
  if (!value || typeof value !== "object") return null;
  const { subject, number } = value as Partial<CourseKey>;
  if (typeof subject !== "string" || !/^[a-z]{2,5}$/i.test(subject)) return null;
  if (typeof number !== "string" || !/^\d{3,4}[a-z]?$/i.test(number)) return null;
  return privateText(`${subject} ${number}`) ? null : { subject, number };
}

export function isCRN(value: unknown): boolean {
  return typeof value === "string" && /^\d{5}$/.test(value);
}

export function isTermCode(value: unknown): value is string {
  return typeof value === "string" && /^\d{6}$/.test(value);
}

/** UUIDs can contain runs of digits. Other IDs must be short, non-personal tokens. */
export function isPlanId(value: unknown, identities: readonly string[] = []): value is string {
  return typeof value === "string" && (
    /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value)
    || (/^[\w-]{1,80}$/.test(value) && !privateText(value, identities))
  );
}
