/**
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFileSync } from "node:fs";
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

import { buildTermCatalog, fillTermCourseDetails, refreshCourse } from "@/lib/banner-server";
import { missingDetails } from "@/lib/catalog-load";
import { catalogIsNewer } from "@/lib/models";

const UC = "CPS - Undergraduate Semester (UC)";

function page(heading: string, values: string[]): string {
  const items = values.map((value) => `<li>${value}</li>`).join("");
  return `<h3>${heading}</h3><ul>${items}</ul>`;
}

// Public searchResults/getCorequisites for CS 3200, term 202730, CRN 31060.
// Captured 2026-12-30, with line endings and trailing whitespace normalized.
const EMPTY_COREQS_HTML = readFileSync(new URL("./fixtures/banner-empty-corequisites.html", import.meta.url), "utf8");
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
function mockBannerFetch(sectionsByCourse: Record<string, ReturnType<typeof bannerSection>[]>, restrictionsByCrn: Record<string, string>, restrictionsStatus?: number) {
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
    if (path.endsWith("/searchResults/getRestrictions")) {
      if (restrictionsStatus) return errorResponse(restrictionsStatus);
      return fakeResponse(restrictionsByCrn[crn] ?? "<p>Not all restrictions are listed for this section.</p>");
    }
    if (path.endsWith("/searchResults/getFacultyMeetingTimes")) return fakeResponse("{}");
    return fakeResponse("<section>No information available.</section>");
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

  it("reuses completed reads for pending lists through CRN 13 only within the same scrape", async () => {
    const term = "209851";
    const crns = Array.from({ length: 13 }, (_, i) => String(63001 + i));
    const stored = crns.map((crn) => ({ ...fixtureSection(crn, "ITC", "6300", []), restrictionsPending: true }));
    const catalog = fixtureCatalog(term, [fixtureCourse("ITC", "6300", true)], stored);
    store.catalogs.set(term, catalog);
    const rows = crns.map((crn) => bannerSection(crn, "ITC", "6300"));
    vi.stubGlobal("fetch", mockBannerFetch({ "ITC 6300": rows }, Object.fromEntries(crns.map((crn) => [crn, CPS_HTML]))));
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      const first = await refreshCourse(term, "ITC", "6300");
      expect(restrictionCrns()).toEqual(crns.slice(0, 12));
      expect(first.sections[12]).toMatchObject({ restrictions: [], restrictionsPending: true });
      now.mockReturnValue(61_001);
      const second = await refreshCourse(term, "ITC", "6300");
      expect(restrictionCrns()).toEqual(crns);
      expect(second.sections.every((s) => !s.restrictionsPending && sectionIsCpsOnly(s.restrictions))).toBe(true);
      expect(stored.every((s) => s.restrictionsPending)).toBe(true);

      catalog.sectionsUpdatedAt += 1;
      now.mockReturnValue(121_002);
      calls = [];
      vi.stubGlobal("fetch", mockBannerFetch({ "ITC 6300": rows }, {}));
      const rebuilt = await refreshCourse(term, "ITC", "6300");
      expect(restrictionCrns()).toEqual(crns.slice(0, 12));
      expect(rebuilt.sections[0]?.restrictions).toEqual([]);
    } finally {
      now.mockRestore();
      store.catalogs.delete(term);
    }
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
});

describe("Banner detail failures and live refreshes", () => {
  beforeEach(() => {
    calls = [];
    store.catalogs.clear();
    store.saved.length = 0;
  });

  afterEach(() => vi.unstubAllGlobals());

  const course = { subject: "ITC", number: "6000" };

  function seed(term: string) {
    const catalog = fixtureCatalog(
      term,
      [{ ...fixtureCourse("ITC", "6000", false), description: "Saved", prereqs: { s: "ITC", n: "5000" }, minCredits: 0, maxCredits: 6 }],
      [fixtureSection("60001", "ITC", "6000", [])],
    );
    store.catalogs.set(term, catalog);
    return catalog;
  }

  it("retains section details through a rebuild and retries only the fields that failed", async () => {
    const term = "209855";
    const original = seed(term);
    Object.assign(original.courses[0]!, { specialTopics: true, detailsLoaded: true });
    const known = {
      description: "Saved topic", prereqs: { s: "ITC", n: "5000" }, coreqs: { s: "ITC", n: "6001" },
      restrictions: [{ kind: "must" as const, category: "Levels", values: [UC] }],
    };
    original.sections.push({ ...fixtureSection("60002", "ITC", "6000", []), ...known });
    const rows = original.sections.map((s) => bannerSection(s.crn, s.subject, s.number));
    const fallback = mockBannerFetch({}, {});
    const requests: string[] = [];
    let failed = true;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith("/searchResults/searchResults")) {
        return Response.json({ totalCount: rows.length, data: rows.slice(0, Number(searchParams.get("pageMaxSize"))) });
      }
      if (init.body instanceof URLSearchParams && init.body.get("courseReferenceNumber") === "60002") {
        const endpoint = pathname.split("/").at(-1)!;
        requests.push(endpoint);
        if (endpoint === "getRestrictions") return failed ? errorResponse(429) : fakeResponse(OPEN_HTML);
        if (endpoint === "getCourseDescription") return failed ? errorResponse(404) : fakeResponse("<section>New topic</section>");
        if (endpoint === "getSectionPrerequisites" && failed) return fakeResponse("<div>Session expired</div>");
      }
      return fallback(url, init);
    });
    const rebuilt = await buildTermCatalog(term, true);
    expect(rebuilt.sections[1]).toMatchObject(known);
    expect(rebuilt.courses[0]).toMatchObject({ description: "Saved", detailsLoaded: true });
    expect(missingDetails(rebuilt)).toBe(true);
    expect(original.sections[1]).not.toHaveProperty("pendingDetails");
    // Simulate a process restart between the rebuild and the background request.
    store.catalogs.set(term, JSON.parse(JSON.stringify(rebuilt)));
    const partial = await fillTermCourseDetails(term);
    expect(partial).toMatchObject({ remaining: 1, filled: 1 });
    expect(partial!.catalog.sections[1]).toMatchObject({ ...known, coreqs: null, pendingDetails: ["description", "prereqs"] });
    expect(missingDetails(partial!.catalog)).toBe(true);
    expect(catalogIsNewer(partial!.catalog, rebuilt)).toBe(true);
    requests.length = 0;
    failed = false;
    const complete = await fillTermCourseDetails(term);
    expect(complete).toMatchObject({ remaining: 0, filled: 1 });
    expect(requests).toEqual(["getCourseDescription", "getSectionPrerequisites", "getRestrictions"]);
    expect(complete!.catalog.sections[1]).toMatchObject({ description: "New topic", prereqs: null, coreqs: null });
    expect(sectionIsCpsOnly(complete!.catalog.sections[1]?.restrictions)).toBe(false);
    expect(missingDetails(complete!.catalog)).toBe(false);
    expect(catalogIsNewer(complete!.catalog, partial!.catalog)).toBe(true);
    expect(original.sections[1]).toMatchObject(known);
  });

  it.each([403, " ", "<html><body>Session expired</body></html>", "<div>Session expired</div>",
    "<section>No corequisite information available.</section>", EMPTY_COREQS_HTML, "<table><tbody></tbody></table>",
    "<table><tbody><tr><td>And</td></tr></tbody></table>",
    "<table><tbody><tr><td></td><td></td><td></td><td></td><td>ITC</td><td>5000</td></tr></tbody></table>",
  ])(
    "keeps a failed fragment pending and retries without changing course credits (%s)", async (failure) => {
      const term = "209935";
      const original = seed(term);
      const fallback = mockBannerFetch({}, {});
      let failed = true;
      vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
        if (url.endsWith("getSectionPrerequisites") && failed) {
          return typeof failure === "number" ? errorResponse(failure) : fakeResponse(failure);
        }
        if (url.endsWith("getCourseDescription")) return fakeResponse("<section>Refreshed &amp; verified</section>");
        if (url.endsWith("getSectionCatalogDetails")) return fakeResponse("Title: New<br>Credit Hours: 4");
        return fallback(url, init);
      });
      const first = await fillTermCourseDetails(term);
      expect(first).toMatchObject({ filled: 0, remaining: 1 });
      expect(first?.catalog.courses[0]).toEqual(original.courses[0]);
      failed = false;
      const retry = await fillTermCourseDetails(term);
      expect(retry).toMatchObject({ filled: 1, remaining: 0 });
      expect(retry?.catalog.courses[0]).toMatchObject({
        title: "New", description: "Refreshed & verified", detailsLoaded: true, prereqs: null, minCredits: 0, maxCredits: 6,
      });
      expect(original.courses[0]?.description).toBe("Saved");
    },
  );

  it.each([
    ["getSectionPrerequisites", "209810"], ["getCorequisites", "209830"],
    ["getCourseDescription", "209835"], ["getSectionCatalogDetails", "209850"],
  ])(
    "rejects a 200 error fragment from %s in both stored and live reads", async (endpoint, term) => {
      const original = seed(term);
      const fallback = mockBannerFetch({ "ITC 6000": [bannerSection("60001", "ITC", "6000")] }, {});
      let failed = true;
      vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
        if (url.endsWith(endpoint) && failed) return fakeResponse("<div>Session expired</div>");
        if (url.endsWith("getSectionPrerequisites")) return fakeResponse("<section>No prerequisite information available.</section>");
        if (url.endsWith("getCorequisites")) return fakeResponse(EMPTY_COREQS_HTML);
        return fallback(url, init);
      });
      const pending = await fillTermCourseDetails(term);
      expect(pending).toMatchObject({ filled: 0, remaining: 1 });
      expect(pending?.catalog.courses).toEqual(original.courses);
      const live = await refreshCourse(term, course.subject, course.number);
      expect(live.coursePatch).toEqual({});
      expect(live.sections[0]?.seatsRemaining).toBe(5);
      failed = false;
      expect((await refreshCourse(term, course.subject, course.number)).coursePatch)
        .toMatchObject({ detailsLoaded: true, prereqs: null, coreqs: null });
      expect(await fillTermCourseDetails(term)).toMatchObject({ filled: 1, remaining: 0 });
    },
  );

  it("retries a failed topic description while keeping successful sections and the generic title", async () => {
    const term = "209934";
    const catalog = seed(term);
    Object.assign(catalog.courses[0]!, { specialTopics: true, title: "Special Topics" });
    catalog.sections.push(fixtureSection("60002", "ITC", "6000", []));
    const fallback = mockBannerFetch({}, {});
    let failed = true;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      if (url.endsWith("getSectionCatalogDetails")) return fakeResponse("Title: Only one topic");
      if (url.endsWith("getCourseDescription")) {
        const crn = (init.body as URLSearchParams).get("courseReferenceNumber");
        return crn === "60002" && failed ? errorResponse(404) : fakeResponse("Topic " + crn);
      }
      return fallback(url, init);
    });
    expect(await fillTermCourseDetails(term)).toMatchObject({ remaining: 1 });
    expect(store.saved[0]?.sections.map((s) => s.description)).toEqual(["Topic 60001", undefined]);
    failed = false;
    const retry = await fillTermCourseDetails(term);
    expect(retry?.catalog.sections.map((s) => s.description)).toEqual(["Topic 60001", "Topic 60002"]);
    expect(retry?.catalog.courses[0]).toMatchObject({ title: "Special Topics", detailsLoaded: true });
  });

  it("returns fresh seats with no destructive detail patch, then retries the missing fragment", async () => {
    const term = "209930";
    seed(term);
    const fallback = mockBannerFetch({ "ITC 6000": [bannerSection("60001", "ITC", "6000")] }, {});
    let failed = true;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      if (url.endsWith("getCorequisites") && failed) return errorResponse(404);
      if (url.endsWith("getCourseDescription")) return fakeResponse("Complete description");
      return fallback(url, init);
    });
    const first = await refreshCourse(term, course.subject, course.number);
    expect(first.sections[0]?.seatsRemaining).toBe(5);
    expect(first.coursePatch).toEqual({});
    failed = false;
    const second = await refreshCourse(term, course.subject, course.number);
    expect(second.coursePatch).toMatchObject({ description: "Complete description", detailsLoaded: true });
    expect(second.coursePatch).not.toHaveProperty("minCredits");
  });

  it("keeps faculty and restrictions scoped to a CRN and aggregates live section credits", async () => {
    const term = "209925";
    const catalog = seed(term);
    catalog.sections[0]!.instructors = [{ name: "Stored", primary: true }];
    const rows = [
      { ...bannerSection("60001", "ITC", "6000"), creditHourLow: 0, creditHours: 0 },
      { ...bannerSection("60002", "ITC", "6000"), creditHourLow: 1, creditHourHigh: 6, creditHours: 4 },
      bannerSection("60003", "ITC", "6000"),
    ];
    const fallback = mockBannerFetch({ "ITC 6000": rows }, { "60002": CPS_HTML, "60003": OPEN_HTML });
    const requested: string[] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      if (url.endsWith("getSectionCatalogDetails")) return fakeResponse("Credit Hours: 4");
      if (url.includes("getFacultyMeetingTimes")) {
        const crn = new URL(url).searchParams.get("courseReferenceNumber")!;
        requested.push(crn);
        if (crn === "60003") return errorResponse(500);
        return Response.json({ fmt: [{ faculty: [
          { displayName: " A &amp;amp; B " }, { displayName: "A & B" }, { displayName: "Lead", primaryIndicator: true },
        ] }] });
      }
      return fallback(url, init);
    });
    const live = await refreshCourse(term, course.subject, course.number);
    expect(requested).toEqual(["60002", "60003"]);
    expect(live.sections.map((s) => s.instructors?.map((i) => i.name))).toEqual([["Stored"], ["Lead", "A & B"], undefined]);
    expect(live.sections.map((s) => sectionIsCpsOnly(s.restrictions))).toEqual([false, true, false]);
    expect(live.coursePatch).toMatchObject({ minCredits: 0, maxCredits: 6, defaultCredits: 0 });
  });

  it("reaches the thirteenth missing faculty record after cache expiry and keeps earlier results", async () => {
    const term = "209850";
    const rows = Array.from({ length: 13 }, (_, i) => bannerSection(String(62001 + i), "ITC", "6200"));
    const stored = rows.map((row) => fixtureSection(row.courseReferenceNumber, "ITC", "6200", []));
    store.catalogs.set(term, fixtureCatalog(term, [fixtureCourse("ITC", "6200", true)], stored));
    const fallback = mockBannerFetch({ "ITC 6200": rows }, {});
    const requested: string[] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      if (!url.includes("getFacultyMeetingTimes")) return fallback(url, init);
      const crn = new URL(url).searchParams.get("courseReferenceNumber")!;
      requested.push(crn);
      if (crn === "62002") return errorResponse(429);
      return Response.json({ fmt: [{ faculty: [{ displayName: "Instructor " + crn }] }] });
    });
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      const first = await refreshCourse(term, "ITC", "6200");
      expect(requested).toHaveLength(12);
      expect(first.sections[12]?.instructors).toBeNull();
      expect(await refreshCourse(term, "ITC", "6200")).toBe(first);
      now.mockReturnValue(61_001);
      const second = await refreshCourse(term, "ITC", "6200");
      expect(requested).toEqual(rows.map((row) => row.courseReferenceNumber));
      expect(second.sections[0]?.instructors?.[0]?.name).toBe("Instructor 62001");
      expect(second.sections[1]?.instructors).toBeNull();
      expect(second.sections[12]?.instructors?.[0]?.name).toBe("Instructor 62013");
    } finally {
      now.mockRestore();
    }
  });

  it("rejects a transient empty search for a known course without caching the result", async () => {
    const term = "209924";
    seed(term);
    vi.stubGlobal("fetch", mockBannerFetch({}, {}));
    await expect(refreshCourse(term, "ITC", "6000")).rejects.toThrow(/no sections/);
    vi.stubGlobal("fetch", mockBannerFetch({ "ITC 6000": [bannerSection("60001", "ITC", "6000")] }, {}));
    expect((await refreshCourse(term, "ITC", "6000")).sections).toHaveLength(1);
  });

  it("retries an empty search immediately when there is no stored catalog", async () => {
    const term = "209923";
    const rows: ReturnType<typeof bannerSection>[] = [];
    vi.stubGlobal("fetch", mockBannerFetch({ "ITC 6000": rows }, {}));
    expect((await refreshCourse(term, "ITC", "6000")).sections).toEqual([]);
    rows.push(bannerSection("60001", "ITC", "6000"));
    expect((await refreshCourse(term, "ITC", "6000")).sections).toMatchObject([{ crn: "60001" }]);
    expect(calls.filter(({ url }) => url.includes("searchResults/searchResults"))).toHaveLength(2);
  });
});
