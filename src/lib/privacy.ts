/** SPDX-License-Identifier: AGPL-3.0-only */

import type { CourseKey } from "./models";

function normalized(text: string): string {
  return text.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Drop the entire field before truncation or filename conversion can hide a match. */
export function privateText(text: string, identities: readonly string[] = []): boolean {
  const value = normalized(text);
  return /@|%40|\b(?:student[ _-]*(?:name|id|number|email)|nu[ _-]*id|student\s*:|email\s*:)/.test(value)
    || /\bat\b\s*\]?\)?\s*[\w.-]+\s*(?:\[|\()?dot\b\s*(?:\]|\))?\s*\w+/.test(value)
    || /(?:\d[ .()-]*){8}\d/.test(value)
    || identities.some((identity) => identity.length >= 2 && value.includes(normalized(identity)));
}

export function publicLabel(text: string, fallback = "", identities: readonly string[] = []): string {
  return privateText(text, identities) ? fallback : text;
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
  if (typeof subject !== "string" || !/^[a-z]{2,5}$/i.test(subject) || privateText(subject)) return null;
  if (typeof number !== "string" || !/^\d{3,4}[a-z]?$/i.test(number)) return null;
  return { subject, number };
}

export function isCRN(value: unknown): value is string {
  return typeof value === "string" && /^\d{5}$/.test(value);
}
