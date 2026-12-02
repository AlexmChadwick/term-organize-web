/**
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Course, CourseSection, TermCatalog } from "@/lib/models";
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

import { fillTermCourseDetails, refreshCourse } from "@/lib/banner-server";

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
function mockBannerFetch(sectionsByCourse: Record<string, ReturnType<typeof bannerSection>[]>, restrictionsByCrn: Record<string, string>) {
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
      const data = sectionsByCourse[key] ?? [];
      return fakeResponse(JSON.stringify({ totalCount: data.length, data }));
    }
    if (path.endsWith("/searchResults/getRestrictions")) return fakeResponse(restrictionsByCrn[crn] ?? "<p>None</p>");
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
});
