/**
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, it } from "vitest";
import { makePlan, missingDetails } from "./app-state";
import { emptyPlan, key } from "./degree/swift-fixtures";
import { prerequisiteStatus } from "./degree-logic";
import { catalogReducer, type CatalogState } from "./live-catalog";
import { catalogIsNewer, type Course, type CourseSection, type TermCatalog } from "./models";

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

  it("is true when a confirmed prerequisite still has a pending corequisite read", () => {
    expect(missingDetails(catalog([{ ...course(true), pendingRequisites: { prereqCRNs: [], coreqs: true } }], [section([])]))).toBe(true);
  });
});

describe("catalogIsNewer", () => {
  it("prefers the catalog with fewer pending reads when timestamps tie", () => {
    const pending = { ...course(true), pendingRequisites: { prereqCRNs: [], coreqs: true } };
    const baseline = catalog([pending], [section([])]);
    const candidate = catalog([course(true)], [section([])]);
    expect(candidate.sectionsUpdatedAt).toBe(baseline.sectionsUpdatedAt);
    expect(catalogIsNewer(candidate, baseline)).toBe(true);
    expect(catalogIsNewer(baseline, candidate)).toBe(false);
  });
});

describe("live course updates", () => {
  const term = "202730";
  const target = key("ITC 1000");
  const prior = { s: "ITC", n: "0900" };
  const snapshot = catalog([{ ...course(true), prereqs: prior }], [{ ...section([]), prereqs: prior }]);
  const clear = {
    fetchedAt: 10,
    coursePatch: { prereqs: null, detailsLoaded: true },
    sections: [{ ...section(null), prereqs: null, prereqsLoaded: true }],
  };

  it.each(["before", "after"])("retains confirmed removals %s the initial snapshot and through a later seat-only update", (order) => {
    let state: CatalogState = { index: null, liveByTerm: new Map() };
    const install = () => {
      state = catalogReducer(state, { type: "snapshot", catalog: snapshot, plans: [] });
    };
    if (order === "after") install();
    state = catalogReducer(state, { type: "live", term, key: target, live: clear, plans: [] });
    if (order === "before") install();
    const seats = { fetchedAt: 11, coursePatch: {}, sections: [{ ...section(null), seatsRemaining: 2 }] };
    state = catalogReducer(state, { type: "live", term, key: target, live: seats, plans: [] });
    install();
    const index = state.index!;
    expect(index.course(target)?.prereqs).toBeNull();
    expect(index.sectionByCRN("90001")).toMatchObject({ prereqs: null, prereqsLoaded: true, seatsRemaining: 2, restrictions: [] });
    expect(index.dependentsOf(key("ITC 0900"))).toEqual([]);
    for (const crn of [undefined, "90001"]) {
      expect(prerequisiteStatus(target, 0, emptyPlan(), index, undefined, undefined, crn)).toEqual({ kind: "met" });
    }
    expect(snapshot.courses[0]?.prereqs).toEqual(prior);
    expect(snapshot.sections[0]?.prereqs).toEqual(prior);
  });

  it("keeps pending updates separate by term and course, preserving pins when installing the matching term", () => {
    const other = key("ITC 2000");
    const fall = { ...snapshot, term: { code: "202710", bannerDescription: "Fall 2026 Semester" } };
    let state = catalogReducer({ index: null, liveByTerm: new Map() }, { type: "snapshot", catalog: fall, plans: [] });
    const fallIndex = state.index;
    state = catalogReducer(state, { type: "live", term, key: target, live: clear, plans: [] });
    const rule = { s: "Information Technology", n: "1000" };
    const live = { fetchedAt: 11, coursePatch: { prereqs: rule, detailsLoaded: true }, sections: [] };
    state = catalogReducer(state, { type: "live", term, key: other, live, plans: [] });
    expect(state.index).toBe(fallIndex);
    expect(state.index?.dependentsOf(key("ITC 0900"))).toEqual([target]);

    const spring = catalog([...snapshot.courses, { ...course(false), ...other }], [...snapshot.sections, { ...section([]), ...other, crn: "90002" }]);
    spring.subjects = [{ code: "ITC", name: "Information Technology" }];
    const plan = makePlan(term);
    plan.courses = [{ key: other, pinnedCRN: "90002", isRequired: true, excludedCRNs: [], colorIndex: 0 }];
    state = catalogReducer(state, { type: "loading" });
    state = catalogReducer(state, { type: "snapshot", catalog: spring, plans: [plan] });
    expect(state.index?.course(target)?.prereqs).toBeNull();
    expect(state.index?.course(other)?.prereqs).toEqual({ s: "ITC", n: "1000" });
    expect(state.index?.dependentsOf(target)).toEqual([other]);
    expect(state.index?.sectionByCRN("90002")).toMatchObject(other);
    expect(prerequisiteStatus(other, 0, emptyPlan(), state.index)).toEqual({ kind: "missing", text: "ITC 1000" });
  });

  it.each(["before", "after"])("ignores stale seats and rules arriving %s a newer term snapshot", (order) => {
    const live = { type: "live", term, key: target, live: clear, plans: [] } as const;
    const newer = { ...snapshot, sectionsUpdatedAt: 11, sections: [{ ...snapshot.sections[0]!, seatsRemaining: 0 }] };
    const install = { type: "snapshot", catalog: newer, plans: [] } as const;
    let state: CatalogState = { index: null, liveByTerm: new Map() };
    if (order === "before") {
      state = catalogReducer(state, live);
      state = catalogReducer(state, { type: "loading" });
      state = catalogReducer(state, install);
    } else {
      state = catalogReducer(state, install);
      state = catalogReducer(state, live);
    }
    expect(state.index?.sectionByCRN("90001")?.seatsRemaining).toBe(0);
    expect(state.index?.dependentsOf(key("ITC 0900"))).toEqual([target]);
    expect(state.liveByTerm.get(term)?.has("ITC 1000")).toBeFalsy();
  });

  it("retains only the newer refresh when a cached response arrives out of order", () => {
    const old = { type: "live", term, key: target, live: clear, plans: [] } as const;
    const seats = { fetchedAt: 12, coursePatch: {}, sections: [{ ...section(null), seatsRemaining: 2 }] };
    let state = catalogReducer({ index: null, liveByTerm: new Map() }, { ...old, live: seats });
    state = catalogReducer(state, old);
    state = catalogReducer(state, { type: "snapshot", catalog: { ...snapshot, sectionsUpdatedAt: 11 }, plans: [] });
    expect(state.index?.sectionByCRN("90001")?.seatsRemaining).toBe(2);
    expect(state.index?.course(target)?.prereqs).toEqual(prior);
  });

  it("keeps new seats without renewing an older rule when a refresh omits details", () => {
    const old = { type: "live", term, key: target, live: clear, plans: [] } as const;
    const seats = { fetchedAt: 12, coursePatch: {}, sections: [{ ...section(null), seatsRemaining: 2 }] };
    let state = catalogReducer({ index: null, liveByTerm: new Map() }, old);
    state = catalogReducer(state, { ...old, live: seats });
    const install = (sectionsUpdatedAt: number) => {
      state = catalogReducer(state, { type: "snapshot", catalog: { ...snapshot, sectionsUpdatedAt }, plans: [] });
      expect(state.index?.sectionByCRN("90001")?.seatsRemaining).toBe(2);
    };
    install(9);
    expect(state.index?.course(target)?.prereqs).toBeNull();
    install(11);
    expect(state.index?.course(target)?.prereqs).toEqual(prior);
    expect(state.index?.sectionByCRN("90001")?.prereqs).toEqual(prior);
    expect(state.index?.dependentsOf(key("ITC 0900"))).toEqual([target]);
  });

  it("lets an explicit rebuild replace earlier results while retaining a refresh that arrived during the rebuild", () => {
    const first = catalogReducer({ index: null, liveByTerm: new Map() }, { type: "live", term, key: target, live: clear, plans: [] });
    const beforeRebuild = first.liveByTerm.get(term);
    const result = { type: "snapshot", catalog: snapshot, plans: [], beforeRebuild } as const;
    expect(catalogReducer(first, result).index?.course(target)?.prereqs).toEqual(prior);

    const replacement = { s: "ITC", n: "0800" };
    const live = { fetchedAt: 11, coursePatch: { prereqs: replacement }, sections: [{ ...section([]), prereqs: replacement }] };
    const refreshed = catalogReducer(first, { type: "live", term, key: target, live, plans: [] });
    const rebuilt = catalogReducer(refreshed, result);
    expect(rebuilt.index?.course(target)?.prereqs).toEqual(replacement);
    expect(rebuilt.index?.dependentsOf(key("ITC 0800"))).toEqual([target]);
    expect(rebuilt.index?.dependentsOf(key("ITC 0900"))).toEqual([]);
  });
});
