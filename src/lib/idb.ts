/**
 * IndexedDB cache for the term catalog JSON.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { normalizeBundledCatalog } from "./catalog-normalize";
import type { TermCatalog } from "./models";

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

// A cache miss is recoverable. Never index a partial snapshot or a different term.
function checkedCatalog(term: string, catalog: TermCatalog): TermCatalog | null {
  const string = (value: unknown) => typeof value === "string";
  const strings = (value: unknown) => Array.isArray(value) && value.every(string);
  const validInstructors = (people: TermCatalog["sections"][number]["instructors"]) =>
    people == null || (Array.isArray(people) && people.every((person) =>
      string(person?.name) && (person.email == null || string(person.email))));
  if (catalog?.version !== 1 || catalog.term?.code !== term ||
      !Number.isFinite(catalog.generatedAt) || !Number.isFinite(catalog.sectionsUpdatedAt) ||
      ![catalog.attributes, catalog.subjects, catalog.campuses].every((rows) =>
        Array.isArray(rows) && rows.every((row) => string(row?.code) && string(row.name))) ||
      !Array.isArray(catalog.courses) || !catalog.courses.every((course) =>
        string(course?.subject) && string(course.number) && string(course.title) &&
        string(course.description) && strings(course.attributes) && Array.isArray(course.postreqs)) ||
      !Array.isArray(catalog.sections) || !catalog.sections.every((section) =>
        string(section?.crn) && string(section.subject) && string(section.number) &&
        string(section.title) && string(section.campus) && string(section.classType) &&
        strings(section.attributes) && strings(section.crossListCRNs) &&
        Array.isArray(section.meetings) && section.meetings.every((meeting) => string(meeting?.kind)) &&
        validInstructors(section.instructors))) {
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
