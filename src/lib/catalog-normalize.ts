/**
 * Cleans meetings, waitlists and instructor emails on a term catalog.
 *
 * Pure module: no IndexedDB and no Node filesystem APIs, so the browser cache
 * and the server catalog store can share it.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { publishedInstructorEmail } from "./instructor-email";
import { Day, normalizeWaitlist, type Instructor, type Meeting, type TermCatalog } from "./models";

function trimmed(value: unknown): string | null {
  return typeof value === "string" ? value.trim() || null : null;
}

function minute(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 1440 ? value : null;
}

/** Shared by live responses and saved catalogs. Times here are minutes after midnight. */
export function normalizeMeeting(meeting: Meeting): Meeting {
  const start = minute(meeting.start);
  const end = minute(meeting.end);
  const room = trimmed(meeting.room);
  return {
    ...meeting,
    days: Number.isInteger(meeting.days) && meeting.days >= 0 ? meeting.days & Day.all : 0,
    start,
    end: start != null && end != null && end <= start ? null : end,
    buildingCode: trimmed(meeting.buildingCode),
    building: trimmed(meeting.building),
    room: room?.toUpperCase() === "ROOM" ? null : room,
    campusCode: trimmed(meeting.campusCode),
    kind: trimmed(meeting.kind) ?? "Class",
  };
}

/** Filters instructor emails while preserving omitted and null fields. */
export function normalizeBundledCatalog(catalog: TermCatalog, expectedTerm?: string): TermCatalog {
  if (expectedTerm != null && catalog?.term?.code !== expectedTerm) {
    throw new Error("The catalog does not match the requested term.");
  }
  // A keyed snapshot must be indexable. Older standalone archives can be
  // section-only and still need meeting and waitlist normalization.
  if (expectedTerm != null && ![catalog.courses, catalog.sections, catalog.subjects, catalog.attributes, catalog.campuses].every(Array.isArray)) {
    throw new Error("The catalog is missing a required collection.");
  }
  return normalizeWaitlist({
    ...catalog,
    sections: catalog.sections.map((section) => ({
      ...section,
      ...(section.meetings && { meetings: section.meetings.map(normalizeMeeting) }),
      ...(section.instructors && { instructors: section.instructors.map(normalizeInstructor) }),
    })),
  });
}

function normalizeInstructor(instructor: Instructor): Instructor {
  const { email, ...fields } = instructor;
  if (typeof email !== "string") return instructor;
  const published = publishedInstructorEmail(email);
  return published === undefined ? fields : { ...fields, email: published };
}
