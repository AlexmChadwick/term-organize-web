/**
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, it } from "vitest";
import { missingDetails } from "./app-state";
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
