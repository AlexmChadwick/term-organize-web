/**
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyLiveCourse, catalogReducer } from "@/lib/live-catalog";
import { CatalogIndex } from "@/lib/catalog-index";
import { loadBundledCatalog } from "@/lib/catalog-store";
import { course as plannedCourse, emptyPlan, key } from "@/lib/degree/swift-fixtures";
import { prerequisiteStatus } from "@/lib/degree-logic";
import { emptyCorequisitesLabel, requisiteIsNone, type Course, type CourseSection, type TermCatalog } from "@/lib/models";
import { sectionIsCpsOnly, type SectionRestriction } from "@/lib/restrictions";

// In-memory catalog store so fillTermCourseDetails never reads or writes data/.
const store = vi.hoisted(() => ({
  catalogs: new Map<string, TermCatalog>(),
  saved: [] as TermCatalog[],
}));

vi.mock("@/lib/catalog-store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/catalog-store")>();
  return {
    ...original,
    loadBestCatalog: async (term: string) => store.catalogs.get(term) ?? null,
    saveBuiltCatalog: async (catalog: TermCatalog) => {
      store.saved.push(catalog);
      store.catalogs.set(catalog.term.code, catalog);
    },
  };
});

import { buildTermCatalog, fetchCatalogEntry, fillTermCourseDetails, refreshCourse } from "@/lib/banner-server";

const UC = "CPS - Undergraduate Semester (UC)";

function page(heading: string, values: string[]): string {
  const items = values.map((value) => `<li>${value}</li>`).join("");
  return `<h3>${heading}</h3><ul>${items}</ul>`;
}

const CPS_HTML = page("Must be enrolled in one of the following Levels:", [UC]);
const OPEN_HTML = page("Must be enrolled in one of the following Levels:", [UC, "Undergraduate", "Graduate"]);

interface Call {
  url: string;
  body: string;
}

let calls: Call[];

function fakeResponse(body: string, cookie?: string): Response {
  return {
    ok: true,
    status: 200,
    headers: { getSetCookie: () => (cookie ? [cookie] : []) },
    text: async () => body,
    json: async () => JSON.parse(body),
  } as unknown as Response;
}

function errorResponse(status: number): Response {
  return {
    ok: false,
    status,
    headers: { getSetCookie: () => [] },
    text: async () => "",
    json: async () => ({}),
  } as unknown as Response;
}

function bannerSection(crn: string, subject: string, number: string) {
  return {
    courseReferenceNumber: crn,
    subject,
    courseNumber: number,
    courseTitle: `${subject} ${number} title`,
    sequenceNumber: "001",
    partOfTerm: "1",
    maximumEnrollment: 30,
    seatsAvailable: 5,
    enrollment: 25,
    waitCapacity: 0,
    waitCount: 0,
    waitAvailable: 0,
    scheduleTypeDescription: "Lecture",
    campusDescription: "Boston",
    meetingsFaculty: [],
    sectionAttributes: [],
  };
}

/** Routes the Banner endpoints banner-server uses; records every call. */
function mockBannerFetch(
  sectionsByCourse: Record<string, ReturnType<typeof bannerSection>[]>,
  restrictionsByCrn: Record<string, string>,
  restrictionsStatus?: number,
  prerequisites?: (crn: string) => Response,
  corequisites?: (crn: string) => Response,
) {
  return vi.fn(async (input: unknown, init?: { body?: unknown }) => {
    const url = String(input);
    const rawBody = init?.body;
    const body = typeof rawBody === "string" ? rawBody : rawBody instanceof URLSearchParams ? rawBody.toString() : "";
    calls.push({ url, body });
    const parsed = new URL(url);
    const path = parsed.pathname;
    const params = new URLSearchParams(body);
    const crn = params.get("courseReferenceNumber") ?? "";
    if (path.endsWith("/term/search")) return fakeResponse("", "JSESSIONID=test-session; Path=/");
    if (path.endsWith("/searchResults/searchResults")) {
      const key = `${parsed.searchParams.get("txt_subject") ?? ""} ${parsed.searchParams.get("txt_courseNumber") ?? ""}`;
      const data = parsed.searchParams.has("txt_subject") ? sectionsByCourse[key] ?? [] : Object.values(sectionsByCourse).flat();
      return fakeResponse(JSON.stringify({ totalCount: data.length, data }));
    }
    if (path.endsWith("/searchResults/getRestrictions")) {
      if (restrictionsStatus) return errorResponse(restrictionsStatus);
      return fakeResponse(restrictionsByCrn[crn] ?? "<p>Not all restrictions are listed for this section.</p>");
    }
    if (path.endsWith("/searchResults/getSectionPrerequisites") && prerequisites) return prerequisites(crn);
    if (path.endsWith("/searchResults/getCorequisites") && corequisites) return corequisites(crn);
    if (path.endsWith("/searchResults/getFacultyMeetingTimes")) return fakeResponse("{}");
    return fakeResponse("");
  });
}

