import type { CourseKey } from "./models";
import type { WatchItem } from "./user";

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

export function isWatchItem(value: unknown): value is WatchItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<WatchItem>;
  return isWatchTerm(item.termCode) && isCRN(item.crn) && isWatchCourse(item.courseKey)
    && typeof item.courseTitle === "string" && typeof item.sectionLabel === "string"
    && typeof item.notifyOnWaitlist === "boolean"
    && (item.missing === undefined || typeof item.missing === "boolean")
    && (item.checkGeneration === undefined || (Number.isSafeInteger(item.checkGeneration) && item.checkGeneration > 0))
    && (item.checkVersion === undefined || (Number.isSafeInteger(item.checkVersion) && item.checkVersion > 0))
    && (item.pendingDelivery === undefined || item.pendingDelivery === "seats" || item.pendingDelivery === "waitlist")
    && Number.isFinite(item.addedAt)
    && (item.lastCheckedAt == null || Number.isFinite(item.lastCheckedAt))
    && (item.lastNotifiedAt == null || Number.isFinite(item.lastNotifiedAt))
    && [item.lastSeatsRemaining, item.lastWaitlistRemaining, item.seatCapacity].every(Number.isSafeInteger);
}
