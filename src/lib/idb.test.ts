/**
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { idbGetCatalog, idbSetCatalog } from "./idb";
import { catalogIsNewer, termName, type Instructor, type TermCatalog } from "./models";

const ALLOWED = /^[^\s@]+@(?:northeastern\.edu|neu\.edu)$/i;

const DIRTY: Instructor[] = [
  { name: "Work", primary: true, email: "person@northeastern.edu" },
  { name: "Neu", primary: false, email: "person@NEU.EDU" },
  { name: "Student", primary: false, email: "student@husky.neu.edu" },
  { name: "External", primary: false, email: "other@gmail.com" },
  { name: "Mixed", primary: false, email: "other@gmail.com person@neu.edu" },
  { name: "Dot", primary: false, email: "ed@northeastern.edu." },
  { name: "Sub", primary: false, email: "flo@coe.northeastern.edu" },
  { name: "Look", primary: false, email: "gus@northea\u017ftern.edu" },
  { name: "SmallAt", primary: false, email: "jo\uFE6Bneu.edu" },
  { name: "Omitted", primary: false },
  { name: "Null", primary: false, email: null },
];

function dirtyCatalog(): TermCatalog {
  return {
    version: 1,
    term: { code: "202730", bannerDescription: "Spring 2027 Semester" },
    generatedAt: 0,
    sectionsUpdatedAt: 0,
    courses: [],
    sections: [{
      subject: "TEST", number: "1000", crn: "12345", title: "Example", campus: "", classType: "Lecture",
      sectionNumber: "01", partOfTerm: "", seatCapacity: 1, seatsRemaining: 1, enrollment: 0,
      waitlistCapacity: 0, waitlistCount: 0, waitlistRemaining: 0, honors: false,
      attributes: [], crossListCRNs: [], meetings: [],
      instructors: DIRTY.map((instructor) => ({ ...instructor })) }],
    subjects: [],
    attributes: [],
    campuses: [],
  };
}

function emailsOf(catalog: TermCatalog): (string | null | undefined)[] {
  return (catalog.sections[0]?.instructors ?? []).map((instructor) => instructor.email);
}

interface FakeRequest {
  result?: unknown;
  error: unknown;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
  onupgradeneeded: (() => void) | null;
}

function later(run: () => void) {
  queueMicrotask(run);
}

/** In-memory IndexedDB. Seed the map directly to imitate a catalog cached before filtering. */
function installStub(records: Map<string, unknown> = new Map()): Map<string, unknown> {
  const db = {
    close: vi.fn(),
    objectStoreNames: { contains: (name: string) => name === "catalogs" },
    createObjectStore() {
      return undefined;
    },
    transaction() {
      const tx = {
        error: null as unknown,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        objectStore() {
          return {
            get(key: string): FakeRequest {
              const request: FakeRequest = { onsuccess: null, onerror: null, onupgradeneeded: null, error: null };
              later(() => {
                request.result = records.get(key);
                request.onsuccess?.();
              });
              return request;
            },
            put(value: unknown, key: string) {
              records.set(key, structuredClone(value));
            },
          };
        },
      };
      later(() => tx.oncomplete?.());
      return tx;
    },
  };
  vi.stubGlobal("indexedDB", {
    open(): FakeRequest {
      const request: FakeRequest = { onsuccess: null, onerror: null, onupgradeneeded: null, error: null };
      later(() => {
        request.result = db;
        request.onsuccess?.();
      });
      return request;
    },
  });
  return records;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("IndexedDB catalog cache", () => {
  it.each([
    null, "{", {}, { ...dirtyCatalog(), version: 2 }, { ...dirtyCatalog(), term: { code: "other" } },
    { ...dirtyCatalog(), courses: [null] }, { ...dirtyCatalog(), sections: {} },
    ...[[null], [{ name: "Example", email: ["private"] }], "invalid"].map((instructors) =>
      ({ ...dirtyCatalog(), sections: [{ ...dirtyCatalog().sections[0], instructors }] })),
  ])("treats corrupt or incompatible record %# as a miss", async (record) => {
    installStub(new Map([["202730", record]]));
    expect(await idbGetCatalog("202730")).toBeNull();
  });

  it("allows an equally fresh snapshot to replace a matching term with no description", async () => {
    const previous = dirtyCatalog();
    const remote = dirtyCatalog();
    expect(catalogIsNewer(remote, previous)).toBe(false);
    installStub(new Map([["202730", { ...previous, term: { code: previous.term.code } }]]));
    expect(await idbGetCatalog("202730")).toBeNull();
    await idbSetCatalog("202730", remote);
    expect(termName((await idbGetCatalog("202730"))!.term)).toBe("Spring 2027");
  });

  it.each([
    { prereqs: { test: {} } }, { coreqs: { test: "Exam", score: Infinity } },
    { prereqs: { s: 1, n: "1000" } }, { coreqs: { s: "TEST" } },
    { prereqs: { and: [{ or: [{ s: "TEST", n: {} }] }] } },
    { coreqs: { or: [null] } }, { prereqs: { and: "invalid" } }, { coreqs: [] },
    { coreqs: { and: [], test: {} } }, { prereqs: { or: Array(1) } },
  ])("rejects malformed requisites on read and write (%#)", async (patch) => {
    const good = dirtyCatalog();
    good.courses.push({
      subject: "TEST", number: "1000", title: "Example", description: "", minCredits: 4, maxCredits: 4,
      attributes: [], postreqs: [], specialTopics: false, detailsLoaded: true,
      prereqs: { and: [{ or: [{ s: "TEST", n: "0999" }, { test: "Exam", score: 1 }] }] },
      coreqs: { test: "Placement", score: null },
    });
    for (const field of ["courses", "sections"] as const) {
      const bad = structuredClone(good);
      Object.assign(bad[field][0]!, patch);
      installStub(new Map([["202730", bad]]));
      expect(await idbGetCatalog("202730")).toBeNull();
      await idbSetCatalog("202730", good);
      await idbSetCatalog("202730", bad);
      expect((await idbGetCatalog("202730"))?.courses).toEqual(good.courses);
    }
  });

  it.each(["college", "department"])("rejects malformed course %s on read and write", async (field) => {
    const remote = dirtyCatalog();
    remote.courses.push({
      subject: "TEST", number: "1000", title: "Example", description: "", minCredits: 4, maxCredits: 4,
      attributes: [], postreqs: [], specialTopics: false, detailsLoaded: true, college: null, department: "Testing",
    });
    const bad = structuredClone(remote);
    Object.assign(bad.courses[0]!, { [field]: { bad: true } });
    const records = installStub(new Map([["202730", bad]]));
    expect(catalogIsNewer(remote, bad)).toBe(false);
    expect(await idbGetCatalog("202730")).toBeNull();
    await idbSetCatalog("202730", remote);
    await idbSetCatalog("202730", bad);
    expect(records.get("202730")).toMatchObject({ courses: remote.courses });
    expect((await idbGetCatalog("202730"))?.courses).toEqual(remote.courses);
  });

  it.each([
    { sectionNumber: undefined }, { partOfTerm: null }, { honors: 0 }, { seatCapacity: NaN },
    { seatsRemaining: "1" }, { enrollment: undefined }, { waitlistCount: false },
    { waitlistCapacity: undefined }, { waitlistRemaining: Infinity }, { instructionMethod: {} },
    { instructors: [{ name: "Example" }] }, { meetings: [{ kind: "Class" }] },
    { meetings: [{ kind: "Class", days: 128 }] }, { meetings: [{ kind: "Class", days: 2, start: "9" }] },
    { meetings: [{ kind: "Class", days: 2, room: {} }] },
  ])("rejects a malformed section or meeting on read and write (%#)", async (patch) => {
    const bad = dirtyCatalog();
    Object.assign(bad.sections[0]!, patch);
    const records = installStub(new Map([["202730", bad]]));
    expect(await idbGetCatalog("202730")).toBeNull();
    records.clear();
    await idbSetCatalog("202730", bad);
    expect(records.size).toBe(0);
  });

  it("preserves additive fields and refuses to overwrite with a mismatched term", async () => {
    const records = installStub();
    const extended = { ...dirtyCatalog(), extra: true };
    await idbSetCatalog("202730", extended);
    await idbSetCatalog("202730", { ...dirtyCatalog(), term: { ...extended.term, code: "other" } });
    expect(records.size).toBe(1);
    expect(await idbGetCatalog("202730")).toMatchObject({ extra: true });
  });

  it("tolerates denied access and aborted transactions", async () => {
    for (const indexedDB of [undefined, { open() { throw new Error("denied"); } }, {
      open() {
        const request = { onsuccess: vi.fn(), result: { close: vi.fn(), transaction() {
          const tx = { onabort: vi.fn(), objectStore: () => ({ get: () => ({}), put: vi.fn() }) };
          later(() => tx.onabort());
          return tx;
        } } };
        later(() => request.onsuccess());
        return request;
      },
    }]) {
      vi.stubGlobal("indexedDB", indexedDB);
      expect(await idbGetCatalog("202730")).toBeNull();
      await idbSetCatalog("202730", dirtyCatalog());
    }
  });

  it("returns only allowed instructor addresses from a dirty cached catalog", async () => {
    const dirty = dirtyCatalog();
    installStub(new Map([["202730", dirty]]));

    const loaded = await idbGetCatalog("202730");

    expect(loaded).not.toBeNull();
    if (!loaded) return;
    expect(JSON.stringify(dirty)).toContain("other@gmail.com");
    expect(emailsOf(loaded)).toEqual([
      "person@northeastern.edu",
      "person@NEU.EDU",
      undefined,
      undefined,
      "person@neu.edu",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      null,
    ]);
    const text = JSON.stringify(loaded);
    expect(text).not.toMatch(/gmail|husky|coe\.|northea\u017ftern|neu\.edu\.|\uFE6B/);
    const kept = emailsOf(loaded).filter((email): email is string => typeof email === "string");
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.every((email) => email.split(" ").every((address) => ALLOWED.test(address)))).toBe(true);
  });

  it("stores only allowed instructor addresses", async () => {
    const records = installStub();
    await idbSetCatalog("202730", dirtyCatalog());
    const stored = records.get("202730") as TermCatalog;
    expect(emailsOf(stored)).toEqual([
      "person@northeastern.edu",
      "person@NEU.EDU",
      undefined,
      undefined,
      "person@neu.edu",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      null,
    ]);
    expect(JSON.stringify(stored)).not.toMatch(/gmail|husky/);
  });
});