function fixtureSection(crn: string, subject: string, number: string, restrictions: CourseSection["restrictions"]): CourseSection {
  return {
    crn,
    subject,
    number,
    title: `${subject} ${number}`,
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

function fixtureCourse(subject: string, number: string, detailsLoaded: boolean): Course {
  return {
    subject,
    number,
    title: `${subject} ${number}`,
    description: detailsLoaded ? "Loaded description." : "",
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

function fixtureCatalog(term: string, courses: Course[], sections: CourseSection[]): TermCatalog {
  return {
    version: 1,
    term: { code: term, bannerDescription: term },
    generatedAt: 0,
    sectionsUpdatedAt: 0,
    courses,
    sections,
    subjects: [{ code: "ITC", name: "Information Technology" }],
    attributes: [],
    campuses: [],
  };
}

function restrictionCrns(): string[] {
  return calls
    .filter((call) => call.url.includes("getRestrictions"))
    .map((call) => new URLSearchParams(call.body).get("courseReferenceNumber") ?? "")
    .sort();
}

describe("prerequisite detail refresh", () => {
  const partialCorequisites = `<table><tbody>
    <tr><td>CS</td><td>4001</td><td>Lab</td></tr>
    <tr><td>CS</td><td></td><td>Lab</td></tr>
  </tbody></table>`;

  beforeEach(() => {
    calls = [];
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    store.catalogs.clear();
  });

  it("retains the CS 4973 section rule when only another CRN gets fresh details", async () => {
    const term = "202730";
    const topics = key("CS 4973");
    const catalog = (await loadBundledCatalog(term))!;
    const original = CatalogIndex.build({
      ...catalog,
      courses: catalog.courses.filter((course) => course.subject === "CS" && course.number === "4973"),
      sections: catalog.sections.filter((section) => ["32628", "36902"].includes(section.crn)),
    });
    const plan = emptyPlan();
    plan.completed = [plannedCourse("CS 2510")];
    const check = (index: CatalogIndex, crn?: string) => prerequisiteStatus(topics, 0, plan, index, undefined, undefined, crn);
    expect(check(original).kind).toBe("missing");
    expect(check(original, "36902").kind).toBe("met");

    const detail = "<table><tbody><tr><td></td><td></td><td></td><td></td><td>Computer Science</td><td>3100</td></tr></tbody></table>";
    vi.stubGlobal("fetch", mockBannerFetch(
      { "CS 4973": [bannerSection("32628", "CS", "4973"), bannerSection("36902", "CS", "4973")] },
      { "36902": OPEN_HTML }, undefined, () => fakeResponse(detail),
    ));
    const live = await refreshCourse(term, "CS", "4973", catalog.subjects);
    expect(live.sections[1]?.prereqs).toBeNull();
    expect(applyLiveCourse(original, "202710", topics, live, [])).toBe(original);
    const refreshed = applyLiveCourse(original, term, topics, live, []);
    expect(refreshed.sectionByCRN("32628")?.prereqs).toEqual({ s: "CS", n: "3100" });
    expect(refreshed.sectionByCRN("36902")).toMatchObject({
      seatsRemaining: 5, restrictions: live.sections[1]!.restrictions, prereqs: original.sectionByCRN("36902")!.prereqs,
    });
    expect(check(refreshed).kind).toBe("missing");
    expect(check(refreshed, "36902").kind).toBe("met");
  });

  it.each([
    { term: "202747", failure: "a rejected request", response: errorResponse(403) },
    { term: "202751", failure: "an expired session", response: fakeResponse("<p>Your session has expired.</p>") },
    { term: "202752", failure: "an incomplete table", response: fakeResponse(partialCorequisites) },
  ])("preserves known corequisites through $failure and replay until Banner confirms removal", async ({ term, response }) => {
    const target = key("CS 3000");
    const coreqs = { s: "CS", n: "3001" };
    const course = { ...fixtureCourse("CS", "3000", true), coreqs };
    const catalog = fixtureCatalog(term, [course], [fixtureSection("91003", "CS", "3000", [])]);
    const responses = [response, fakeResponse("")];
    vi.stubGlobal("fetch", mockBannerFetch(
      { "CS 3000": [bannerSection("91003", "CS", "3000")] }, {}, undefined, undefined, () => responses.shift()!,
    ));
    const snapshot = { type: "snapshot", catalog, plans: [] } as const;
    let state = catalogReducer({ index: null, liveByTerm: new Map() }, snapshot);
    const refresh = async () => {
      const live = await refreshCourse(term, "CS", "3000", []);
      state = catalogReducer(state, { type: "live", term, key: target, live, plans: [] });
      return live.coursePatch;
    };
    expect(await refresh()).not.toHaveProperty("coreqs");
    expect(state.index?.course(target)?.coreqs).toEqual(coreqs);
    state = catalogReducer(state, snapshot);
    expect(state.index?.course(target)?.coreqs).toEqual(coreqs);
    expect(await refresh()).toHaveProperty("coreqs", null);
    expect(state.index?.course(target)?.coreqs).toBeNull();
  });

  it("keeps rebuilt seats and refreshes the second rule when an older detail fill is still running", async () => {
    const term = "202750";
    const first = fixtureSection("91008", "CS", "3000", null);
    const second = { ...fixtureSection("91009", "CS", "3000", []), prereqs: { s: "CS", n: "1800" } };
    store.catalogs.set(term, fixtureCatalog(term, [fixtureCourse("CS", "3000", true)], [first, second]));
    const sections = [first, second].map(({ crn }) => ({ ...bannerSection(crn, "CS", "3000"), seatsAvailable: 0 }));
    const fetchBanner = mockBannerFetch({ "CS 3000": sections }, {}, undefined, () => fakeResponse(""));
    const started = Promise.withResolvers<void>();
    const restriction = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", fetchBanner.mockImplementationOnce(() => {
      started.resolve();
      return restriction.promise;
    }));

    const filling = fillTermCourseDetails(term);
    await started.promise;
    const rebuilding = buildTermCatalog(term, true);
    // Let the mocked section download finish before replying to the old restriction read.
    await new Promise<void>((resolve) => setImmediate(resolve));
    restriction.resolve(fakeResponse(OPEN_HTML));
    const [, rebuilt] = await Promise.all([filling, rebuilding]);
    const filled = (await fillTermCourseDetails(term))!;
    expect.soft(filled.catalog.sectionsUpdatedAt).toBe(rebuilt.sectionsUpdatedAt);
    expect.soft(filled.catalog.sections[1]?.seatsRemaining).toBe(0);
    expect(filled.catalog.sections[1]?.prereqs).toBeNull();
  });

  it("retries an unreadable corequisite after rebuild without repeating confirmed prerequisites", async () => {
    const term = "202753";
    const course = { ...fixtureCourse("CS", "3000", true), coreqs: { s: "CS", n: "3001" } };
    const section = fixtureSection("91010", "CS", "3000", []);
    store.catalogs.set(term, fixtureCatalog(term, [course], [section]));
    const readPrereqs = vi.fn(() => fakeResponse("<p>No prerequisites available.</p>"));
    const readCoreqs = vi.fn(() => fakeResponse("<p>No corequisites available.</p>"))
      .mockReturnValueOnce(errorResponse(403));
    vi.stubGlobal("fetch", mockBannerFetch(
      { "CS 3000": [bannerSection(section.crn, "CS", "3000")] }, {}, undefined, readPrereqs, readCoreqs,
    ));

    await buildTermCatalog(term, true);
    const failed = (await fillTermCourseDetails(term))!;
    expect(failed.catalog.courses[0]?.coreqs).toEqual(course.coreqs);
    expect(failed.remaining).toBe(1);
    const failedCourse = failed.catalog.courses[0]!;
    const failedIndex = CatalogIndex.build(failed.catalog);
    expect(failedCourse).toMatchObject({ prereqs: null, detailsLoaded: true, pendingRequisites: { prereqCRNs: [], coreqs: true } });
    expect(prerequisiteStatus(key("CS 3000"), 0, emptyPlan(), failedIndex)).toEqual({ kind: "met" });
    expect(requisiteIsNone(failedCourse, "prereqs")).toBe(true);
    expect(requisiteIsNone(failedCourse, "coreqs")).toBe(false);
    const retried = (await fillTermCourseDetails(term))!;
    expect(retried.remaining).toBe(0);
    expect(retried.catalog.courses[0]).toMatchObject({ coreqs: null, detailsLoaded: true });
    expect(readPrereqs).toHaveBeenCalledTimes(1);
    expect(readCoreqs).toHaveBeenCalledTimes(2);
  });

  it("rereads the default prerequisite when a kept rebuild drops the pending first CRN", async () => {
    const term = "202759";
    const course = {
      ...fixtureCourse("CS", "3000", false),
      pendingRequisites: { prereqCRNs: ["91030"], coreqs: false },
    };
    store.catalogs.set(term, fixtureCatalog(term, [course], [fixtureSection("91030", "CS", "3000", [])]));
    const read = vi.fn((crn: string) => crn === "91031"
      ? fakeResponse("<p>No prerequisite information available.</p>")
      : errorResponse(403));
    vi.stubGlobal("fetch", mockBannerFetch(
      { "CS 3000": [bannerSection("91031", "CS", "3000")] }, {}, undefined, read,
    ));
    await buildTermCatalog(term, false);
    const filled = (await fillTermCourseDetails(term))!;
    expect(read.mock.calls.flat()).toEqual(["91031"]);
    expect(filled.remaining).toBe(0);
    expect(filled.catalog.courses[0]).toMatchObject({ prereqs: null, detailsLoaded: true });
    expect(filled.catalog.courses[0]?.pendingRequisites).toBeUndefined();
  });

  it("rereads the default prerequisite when a kept rebuild adds a section ahead of the pending CRN", async () => {
    const term = "202764";
    const course = {
      ...fixtureCourse("CS", "3000", false),
      pendingRequisites: { prereqCRNs: ["91030"], coreqs: false },
    };
    store.catalogs.set(term, fixtureCatalog(term, [course], [fixtureSection("91030", "CS", "3000", [])]));
    const rule = fakeResponse("<table><tbody><tr><td></td><td></td><td></td><td></td><td>CS</td><td>1800</td></tr></tbody></table>");
    const read = vi.fn((crn: string) => (crn === "91029" ? rule : errorResponse(403)));
    vi.stubGlobal("fetch", mockBannerFetch(
      { "CS 3000": [bannerSection("91029", "CS", "3000"), bannerSection("91030", "CS", "3000")] }, {}, undefined, read,
    ));
    await buildTermCatalog(term, false);
    const filled = (await fillTermCourseDetails(term))!;
    // The pending CRN 91030 still exists, but the new first section 91029 supplies the default.
    expect(read.mock.calls.flat()).toEqual(["91029"]);
    expect(filled.remaining).toBe(0);
    expect(filled.catalog.courses[0]).toMatchObject({ prereqs: { s: "CS", n: "1800" }, detailsLoaded: true });
    expect(filled.catalog.courses[0]?.pendingRequisites).toBeUndefined();
  });

  it.each([
    { outcome: "changes", number: "2100" },
    { outcome: "removes", number: null },
    { outcome: "cannot read", number: "1800" },
  ])("checks the pinned second section when Banner $outcome its rule on rebuild", async ({ outcome, number }) => {
    const term = "202748";
    const target = key("CS 3000");
    const stored = { s: "CS", n: "1800" };
    const course = fixtureCourse("CS", "3000", true);
    const sections = ["91004", "91005", "91006"].map((crn) => fixtureSection(crn, "CS", "3000", []));
    sections[1]!.prereqs = stored;
    store.catalogs.set(term, fixtureCatalog(term, [course], sections));
    const rule = (n: string) => fakeResponse(
      `<table><tbody><tr><td></td><td></td><td></td><td></td><td>CS</td><td>${n}</td></tr></tbody></table>`,
    );
    const read = vi.fn((crn: string) => {
      if (crn === "91004") return rule("1000");
      if (outcome === "cannot read") return errorResponse(403);
      return number ? rule(number) : fakeResponse("<p>No prerequisite information available.</p>");
    });
    vi.stubGlobal("fetch", mockBannerFetch(
      { "CS 3000": sections.map(({ crn }) => bannerSection(crn, "CS", "3000")) }, {}, undefined, read,
    ));
    const rebuilt = await buildTermCatalog(term, true);
    expect(rebuilt.sections[1]?.prereqs).toEqual(stored);
    const filled = (await fillTermCourseDetails(term))!;
    const index = CatalogIndex.build(filled.catalog);
    expect(index.course(target)?.prereqs).toEqual({ s: "CS", n: "1000" });
    expect.soft(read.mock.calls.flat()).toEqual(["91004", "91005"]);
    expect(index.sectionByCRN("91005")?.prereqs).toEqual(number ? { s: "CS", n: number } : null);
    expect(prerequisiteStatus(target, 0, emptyPlan(), index, undefined, undefined, "91005")).toEqual(
      number ? { kind: "missing", text: `CS ${number}` } : { kind: "met" },
    );
    expect(filled.remaining).toBe(outcome === "cannot read" ? 1 : 0);
    if (outcome === "cannot read") {
      read.mockReturnValueOnce(rule("2100"));
      const retried = (await fillTermCourseDetails(term))!;
      expect(retried.remaining).toBe(0);
      expect(read.mock.calls.flat()).toEqual(["91004", "91005", "91005"]);
      const updated = CatalogIndex.build(retried.catalog);
      expect(updated.sectionByCRN("91005")?.prereqs).toEqual({ s: "CS", n: "2100" });
      expect(prerequisiteStatus(target, 0, emptyPlan(), updated, undefined, undefined, "91005"))
        .toEqual({ kind: "missing", text: "CS 2100" });
    }
  });

  it("retries the first section without rereading a confirmed removal on another section", async () => {
    const term = "202754";
    const first = fixtureSection("91011", "CS", "3000", []);
    const second = { ...fixtureSection("91012", "CS", "3000", []), prereqsLoaded: true, prereqs: null };
    store.catalogs.set(term, fixtureCatalog(term, [fixtureCourse("CS", "3000", true)], [first, second]));
    const read = vi.fn<(crn: string) => Response>(() => fakeResponse("")).mockReturnValueOnce(errorResponse(403));
    const coreqs = vi.fn(() => fakeResponse(""));
    vi.stubGlobal("fetch", mockBannerFetch(
      { "CS 3000": [first, second].map(({ crn }) => bannerSection(crn, "CS", "3000")) }, {}, undefined, read, coreqs,
    ));
    await buildTermCatalog(term, true);
    expect((await fillTermCourseDetails(term))?.remaining).toBe(1);
    expect((await fillTermCourseDetails(term))?.remaining).toBe(0);
    expect(read.mock.calls.flat()).toEqual(["91011", "91012", "91011"]);
    expect(coreqs).toHaveBeenCalledTimes(1);
  });

  it("rotates past a course with persistently unreadable corequisites", async () => {
    const term = "202757";
    const courses = ["3000", "4000"].map((number) => fixtureCourse("CS", number, false));
    const sections = courses.map(({ number }, i) => fixtureSection(`9102${i}`, "CS", number, []));
    store.catalogs.set(term, fixtureCatalog(term, courses, sections));
    vi.stubGlobal("fetch", mockBannerFetch({}, {}, undefined, undefined, () => errorResponse(403)));
    for (let pass = 0; pass < 2; pass++) {
      expect((await fillTermCourseDetails(term, 1))?.remaining).toBe(2);
    }
    const attempts = calls.filter(({ url }) => url.endsWith("/getCorequisites"));
    expect(attempts.map(({ body }) => new URLSearchParams(body).get("courseReferenceNumber"))).toEqual(["91020", "91021"]);
  });

  it("keeps a known rule and its reverse link until a successful empty response", async () => {
    const term = "202743";
    const later = key("CS 3000");
    const earlier = key("CS 1800");
    const course = { ...fixtureCourse("CS", "3000", true), prereqs: { s: "CS", n: "1800" } };
    const section = { ...fixtureSection("91000", "CS", "3000", []), prereqs: course.prereqs };
    const original = CatalogIndex.build(fixtureCatalog(term, [course], [section]));
    const responses = [errorResponse(403), fakeResponse("<p>Your session has expired.</p>"), fakeResponse("")];
    vi.stubGlobal("fetch", mockBannerFetch(
      { "CS 3000": [bannerSection("91000", "CS", "3000")] }, {}, undefined, () => responses.shift()!,
    ));
    let current = original;
    for (let i = 0; i < 2; i++) {
      const live = await refreshCourse(term, "CS", "3000", []);
      expect(live.coursePatch).not.toHaveProperty("prereqs");
      expect(live.coursePatch).not.toHaveProperty("detailsLoaded");
      current = applyLiveCourse(current, term, later, live, []);
      expect(current.sectionByCRN("91000")?.prereqs).toEqual(section.prereqs);
      expect(current.dependentsOf(earlier)).toEqual([later]);
      expect(prerequisiteStatus(later, 0, emptyPlan(), current)).toEqual({ kind: "missing", text: "CS 1800" });
    }
    const live = await refreshCourse(term, "CS", "3000", []);
    expect(live.coursePatch).toMatchObject({ prereqs: null, detailsLoaded: true });
    current = applyLiveCourse(current, term, later, live, []);
    expect(current.sectionByCRN("91000")?.prereqs).toBeNull();
    expect(current.dependentsOf(earlier)).toEqual([]);
    expect(prerequisiteStatus(later, 0, emptyPlan(), current)).toEqual({ kind: "met" });
    expect(original.dependentsOf(earlier)).toEqual([later]);
  });

  it("keeps both prerequisites through a partial table and accepts the next complete refresh", async () => {
    const term = "202745";
    const later = key("CS 3000");
    const first = key("CS 1800");
    const second = key("CS 2100");
    const rule = { and: [{ s: "CS", n: "1800" }, { s: "CS", n: "2100" }] };
    const course = { ...fixtureCourse("CS", "3000", true), prereqs: rule };
    const section = { ...fixtureSection("91002", "CS", "3000", []), prereqs: rule, prereqsLoaded: true };
    const original = CatalogIndex.build(fixtureCatalog(term, [course], [section]));
    const plan = emptyPlan();
    plan.completed = [plannedCourse("CS 1800")];
    const row = (op: string, number: string) =>
      `<tr><td>${op}</td><td></td><td></td><td></td><td>CS</td><td>${number}</td><td>Undergraduate</td><td>D-</td><td></td></tr>`;
    const responses = [
      `<table class="basePreqTable"><tbody>${row("", "1800")}${row("And", "")}</tbody></table>`,
      `<table class="basePreqTable"><tbody>${row("", "1800")}</tbody></table>`,
    ];
    vi.stubGlobal("fetch", mockBannerFetch(
      { "CS 3000": [bannerSection(section.crn, "CS", "3000")] }, {}, undefined, () => fakeResponse(responses.shift()!),
    ));

    const partial = await refreshCourse(term, "CS", "3000", []);
    expect(partial.coursePatch).not.toHaveProperty("prereqs");
    expect(partial.coursePatch).not.toHaveProperty("detailsLoaded");
    expect(partial.sections[0]?.prereqsLoaded).toBeUndefined();
    const retained = applyLiveCourse(original, term, later, partial, []);
    expect(retained.course(later)).toMatchObject({ prereqs: rule, detailsLoaded: true });
    expect(retained.sectionByCRN(section.crn)).toMatchObject({ prereqs: rule, prereqsLoaded: true });
    expect(retained.dependentsOf(first)).toEqual([later]);
    expect(retained.dependentsOf(second)).toEqual([later]);
    const complete = await refreshCourse(term, "CS", "3000", []);
    const updated = applyLiveCourse(retained, term, later, complete, []);
    expect(updated.course(later)?.prereqs).toEqual(rule.and[0]);
    expect(updated.sectionByCRN(section.crn)?.prereqs).toEqual(rule.and[0]);
    expect(updated.dependentsOf(first)).toEqual([later]);
    expect(updated.dependentsOf(second)).toEqual([]);
    for (const crn of [undefined, section.crn]) {
      expect(prerequisiteStatus(later, 0, plan, retained, undefined, undefined, crn)).toEqual({ kind: "missing", text: "CS 2100" });
      expect(prerequisiteStatus(later, 0, plan, updated, undefined, undefined, crn)).toEqual({ kind: "met" });
    }
  });

  it.each([
    {
      field: "prerequisites", endpoint: "getPrerequisites",
      html: `<table><tbody>
        <tr><td></td><td></td><td></td><td></td><td>CS</td><td>1800</td></tr>
        <tr><td>And</td><td></td><td></td><td></td><td>CS</td><td></td></tr>
      </tbody></table>`,
    },
    { field: "corequisites", endpoint: "getCorequisites", html: partialCorequisites },
  ])("does not return partial $field as a catalog entry for an absent course", async ({ field, endpoint, html }) => {
    vi.stubGlobal("fetch", async (input: string) => {
      const path = new URL(input).pathname;
      if (path.endsWith("/get_subjectcoursecombo")) return fakeResponse('[{"code":"CS3000"}]');
      if (path.endsWith("/get_subject")) return fakeResponse("[]");
      if (path.endsWith(`/${endpoint}`)) return fakeResponse(html);
      return fakeResponse("");
    });
    await expect(fetchCatalogEntry(key("CS 3000"), "202746")).rejects.toThrow(field);
  });

  it("keeps an unloaded course unknown and retries it in the next detail pass", async () => {
    const term = "202744";
    store.catalogs.set(term, fixtureCatalog(term, [fixtureCourse("CS", "3000", false)], [fixtureSection("91001", "CS", "3000", [])]));
    const responses = [errorResponse(403), fakeResponse("<p>No prerequisite information available.</p>")];
    vi.stubGlobal("fetch", mockBannerFetch({}, {}, undefined, () => responses.shift()!));
    const failed = (await fillTermCourseDetails(term))!;
    expect(failed.remaining).toBe(1);
    const index = CatalogIndex.build(failed.catalog);
    expect(prerequisiteStatus(key("CS 3000"), 0, emptyPlan(), index)).toEqual({ kind: "unknown" });
    const retried = (await fillTermCourseDetails(term))!;
    expect(retried.remaining).toBe(0);
    expect(retried.catalog.courses[0]).toMatchObject({ prereqs: null, detailsLoaded: true });
  });
});

describe("live corequisite state", () => {
  const term = "202763";
  const target = key("CS 3000");
  const liveSection = fixtureSection("91042", "CS", "3000", []);
  // The API route serializes the live result, so every patch crosses a JSON round trip.
  const roundTrip = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

  function indexWith(course: Course) {
    return CatalogIndex.build(fixtureCatalog(term, [course], [liveSection]));
  }

  function snapshotWith(course: Course) {
    return { type: "snapshot", catalog: fixtureCatalog(term, [course], [liveSection]), plans: [] } as const;
  }

  beforeEach(() => {
    calls = [];
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    store.catalogs.clear();
  });

  it("sends a null pendingRequisites clear when a live refresh confirms every read", async () => {
    vi.stubGlobal("fetch", mockBannerFetch(
      { "CS 3000": [bannerSection("91041", "CS", "3000")] }, {},
      undefined,
      () => fakeResponse("<p>No prerequisite information available.</p>"),
      () => fakeResponse("<p>No corequisites available.</p>"),
    ));
    const live = await refreshCourse("202762", "CS", "3000", []);
    expect(live.coursePatch).toHaveProperty("pendingRequisites", null);
    const body = roundTrip(live);
    expect(body.coursePatch).toHaveProperty("pendingRequisites", null);
  });

  it("clears a saved pending corequisite read when a live refresh confirms none", async () => {
    const saved = { ...fixtureCourse("CS", "3000", true), pendingRequisites: { prereqCRNs: [], coreqs: true } };
    vi.stubGlobal("fetch", mockBannerFetch(
      { "CS 3000": [bannerSection("91042", "CS", "3000")] }, {},
      undefined,
      () => fakeResponse("<p>No prerequisite information available.</p>"),
      () => fakeResponse("<p>No corequisites available.</p>"),
    ));
    // The patch crosses the same JSON round trip the API route performs.
    const live = roundTrip(await refreshCourse(term, "CS", "3000", []));
    const course = applyLiveCourse(indexWith(saved), term, target, live, []).course(target)!;
    expect(emptyCorequisitesLabel(course)).toBe("None listed.");
    expect(requisiteIsNone(course, "coreqs")).toBe(true);
  });

  it("keeps a confirmed empty corequisite when a live read fails", () => {
    const saved = fixtureCourse("CS", "3000", true);
    const live = roundTrip({
      fetchedAt: 2,
      coursePatch: { detailsLoaded: true, pendingRequisites: { prereqCRNs: [], coreqs: true } },
      sections: [liveSection],
    });
    const course = applyLiveCourse(indexWith(saved), term, target, live, []).course(target)!;
    expect(emptyCorequisitesLabel(course)).toBe("None listed.");
    expect(requisiteIsNone(course, "coreqs")).toBe(true);
  });

  it("keeps a failed live corequisite read pending when the course was never loaded", () => {
    const saved = fixtureCourse("CS", "3000", false);
    const live = roundTrip({
      fetchedAt: 2,
      coursePatch: { detailsLoaded: true, pendingRequisites: { prereqCRNs: [], coreqs: true } },
      sections: [liveSection],
    });
    const course = applyLiveCourse(indexWith(saved), term, target, live, []).course(target)!;
    expect(emptyCorequisitesLabel(course)).toBe("Corequisites unavailable.");
    expect(requisiteIsNone(course, "coreqs")).toBe(false);
  });

  it("clears the label when a successful refresh follows a failed one, including over later snapshots", () => {
    const saved = fixtureCourse("CS", "3000", true);
    const failed = roundTrip({
      fetchedAt: 2,
      coursePatch: { detailsLoaded: true, pendingRequisites: { prereqCRNs: [], coreqs: true } },
      sections: [liveSection],
    });
    const confirmed = roundTrip({
      fetchedAt: 3,
      coursePatch: { coreqs: null, detailsLoaded: true, pendingRequisites: null },
      sections: [liveSection],
    });
    let state = catalogReducer({ index: null, liveByTerm: new Map() }, snapshotWith(saved));
    state = catalogReducer(state, { type: "live", term, key: target, live: failed, plans: [] });
    expect(emptyCorequisitesLabel(state.index!.course(target)!)).toBe("None listed.");
    state = catalogReducer(state, { type: "live", term, key: target, live: confirmed, plans: [] });
    expect(emptyCorequisitesLabel(state.index!.course(target)!)).toBe("None listed.");
    // Detail fills keep the section timestamp, so the live updates are reapplied over them.
    state = catalogReducer(state, snapshotWith(saved));
    const course = state.index!.course(target)!;
    expect(emptyCorequisitesLabel(course)).toBe("None listed.");
    expect(requisiteIsNone(course, "coreqs")).toBe(true);
  });

  it("keeps a corequisite confirmed while the prerequisite was still unread", () => {
    const saved = { ...fixtureCourse("CS", "3000", false), pendingRequisites: { prereqCRNs: ["91042"], coreqs: false } };
    const live = roundTrip({
      fetchedAt: 2,
      coursePatch: { prereqs: null, detailsLoaded: true, pendingRequisites: { prereqCRNs: [], coreqs: true } },
      sections: [liveSection],
    });
    const course = applyLiveCourse(indexWith(saved), term, target, live, []).course(target)!;
    expect(course.pendingRequisites).toBeNull();
    expect(emptyCorequisitesLabel(course)).toBe("None listed.");
  });

  it("reads a confirmed empty corequisite as none while only the prerequisite failed", () => {
    const course = { ...fixtureCourse("CS", "3000", false), pendingRequisites: { prereqCRNs: ["91042"], coreqs: false } };
    expect(emptyCorequisitesLabel(course)).toBe("None listed.");
    expect(requisiteIsNone(course, "coreqs")).toBe(true);
    expect(requisiteIsNone(course, "prereqs")).toBe(false);
  });

  it("keeps a corequisite unknown while its own read is pending", () => {
    const pending = { ...fixtureCourse("CS", "3000", false), pendingRequisites: { prereqCRNs: ["91042"], coreqs: true } };
    expect(emptyCorequisitesLabel(pending)).toBe("Corequisites unavailable.");
    expect(requisiteIsNone(pending, "coreqs")).toBe(false);
    const unread = fixtureCourse("CS", "3000", false);
    expect(emptyCorequisitesLabel(unread)).toBe("Corequisites unavailable.");
    expect(requisiteIsNone(unread, "coreqs")).toBe(false);
  });

  it("does not let a later failed read overwrite an earlier confirmed live result", () => {
    // The saved course is still pending, so only the live results can confirm the corequisites.
    const saved = { ...fixtureCourse("CS", "3000", true), pendingRequisites: { prereqCRNs: [], coreqs: true } };
    const confirmed = roundTrip({
      fetchedAt: 2,
      coursePatch: { coreqs: null, detailsLoaded: true, pendingRequisites: null },
      sections: [liveSection],
    });
    const failed = roundTrip({
      fetchedAt: 3,
      coursePatch: { detailsLoaded: true, pendingRequisites: { prereqCRNs: [], coreqs: true } },
      sections: [liveSection],
    });
    let state = catalogReducer({ index: null, liveByTerm: new Map() }, snapshotWith(saved));
    state = catalogReducer(state, { type: "live", term, key: target, live: confirmed, plans: [] });
    state = catalogReducer(state, { type: "live", term, key: target, live: failed, plans: [] });
    state = catalogReducer(state, snapshotWith(saved));
    const course = state.index!.course(target)!;
    expect(emptyCorequisitesLabel(course)).toBe("None listed.");
    expect(requisiteIsNone(course, "coreqs")).toBe(true);
  });
});

describe("refreshCourse restrictions", () => {
  beforeEach(() => {
    calls = [];
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fetches getRestrictions for every live section", async () => {
    vi.stubGlobal(
      "fetch",
      mockBannerFetch(
        { "ITC 1000": [bannerSection("90001", "ITC", "1000"), bannerSection("90002", "ITC", "1000")] },
        { "90001": CPS_HTML, "90002": OPEN_HTML },
      ),
    );
    const live = await refreshCourse("202730", "ITC", "1000", [{ code: "ITC", name: "Information Technology" }]);
    expect(live.sections).toHaveLength(2);
    const byCrn = new Map(live.sections.map((section) => [section.crn, section]));
    expect(sectionIsCpsOnly(byCrn.get("90001")?.restrictions)).toBe(true);
    expect(sectionIsCpsOnly(byCrn.get("90002")?.restrictions)).toBe(false);
    expect(restrictionCrns()).toEqual(["90001", "90002"]);
    for (const call of calls.filter((c) => c.url.includes("getRestrictions"))) {
      expect(new URLSearchParams(call.body).get("term")).toBe("202730");
    }
  });

  it("makes a single attempt and stops after the first 429, leaving the rest unknown", async () => {
    vi.stubGlobal(
      "fetch",
      mockBannerFetch(
        {
          "ITC 1100": [bannerSection("90101", "ITC", "1100"), bannerSection("90102", "ITC", "1100"), bannerSection("90103", "ITC", "1100")],
        },
        {},
        429,
      ),
    );
    const start = Date.now();
    const live = await refreshCourse("202734", "ITC", "1100", [{ code: "ITC", name: "Information Technology" }]);
    const elapsed = Date.now() - start;
    expect(live.sections).toHaveLength(3);
    // One attempt for the first section, then the pass stops: no 4x retry, no later sections.
    expect(restrictionCrns()).toEqual(["90101"]);
    expect(live.sections.every((section) => section.restrictions == null)).toBe(true);
    // bannerFetch would sleep 400 ms per retry; a single attempt finishes fast.
    expect(elapsed).toBeLessThan(400);
  });

  it("caps the number of restriction reads per refresh", async () => {
    const sections = Array.from({ length: 15 }, (_, i) => bannerSection(`902${String(i).padStart(2, "0")}`, "ITC", "1200"));
    vi.stubGlobal("fetch", mockBannerFetch({ "ITC 1200": sections }, {}));
    const live = await refreshCourse("202735", "ITC", "1200", [{ code: "ITC", name: "Information Technology" }]);
    expect(live.sections).toHaveLength(15);
    expect(restrictionCrns()).toHaveLength(12);
    const capped = live.sections.slice(12);
    expect(capped.every((section) => section.restrictions == null)).toBe(true);
    expect(live.sections.slice(0, 12).every((section) => section.restrictions != null)).toBe(true);
  });

  it("continues past the cap on the next refresh using earlier reads", async () => {
    const sections = Array.from({ length: 20 }, (_, i) => bannerSection(`903${String(i).padStart(2, "0")}`, "ITC", "1250"));
    vi.stubGlobal("fetch", mockBannerFetch({ "ITC 1250": sections }, {}));
    const subjects = [{ code: "ITC", name: "Information Technology" }];
    const realNow = Date.now();
    const now = vi.spyOn(Date, "now").mockReturnValue(realNow);
    const first = await refreshCourse("202738", "ITC", "1250", subjects);
    expect(first.sections.filter((section) => section.restrictions == null)).toHaveLength(8);
    now.mockReturnValue(realNow + 120_000);
    const second = await refreshCourse("202738", "ITC", "1250", subjects);
    now.mockRestore();
    expect(second.sections.every((section) => section.restrictions != null)).toBe(true);
    // 12 then the remaining 8: no section is requested twice.
    expect(restrictionCrns()).toHaveLength(20);
    expect(new Set(restrictionCrns()).size).toBe(20);
  });

  it("seeds live sections from the stored catalog and does not request them", async () => {
    const stored: SectionRestriction[] = [{ kind: "must", category: "Levels", values: [UC] }];
    const crns = Array.from({ length: 14 }, (_, i) => `904${String(i).padStart(2, "0")}`);
    store.catalogs.set(
      "202739",
      fixtureCatalog("202739", [fixtureCourse("ITC", "1260", true)], crns.slice(0, 13).map((crn) => fixtureSection(crn, "ITC", "1260", stored))),
    );
    vi.stubGlobal("fetch", mockBannerFetch({ "ITC 1260": crns.map((crn) => bannerSection(crn, "ITC", "1260")) }, {}));
    const live = await refreshCourse("202739", "ITC", "1260", [{ code: "ITC", name: "Information Technology" }]);
    expect(live.sections.every((section) => section.restrictions != null)).toBe(true);
    expect(restrictionCrns()).toEqual([crns[13]]);
    store.catalogs.clear();
  });

  it("compares the server start times of a rebuild and a cached live refresh in seconds", async () => {
    const term = "202749";
    vi.stubGlobal("fetch", mockBannerFetch({ "CS 3000": [bannerSection("91007", "CS", "3000")] }, {}));
    const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
    try {
      const building = buildTermCatalog(term, true);
      now.mockReturnValue(11_000);
      const refreshing = refreshCourse(term, "CS", "3000", []);
      now.mockReturnValue(12_000);
      const [catalog, live] = await Promise.all([building, refreshing]);
      expect.soft(catalog.sectionsUpdatedAt).toBe(10);
      expect.soft(live.fetchedAt).toBe(11);
      now.mockReturnValue(13_000);
      const cached = await refreshCourse(term, "CS", "3000", []);
      expect(cached.fetchedAt).toBe(11);
    } finally {
      now.mockRestore();
    }
  });

  it("evicts only older live results for the rebuilt term before the minute expires", async () => {
    const term = "202755";
    const other = "202756";
    const section = bannerSection("91013", "CS", "3000");
    vi.stubGlobal("fetch", mockBannerFetch({ "CS 3000": [section] }, {}));
    const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
    try {
      const initial = await refreshCourse(term, "CS", "3000", []);
      const unaffected = await refreshCourse(other, "CS", "3000", []);
      expect(initial.sections[0]?.seatsRemaining).toBe(5);
      now.mockReturnValue(11_000);
      section.seatsAvailable = 0;
      await buildTermCatalog(term, true);
      now.mockReturnValue(12_000);
      expect(await refreshCourse(other, "CS", "3000", [])).toBe(unaffected);
      const refreshed = await refreshCourse(term, "CS", "3000", []);
      expect(refreshed.fetchedAt).toBe(12);
      expect(refreshed.sections[0]?.seatsRemaining).toBe(0);
    } finally {
      now.mockRestore();
    }
  });

  it("does not reuse a slow refresh that started before the rebuild", async () => {
    const term = "202758";
    const section = bannerSection("91014", "CS", "3000");
    const delayed = Promise.withResolvers<Response>();
    const fetchBanner = mockBannerFetch({ "CS 3000": [section] }, {});
    vi.stubGlobal("fetch", fetchBanner.mockImplementationOnce(() => delayed.promise));
    const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
    try {
      const old = refreshCourse(term, "CS", "3000", []);
      now.mockReturnValue(11_000);
      await buildTermCatalog(term, true);
      now.mockReturnValue(12_000);
      const fresh = refreshCourse(term, "CS", "3000", []);
      delayed.resolve(fakeResponse("", "JSESSIONID=test-session; Path=/"));
      await old;
      expect((await fresh).fetchedAt).toBe(12);
      expect((await refreshCourse(term, "CS", "3000", [])).fetchedAt).toBe(12);
    } finally {
      now.mockRestore();
    }
  });

  it("dedupes concurrent refreshes of the same course", async () => {
    vi.stubGlobal(
      "fetch",
      mockBannerFetch({ "ITC 1300": [bannerSection("90301", "ITC", "1300"), bannerSection("90302", "ITC", "1300")] }, { "90301": CPS_HTML, "90302": OPEN_HTML }),
    );
    const subjects = [{ code: "ITC", name: "Information Technology" }];
    const [first, second] = await Promise.all([refreshCourse("202736", "ITC", "1300", subjects), refreshCourse("202736", "ITC", "1300", subjects)]);
    expect(first).toBe(second);
    expect(restrictionCrns()).toEqual(["90301", "90302"]);
  });
});

describe("fillTermCourseDetails restrictions", () => {
  beforeEach(() => {
    calls = [];
    store.catalogs.clear();
    store.saved.length = 0;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fetches restrictions for bundled courses that already have detailsLoaded", async () => {
    store.catalogs.set(
      "202731",
      fixtureCatalog(
        "202731",
        [fixtureCourse("ITC", "1000", true)],
        [fixtureSection("90011", "ITC", "1000", null), fixtureSection("90012", "ITC", "1000", null)],
      ),
    );
    vi.stubGlobal("fetch", mockBannerFetch({}, { "90011": CPS_HTML, "90012": OPEN_HTML }));
    const result = await fillTermCourseDetails("202731", 10);
    expect(result).not.toBeNull();
    expect(result!.filled).toBe(1);
    expect(result!.remaining).toBe(0);
    expect(restrictionCrns()).toEqual(["90011", "90012"]);
    // Details were already loaded, so the course detail endpoints must not be re-fetched.
    expect(calls.some((call) => call.url.includes("getCourseDescription"))).toBe(false);
    expect(calls.some((call) => call.url.includes("getSectionPrerequisites"))).toBe(false);
    expect(calls.some((call) => call.url.includes("getSectionCatalogDetails"))).toBe(false);
    const saved = store.saved.at(-1)!;
    const byCrn = new Map(saved.sections.map((section) => [section.crn, section]));
    expect(sectionIsCpsOnly(byCrn.get("90011")?.restrictions)).toBe(true);
    expect(sectionIsCpsOnly(byCrn.get("90012")?.restrictions)).toBe(false);
  });

  it("skips courses whose restrictions are already loaded", async () => {
    const loaded: SectionRestriction[] = [{ kind: "must", category: "Levels", values: [UC] }];
    store.catalogs.set(
      "202732",
      fixtureCatalog("202732", [fixtureCourse("ITC", "2000", true)], [fixtureSection("90021", "ITC", "2000", loaded)]),
    );
    vi.stubGlobal("fetch", mockBannerFetch({}, {}));
    const result = await fillTermCourseDetails("202732", 10);
    expect(result).not.toBeNull();
    expect(result!.filled).toBe(0);
    expect(result!.remaining).toBe(0);
    expect(calls.some((call) => call.url.includes("getRestrictions"))).toBe(false);
  });

  it("leaves restrictions unknown and keeps the course remaining when Banner returns 429", async () => {
    store.catalogs.set(
      "202737",
      fixtureCatalog(
        "202737",
        [fixtureCourse("ITC", "3500", true)],
        [fixtureSection("90311", "ITC", "3500", null), fixtureSection("90312", "ITC", "3500", null)],
      ),
    );
    vi.stubGlobal("fetch", mockBannerFetch({}, {}, 429));
    const result = await fillTermCourseDetails("202737", 10);
    expect(result).not.toBeNull();
    expect(result!.remaining).toBe(1);
    expect(restrictionCrns()).toEqual(["90311"]);
    const saved = store.saved.at(-1)!;
    expect(saved.sections.every((section) => section.restrictions == null)).toBe(true);
  });

  it("still loads details and restrictions for courses without detailsLoaded", async () => {
    store.catalogs.set(
      "202733",
      fixtureCatalog("202733", [fixtureCourse("ITC", "3000", false)], [fixtureSection("90031", "ITC", "3000", null)]),
    );
    vi.stubGlobal("fetch", mockBannerFetch({}, { "90031": CPS_HTML }));
    const result = await fillTermCourseDetails("202733", 10);
    expect(result).not.toBeNull();
    expect(result!.filled).toBe(1);
    expect(result!.remaining).toBe(0);
    expect(calls.some((call) => call.url.includes("getCourseDescription"))).toBe(true);
    expect(restrictionCrns()).toEqual(["90031"]);
    const saved = store.saved.at(-1)!;
    expect(saved.courses[0]!.detailsLoaded).toBe(true);
    expect(sectionIsCpsOnly(saved.sections[0]!.restrictions)).toBe(true);
  });

  it("completes on a no-restriction page", async () => {
    store.catalogs.set(
      "202740",
      fixtureCatalog("202740", [fixtureCourse("ITC", "4000", true)], [fixtureSection("90401", "ITC", "4000", null)]),
    );
    vi.stubGlobal("fetch", mockBannerFetch({}, { "90401": "<div>No restriction information available.</div>" }));
    const first = await fillTermCourseDetails("202740", 10);
    expect(first!.remaining).toBe(0);
    expect(store.saved.at(-1)!.sections[0]!.restrictions).toEqual([]);
    const second = await fillTermCourseDetails("202740", 10);
    expect(second!.filled).toBe(0);
    expect(restrictionCrns()).toEqual(["90401"]);
  });

  it("rotates past courses that made no progress", async () => {
    const courses = Array.from({ length: 30 }, (_, i) => fixtureCourse("ITC", String(5000 + i), true));
    const sections = courses.map((course, i) => fixtureSection(`906${String(i).padStart(2, "0")}`, "ITC", course.number, null));
    store.catalogs.set("202741", fixtureCatalog("202741", courses, sections));
    const unreadable = Object.fromEntries(sections.slice(0, 24).map((section) => [section.crn, "<html><body>Your session has expired</body></html>"]));
    vi.stubGlobal("fetch", mockBannerFetch({}, unreadable));
    const remaining: number[] = [];
    for (let i = 0; i < 3; i++) remaining.push((await fillTermCourseDetails("202741", 24))!.remaining);
    expect(remaining).toEqual([30, 24, 24]);
    const saved = store.saved.at(-1)!;
    expect(saved.sections.slice(24).every((section) => section.restrictions != null)).toBe(true);
    expect(saved.sections.slice(0, 24).every((section) => section.restrictions == null)).toBe(true);
  });

  it("stops requesting restrictions once the per-term budget is spent", async () => {
    const courses = Array.from({ length: 6 }, (_, i) => fixtureCourse("ITC", String(7000 + i), true));
    const sections = courses.map((course, i) => fixtureSection(`907${String(i).padStart(2, "0")}`, "ITC", course.number, null));
    store.catalogs.set("202742", fixtureCatalog("202742", courses, sections));
    vi.stubGlobal("fetch", mockBannerFetch({}, {}));
    const first = await fillTermCourseDetails("202742", 24, 4);
    expect(restrictionCrns()).toHaveLength(4);
    expect(first!.remaining).toBe(0);
    const second = await fillTermCourseDetails("202742", 24, 4);
    expect(second!.filled).toBe(0);
    expect(restrictionCrns()).toHaveLength(4);
    expect(store.saved.at(-1)!.sections.filter((section) => section.restrictions == null)).toHaveLength(2);
  });

  it("counts a course whose prerequisite reads while its corequisite fails", async () => {
    const term = "202766";
    const course = fixtureCourse("CS", "3000", false);
    store.catalogs.set(term, fixtureCatalog(term, [course], [fixtureSection("91060", "CS", "3000", [])]));
    vi.stubGlobal("fetch", mockBannerFetch(
      { "CS 3000": [bannerSection("91060", "CS", "3000")] }, {}, undefined,
      () => fakeResponse("<p>No prerequisite information available.</p>"),
      () => errorResponse(403),
    ));
    const first = (await fillTermCourseDetails(term))!;
    expect(first).toMatchObject({ progressed: 1, remaining: 1, untried: 0 });
    // The retry reads only the corequisite, so it gains nothing.
    const second = (await fillTermCourseDetails(term))!;
    expect(second).toMatchObject({ progressed: 0, remaining: 1, untried: 0 });
  });

  it("counts the courses in the batch that gained a successful read", async () => {
    const term = "202765";
    const courses = ["3000", "4000", "5000"].map((number) => fixtureCourse("CS", number, false));
    const sections = courses.map((course, i) => fixtureSection(`9105${i}`, "CS", course.number, null));
    store.catalogs.set(term, fixtureCatalog(term, courses, sections));
    const expiring = "<html><body>Your session has expired</body></html>";
    const read = vi.fn((crn: string) => (crn === "91052"
      ? errorResponse(403)
      : fakeResponse("<p>No prerequisite information available.</p>")));
    vi.stubGlobal("fetch", mockBannerFetch(
      {
        "CS 3000": [bannerSection("91050", "CS", "3000")],
        "CS 4000": [bannerSection("91051", "CS", "4000")],
        "CS 5000": [bannerSection("91052", "CS", "5000")],
      },
      { "91052": expiring },
      undefined,
      read,
      (crn) => (crn === "91052" ? errorResponse(403) : fakeResponse("<p>No corequisites available.</p>")),
    ));
    const first = (await fillTermCourseDetails(term, 24))!;
    // Two courses load their details; every requisite and restriction read fails for the third.
    expect(first.progressed).toBe(2);
    expect(first.remaining).toBe(1);
    // A batch where every read fails reports no progress, so the client can stop.
    const second = (await fillTermCourseDetails(term, 24))!;
    expect(second.progressed).toBe(0);
    expect(second.remaining).toBe(1);
  });
});
