/**
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, it } from "vitest";
import { missingDetails } from "./app-state";
import { CatalogIndex } from "./catalog-index";
import type { Course, CourseSection, TermCatalog } from "./models";

function course(detailsLoaded: boolean): Course {
  return {
    subject: "ITC",
    number: "1000",
    title: "ITC 1000",
    description: detailsLoaded ? "Loaded." : "",
    minCredits: 4,
    maxCredits: 4,
    attributes: [],
    prereqs: null,
    coreqs: null,
    postreqs: [],
    specialTopics: false,
    college: null,
    department: null,
    detailsLoaded,
  };
}

function section(restrictions: CourseSection["restrictions"]): CourseSection {
  return {
    crn: "90001",
    subject: "ITC",
    number: "1000",
    title: "ITC 1000",
    sectionNumber: "001",
    partOfTerm: "1",
    seatCapacity: 30,
    seatsRemaining: 5,
    enrollment: 25,
    waitlistCapacity: 0,
    waitlistCount: 0,
    waitlistRemaining: 0,
    classType: "Lecture",
    honors: false,
    campus: "Boston",
    meetings: [],
    crossListCRNs: [],
    attributes: [],
    restrictions,
  };
}

function catalog(courses: Course[], sections: CourseSection[]): TermCatalog {
  return {
    version: 1,
    term: { code: "202730", bannerDescription: "Spring 2027 Semester" },
    generatedAt: 0,
    sectionsUpdatedAt: 0,
    courses,
    sections,
    subjects: [],
    attributes: [],
    campuses: [],
  };
}

describe("missingDetails", () => {
  it("is false when details and restrictions are all loaded", () => {
    expect(missingDetails(catalog([course(true)], [section([])]))).toBe(false);
  });

  it("is true when a course has no details loaded", () => {
    expect(missingDetails(catalog([course(false)], [section([])]))).toBe(true);
  });

  it("is true for bundled catalogs whose sections still have unknown restrictions", () => {
    expect(missingDetails(catalog([course(true)], [section(null)]))).toBe(true);
  });
});

describe("detail snapshots after a live refresh", () => {
  it("keeps completed live restrictions until the snapshot has refreshed its saved list", () => {
    const saved = section([{ kind: "must", category: "Levels", values: ["CPS - Undergraduate Semester (UC)"] }]);
    const pending = catalog([course(true)], [{ ...saved, restrictionsPending: true }]);
    const refreshed = section([{ kind: "must", category: "Levels", values: ["Undergraduate"] }]);

    for (const current of [refreshed, section([])]) {
      const live = CatalogIndex.build(pending).withLiveCourse(current, {}, [current]);
      const merged = live.withSnapshot(pending);
      expect(merged.sectionByCRN(saved.crn)?.restrictions).toEqual(current.restrictions);
      expect(merged.sectionByCRN(saved.crn)?.restrictionsPending).toBeUndefined();
      expect(missingDetails(merged.catalog)).toBe(false);

      const completed = merged.withSnapshot(catalog([course(true)], [saved]));
      expect(completed.sectionByCRN(saved.crn)?.restrictions).toEqual(saved.restrictions);
    }
    expect(missingDetails(pending)).toBe(true);
  });

  it("keeps refreshed rows, stats and credits across stalled passes and updates to another course", () => {
    const other = { ...course(false), number: "2000" };
    const first = { ...section(null), seatsRemaining: 0 };
    const second = { ...section([]), number: "2000", crn: "90002" };
    const snapshot = catalog([course(true), other], [first, second]);
    const live = CatalogIndex.build(snapshot).withLiveCourse(first, { minCredits: 2 }, [
      { ...first, seatsRemaining: 3 }, { ...first, crn: "90003", seatsRemaining: 5 },
    ]);
    const completed = structuredClone(snapshot);
    Object.assign(completed.courses[1]!, { description: "Fresh", detailsLoaded: true });
    completed.sections[0]!.restrictions = [];
    const stalled = live.withSnapshot(snapshot);
    const next = stalled.withSnapshot(completed);
    for (const index of [stalled, next]) {
      expect(index.sectionByCRN(first.crn)?.seatsRemaining).toBe(3);
      expect(index.stats(first)).toMatchObject({ seatsRemaining: 8, openSectionCount: 2 });
      expect(index.course(first)?.minCredits).toBe(2);
    }
    expect(next.sectionByCRN(first.crn)?.restrictions).toEqual([]);
    expect(next.course(other)?.description).toBe("Fresh");
    expect(snapshot.sections[0]?.seatsRemaining).toBe(0);
    expect(next.withSnapshot({ ...snapshot, sectionsUpdatedAt: 1 }).stats(first).seatsRemaining).toBe(0);
    expect(next.withSnapshot({ ...snapshot, term: { code: "202735", bannerDescription: "Spring" } }).stats(first).seatsRemaining).toBe(0);
  });
});
