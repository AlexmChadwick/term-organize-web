/** SPDX-License-Identifier: AGPL-3.0-only */

import { keyId, type CourseKey } from "./models";
import { catalogKey, isCRN, isTermCode } from "./privacy";
import type { WatchItem } from "./user";

export const PUSH_WATCH_LIMIT = 40;

export type PushWatch = Pick<WatchItem,
  "termCode" | "crn" | "courseKey" | "lastSeatsRemaining" | "lastWaitlistRemaining" | "notifyOnWaitlist"
>;

// Banner limits distinct courses per request. Push limits sections per subscription separately.
export const WATCH_COURSE_LIMIT = 40;

export function* watchBatches(watches: PushWatch[]) {
  const terms = new Map<string, Map<string, CourseKey>>();
  for (const { termCode, courseKey } of watches) {
    const courses = terms.get(termCode) ?? new Map<string, CourseKey>();
    const { subject, number } = courseKey;
    courses.set(keyId(courseKey), { subject, number });
    terms.set(termCode, courses);
  }
  for (const [term, courses] of terms) {
    const keys = [...courses.values()];
    for (let i = 0; i < keys.length; i += WATCH_COURSE_LIMIT) {
      yield { term, courses: keys.slice(i, i + WATCH_COURSE_LIMIT) };
    }
  }
}

function seatCount(value: unknown, min = 0): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= 99_999;
}

/** Construct a fresh payload, including the nested key. Never copy arbitrary JSON into a request. */
function pushWatch(value: unknown): PushWatch | null {
  if (!value || typeof value !== "object") return null;
  const { termCode, crn, courseKey, lastSeatsRemaining, lastWaitlistRemaining, notifyOnWaitlist } = value as Partial<PushWatch>;
  const key = catalogKey(courseKey);
  if (!isTermCode(termCode) || typeof crn !== "string" || !isCRN(crn) || !key ||
      key.subject !== key.subject.toUpperCase() || key.number !== key.number.toUpperCase() ||
      // Banner reports negative available seats for overenrolled sections.
      !seatCount(lastSeatsRemaining, -99_999) || !seatCount(lastWaitlistRemaining) ||
      typeof notifyOnWaitlist !== "boolean") return null;
  return { termCode, crn, courseKey: key, lastSeatsRemaining, lastWaitlistRemaining, notifyOnWaitlist };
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
  const { courseTitle, sectionLabel, addedAt, seatCapacity, lastCheckedAt, lastNotifiedAt, isMissing } = value as WatchItem;
  if (typeof courseTitle !== "string" || typeof sectionLabel !== "string" ||
      !Number.isFinite(addedAt) || !seatCount(seatCapacity) ||
      (lastCheckedAt != null && !Number.isFinite(lastCheckedAt)) ||
      (lastNotifiedAt != null && !Number.isFinite(lastNotifiedAt))) return null;
  return { ...watch, ...(isMissing === true && { isMissing: true }), courseTitle, sectionLabel, addedAt, seatCapacity, lastCheckedAt, lastNotifiedAt };
}
