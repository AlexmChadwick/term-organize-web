/** SPDX-License-Identifier: AGPL-3.0-only */

import type { CourseKey } from "./models";

function normalized(text: string): string {
  return text.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Drop the entire field before truncation or filename conversion can hide a match. */
export function privateText(text: string, identities: readonly string[] = []): boolean {
  const value = normalized(text);
  const address = value.replace(/[[(]\s*(at|dot)\s*[\])]/g, " $1 ");
  return /@|%(?:25)*40|\b(?:student[ _-]*(?:name|id|number|email)\b|nu[ _-]*id\b|student\s*:|email\s*:)/.test(value)
    || /\bat\s+[\w-]+(?:\.|\s+dot\s+)\w+/.test(address)
    || /(?:\p{Nd}[ ._()\p{Pd}]*){8}\p{Nd}/u.test(value)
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
