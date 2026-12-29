/**
 * IndexedDB cache for the term catalog JSON.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { normalizeBundledCatalog } from "./catalog-normalize";
import type { CourseSection, Meeting, TermCatalog } from "./models";

const DB_NAME = "term-organize";
const STORE = "catalogs";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Catalog cache upgrade blocked"));
    };
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}

const string = (value: unknown) => typeof value === "string";
const strings = (value: unknown) => Array.isArray(value) && value.every(string);
const optionalString = (value: unknown) => value == null || string(value);
const optionalNumber = (value: unknown) => value == null || Number.isFinite(value);

function optionalRequisite(root: unknown): boolean {
  if (root == null) return true;
  // IndexedDB can also store cycles and shared nodes. Only accept JSON trees
  // shallow enough for indexing and rendering to traverse recursively.
  const seen = new Set<object>();
  function valid(node: unknown, depth: number): boolean {
    if (depth > 64 || !node || typeof node !== "object" || Array.isArray(node) || seen.has(node)) return false;
    seen.add(node);
    const course = "s" in node || "n" in node;
    if ([course, "test" in node, "and" in node, "or" in node].filter(Boolean).length !== 1) return false;
    if (course) return "s" in node && string(node.s) && "n" in node && string(node.n);
    if ("test" in node) return string(node.test) && (!("score" in node) || optionalNumber(node.score));
    const children = "and" in node ? node.and : "or" in node ? node.or : null;
    if (!Array.isArray(children)) return false;
    for (const child of children) if (!valid(child, depth + 1)) return false;
    return true;
  }
  return valid(root, 0);
}

function validMeeting(meeting: Meeting): boolean {
  return string(meeting?.kind) && Number.isInteger(meeting.days) && meeting.days >= 0 && meeting.days <= 127 &&
    optionalNumber(meeting.start) && optionalNumber(meeting.end) &&
    [meeting.buildingCode, meeting.building, meeting.room, meeting.campusCode, meeting.startDate, meeting.endDate]
      .every(optionalString);
}

function validSection(section: CourseSection): boolean {
  return string(section?.crn) && string(section.subject) && string(section.number) &&
    string(section.title) && string(section.campus) && string(section.classType) &&
    string(section.sectionNumber) && string(section.partOfTerm) && typeof section.honors === "boolean" &&
    [section.seatCapacity, section.seatsRemaining, section.enrollment,
      section.waitlistCapacity, section.waitlistCount, section.waitlistRemaining].every(Number.isInteger) &&
    optionalString(section.instructionMethod) && optionalString(section.description) &&
    optionalRequisite(section.prereqs) && optionalRequisite(section.coreqs) &&
    [section.creditLow, section.creditHigh, section.creditHours].every(optionalNumber) &&
    strings(section.attributes) && strings(section.crossListCRNs) &&
    Array.isArray(section.meetings) && section.meetings.every(validMeeting) &&
    (section.instructors == null || (Array.isArray(section.instructors) && section.instructors.every((person) =>
      string(person?.name) && typeof person.primary === "boolean" && optionalString(person.email)))) &&
    (section.restrictions == null || (Array.isArray(section.restrictions) && section.restrictions.every((rule) =>
      (rule?.kind === "must" || rule?.kind === "cannot") && string(rule.category) && strings(rule.values))));
}

// A cache miss is recoverable. Never index a partial snapshot or a different term.
function checkedCatalog(term: string, catalog: TermCatalog): TermCatalog | null {
  if (catalog?.version !== 1 || catalog.term?.code !== term ||
      !string(catalog.term.bannerDescription) ||
      !Number.isFinite(catalog.generatedAt) || !Number.isFinite(catalog.sectionsUpdatedAt) ||
      ![catalog.attributes, catalog.subjects, catalog.campuses].every((rows) =>
        Array.isArray(rows) && rows.every((row) => string(row?.code) && string(row.name))) ||
      !Array.isArray(catalog.courses) || !catalog.courses.every((course) =>
        string(course?.subject) && string(course.number) && string(course.title) &&
        string(course.description) && strings(course.attributes) &&
        optionalString(course.college) && optionalString(course.department) &&
        optionalRequisite(course.prereqs) && optionalRequisite(course.coreqs) &&
        Number.isFinite(course.minCredits) && Number.isFinite(course.maxCredits) && optionalNumber(course.defaultCredits) &&
        typeof course.specialTopics === "boolean" && typeof course.detailsLoaded === "boolean" &&
        Array.isArray(course.postreqs) && course.postreqs.every((key) => string(key?.subject) && string(key.number))) ||
      !Array.isArray(catalog.sections) || !catalog.sections.every(validSection)) {
    return null;
  }
  return normalizeBundledCatalog(catalog);
}

export async function idbGetCatalog(term: string): Promise<TermCatalog | null> {
  let db: IDBDatabase | undefined;
  try {
    db = await openDb();
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(term);
    // Validate outside the event handler so malformed records reach the catch.
    const result = await new Promise<TermCatalog>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      tx.onabort = () => reject(tx.error);
    });
    return checkedCatalog(term, result);
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export async function idbSetCatalog(term: string, catalog: TermCatalog): Promise<void> {
  let db: IDBDatabase | undefined;
  try {
    const checked = checkedCatalog(term, catalog);
    if (!checked) return;
    db = await openDb();
    const tx = db.transaction(STORE, "readwrite");
    await new Promise<void>((resolve, reject) => {
      tx.objectStore(STORE).put(checked, term);
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* a full cache is a convenience, not a requirement */
  } finally {
    db?.close();
  }
}
