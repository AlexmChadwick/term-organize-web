import type { CourseKey } from "./models";

export function isWatchTerm(value: unknown): value is string {
  return typeof value === "string" && /^\d{6}$/.test(value);
}

export function isCRN(value: unknown): value is string {
  return typeof value === "string" && /^\d{5}$/.test(value);
}

export function isWatchCourse(value: unknown): value is CourseKey {
  if (!value || typeof value !== "object") return false;
  const { subject, number } = value as Partial<CourseKey>;
  return typeof subject === "string" && /^[A-Z]{2,5}$/.test(subject)
    && typeof number === "string" && /^[0-9A-Z]{3,5}$/.test(number);
}
