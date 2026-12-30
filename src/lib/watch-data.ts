/** SPDX-License-Identifier: AGPL-3.0-only */

import type { WatchItem } from "./user";

export const PUSH_WATCH_LIMIT = 40;

export type PushWatch = Pick<WatchItem,
  "termCode" | "crn" | "courseKey" | "lastSeatsRemaining" | "lastWaitlistRemaining" | "notifyOnWaitlist"
>;

function seatCount(value: unknown, min = 0): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= 99_999;
}

/** Construct a fresh payload, including the nested key. Never copy arbitrary JSON into a request. */
function pushWatch(value: unknown): PushWatch | null {
  if (!value || typeof value !== "object") return null;
  const { termCode, crn, courseKey, lastSeatsRemaining, lastWaitlistRemaining, notifyOnWaitlist } = value as Partial<PushWatch>;
  const { subject, number } = courseKey ?? {};
  if (typeof termCode !== "string" || !/^\d{6}$/.test(termCode) ||
      typeof crn !== "string" || !/^\d{5}$/.test(crn) ||
      typeof subject !== "string" || !/^[A-Z]{2,6}$/.test(subject) ||
      typeof number !== "string" || !/^\d{3,4}[A-Z]?$/.test(number) ||
      // Banner reports negative available seats for overenrolled sections.
      !seatCount(lastSeatsRemaining, -99_999) || !seatCount(lastWaitlistRemaining) ||
      typeof notifyOnWaitlist !== "boolean") return null;
  return { termCode, crn, courseKey: { subject, number }, lastSeatsRemaining, lastWaitlistRemaining, notifyOnWaitlist };
}

export function pushWatchlist(value: unknown): PushWatch[] | null {
  if (!Array.isArray(value)) return null;
  const watches: PushWatch[] = [];
  for (const item of value.slice(0, PUSH_WATCH_LIMIT)) {
    const watch = pushWatch(item);
    if (!watch) return null;
    watches.push(watch);
  }
  return watches;
}

export function decodeWatchItem(value: unknown): WatchItem | null {
  const watch = pushWatch(value);
  if (!watch) return null;
  const { courseTitle, sectionLabel, addedAt, seatCapacity, lastCheckedAt, lastNotifiedAt } = value as WatchItem;
  if (typeof courseTitle !== "string" || typeof sectionLabel !== "string" ||
      !Number.isFinite(addedAt) || !seatCount(seatCapacity) ||
      (lastCheckedAt != null && !Number.isFinite(lastCheckedAt)) ||
      (lastNotifiedAt != null && !Number.isFinite(lastNotifiedAt))) return null;
  return { ...watch, courseTitle, sectionLabel, addedAt, seatCapacity, lastCheckedAt, lastNotifiedAt };
}
