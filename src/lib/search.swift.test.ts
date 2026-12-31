import { beforeAll, describe, expect, it } from "vitest";
import { CatalogIndex } from "./catalog-index";
import { decodeEntities } from "./html";
import { suggestedPrograms } from "./degree/catalog-parser";
import { uniqueName } from "./degree/plan-edit";
import { normalizePreferences, emptyPreferences } from "./preferences";
import { sectionScore } from "./schedule/preference-rules";
import { graphemePrefix } from "./unicode";
import { loadBundledCatalog } from "./catalog-store";
import {
  Day,
  compareCourseKeys,
  instructorDisplayName,
  courseMatchesFilters,
  emptySearchFilters,
  keyId,
  reqCourse,
  requisiteIsNone,
  searchFilterCount,
  sectionKey,
  sectionMatchesFilters,
  type Course,
  type CourseSection,
  type SearchFilters,
  type TermCatalog,
} from "./models";
import { editDistance, normalizeSearch, searchCatalog } from "./search";
import { availabilityOf, filterBuildings, roomMoment } from "./rooms";

let index: CatalogIndex;

beforeAll(async () => {
  const catalog = await loadBundledCatalog("202710");
  if (!catalog) throw new Error("Bundled catalog missing");
  index = CatalogIndex.build(catalog);
}, 60_000);

function courseCode(subject: string, number: string): string {
  return keyId({ subject, number });
}

function top(text: string, filters: SearchFilters = emptySearchFilters()): string[] {
  return searchCatalog(index, text, filters, "relevance").results.slice(0, 5).map((result) => courseCode(result.course.subject, result.course.number));
}

describe("SearchEngineTests", () => {
  it("bundledCatalogIsComplete", () => {
    expect.soft(index.courses.length > 2_500).toBe(true);
    expect.soft(index.catalog.sections.length > 7_000).toBe(true);
    expect.soft(index.courses.every((course) => course.detailsLoaded)).toBe(true);
    expect.soft(index.instructors.length > 0).toBe(true);
    expect.soft(index.buildings.length > 0).toBe(true);
  });

  it("exactCourseCodes", () => {
    expect.soft(top("CS 3000")[0]).toBe("CS 3000");
    expect.soft(top("cs3000")[0]).toBe("CS 3000");
    expect.soft(top("cs 30")[0]).toBe("CS 3000");
  });

  it("titlesAndShorthand", () => {
    expect.soft(top("algorithms and data")[0]).toBe("CS 3000");
    expect.soft(top("linear algebra")[0]).toBe("MATH 2331");
    expect.soft(top("orgo").every((code) => code.startsWith("CHM") || code.startsWith("CHEM"))).toBe(true);
    expect.soft(top("linalg")[0]).toBe("MATH 2331");
    expect.soft(top("algoritms").includes("CS 3000")).toBe(true);
  });

  it("crnLookup", () => {
    const section = index.catalog.sections[0];
    expect.soft(section).toBeTruthy();
    const response = searchCatalog(index, section?.crn ?? "", emptySearchFilters(), "relevance");
    expect.soft(response.crnMatch?.crn).toBe(section?.crn);
  });

  it("subjectAndProfessorMatches", () => {
    expect.soft(searchCatalog(index, "cs", emptySearchFilters(), "relevance").subjects.map((subject) => subject.code)).toEqual(["CS"]);
    const instructor = index.instructors.find((person) => person.displayName.split(" ").length === 2);
    expect.soft(instructor).toBeTruthy();
    if (!instructor) return;
    const response = searchCatalog(index, instructor.displayName, emptySearchFilters(), "relevance");
    expect.soft(response.instructors.some((hit) => hit.name === instructor.name)).toBe(true);
  });

  it("filtersRequireAMatchingSection", () => {
    const filters: SearchFilters = {
      ...emptySearchFilters(),
      subjects: ["CS"],
      openSeatsOnly: true,
      allowedDays: Day.monday | Day.wednesday | Day.thursday,
    };
    const results = searchCatalog(index, "", filters, "relevance").results;
    expect.soft(results.length > 0).toBe(true);
    for (const result of results) {
      expect.soft(result.course.subject).toBe("CS");
      expect.soft(index.sectionsOf(sectionKey(result.course)).some((section) => sectionMatchesFilters(section, filters))).toBe(true);
    }
  });

  it("noRequisiteFiltersKeepLoadedEmptyCoursesOnly", () => {
    const filters = { ...emptySearchFilters(), noPrerequisites: true, noCorequisites: true };
    expect(searchFilterCount(filters)).toBe(2);
    expect(searchFilterCount(emptySearchFilters())).toBe(0);
    const results = searchCatalog(index, "", filters, "courseNumber").results;
    expect(results.length).toBeGreaterThan(0);
    for (const result of results) {
      expect(requisiteIsNone(result.course, "prereqs")).toBe(true);
      expect(requisiteIsNone(result.course, "coreqs")).toBe(true);
    }
    const algorithms = index.course({ subject: "CS", number: "3000" });
    expect(algorithms?.detailsLoaded).toBe(true);
    expect(algorithms?.prereqs).toBeTruthy();
    expect(results.some((result) => result.course.subject === "CS" && result.course.number === "3000")).toBe(false);

    const none = listed({ subject: "CS", number: "1101", title: "None" });
    const hasPrereq = listed({ subject: "CS", number: "3000", title: "Needs one", prereqs: reqCourse({ subject: "CS", number: "2500" }) });
    const hasCoreq = listed({ subject: "CS", number: "3001", title: "Needs a lab", coreqs: reqCourse({ subject: "CS", number: "3000" }) });
    const unknown = listed({ subject: "CS", number: "1990", title: "Not loaded", detailsLoaded: false });
    const unknownNull = listed({ subject: "CS", number: "1991", title: "Null before load", detailsLoaded: false, prereqs: null, coreqs: null });
    expect(requisiteIsNone(none, "prereqs") && requisiteIsNone(none, "coreqs")).toBe(true);
    expect(requisiteIsNone(unknown, "prereqs")).toBe(false);
    expect(requisiteIsNone(unknownNull, "prereqs")).toBe(false);
    const noPrereq = { ...emptySearchFilters(), noPrerequisites: true };
    const noCoreq = { ...emptySearchFilters(), noCorequisites: true };
    expect(courseMatchesFilters(none, filters)).toBe(true);
    expect(courseMatchesFilters(hasPrereq, noPrereq)).toBe(false);
    expect(courseMatchesFilters(hasPrereq, noCoreq)).toBe(true);
    expect(courseMatchesFilters(hasCoreq, noCoreq)).toBe(false);
    expect(courseMatchesFilters(unknown, filters)).toBe(false);
    expect(courseMatchesFilters(unknownNull, filters)).toBe(false);

    const tiny = CatalogIndex.build(tinyCatalog([none, hasPrereq, hasCoreq, unknown, unknownNull]));
    const found = searchCatalog(tiny, "", filters, "courseNumber").results.map((result) => result.course.number);
    expect(found).toEqual(["1101"]);
  });

  it("levelBandSplitsAt5000AndCombinesWithRequisiteFilters", () => {
    const under = listed({ subject: "CS", number: "4999", title: "Undergrad edge" });
    const grad = listed({ subject: "CS", number: "5000", title: "Grad edge" });
    const underNeeds = listed({ subject: "CS", number: "2500", title: "Fundies", prereqs: reqCourse({ subject: "CS", number: "1800" }) });
    const gradOpen = listed({ subject: "CS", number: "5100", title: "Open grad" });
    expect(courseMatchesFilters(under, { ...emptySearchFilters(), levelBand: "undergrad" })).toBe(true);
    expect(courseMatchesFilters(under, { ...emptySearchFilters(), levelBand: "grad" })).toBe(false);
    expect(courseMatchesFilters(grad, { ...emptySearchFilters(), levelBand: "grad" })).toBe(true);
    expect(courseMatchesFilters(grad, { ...emptySearchFilters(), levelBand: "undergrad" })).toBe(false);
    expect(courseMatchesFilters(grad, emptySearchFilters())).toBe(true);
    expect(searchFilterCount({ ...emptySearchFilters(), levelBand: "grad" })).toBe(1);
    expect(searchFilterCount(emptySearchFilters())).toBe(0);

    const combined = { ...emptySearchFilters(), levelBand: "undergrad" as const, noPrerequisites: true, noCorequisites: true };
    expect(searchFilterCount(combined)).toBe(3);
    expect(courseMatchesFilters(under, combined)).toBe(true);
    expect(courseMatchesFilters(underNeeds, combined)).toBe(false);
    expect(courseMatchesFilters(gradOpen, combined)).toBe(false);
    const tiny = CatalogIndex.build(tinyCatalog([under, grad, underNeeds, gradOpen]));
    const numbers = searchCatalog(tiny, "", combined, "courseNumber").results.map((result) => result.course.number);
    expect(numbers).toEqual(["4999"]);
    const gradOnly = searchCatalog(tiny, "cs", { ...emptySearchFilters(), levelBand: "grad" }, "courseNumber").results.map((result) => result.course.number);
    expect(gradOnly).toEqual(["5000", "5100"]);
  });
});

function listed(partial: Partial<Course> & Pick<Course, "subject" | "number" | "title">): Course {
  return {
    description: "",
    minCredits: 4,
    maxCredits: 4,
    attributes: [],
    postreqs: [],
    specialTopics: false,
    detailsLoaded: true,
    prereqs: null,
    coreqs: null,
    ...partial,
  };
}

function tinyCatalog(courses: Course[]): TermCatalog {
  const sections: CourseSection[] = courses.map((course, offset) => ({
    crn: String(10000 + offset),
    subject: course.subject,
    number: course.number,
    title: course.title,
    sectionNumber: "01",
    partOfTerm: "1",
    seatCapacity: 20,
    seatsRemaining: 5,
    enrollment: 15,
    waitlistCapacity: 0,
    waitlistCount: 0,
    waitlistRemaining: 0,
    classType: "Lecture",
    honors: false,
    campus: "Boston",
    meetings: [],
    crossListCRNs: [],
    attributes: [],
  }));
  return {
    version: 1,
    term: { code: "202710", bannerDescription: "Fall 2026 Semester" },
    generatedAt: 0,
    sectionsUpdatedAt: 0,
    courses,
    sections,
    subjects: [{ code: "CS", name: "Computer Science" }],
    attributes: [],
    campuses: [],
  };
}

describe("Unicode course and room search", () => {
  it("counts one edit per user-visible character and respects canonical equivalence", () => {
    expect(editDistance("e\u0301", "é", 0)).toBe(0);
    for (const unit of ["👩🏾‍💻", "🇨🇦", "किं", "𐐷"]) {
      expect(editDistance(unit, "", 1)).toBe(1);
      expect(editDistance("ab" + unit + "cd", "abxcd", 1)).toBe(1);
    }
    expect(normalizeSearch("SÃO & Cafe\u0301")).toBe("sao and cafe");
    expect(normalizeSearch("が")).not.toBe(normalizeSearch("か"));
    expect(normalizeSearch("हिंदी")).toBe("हिंदी");
  });

  it("uses grapheme lengths for typo thresholds and prefix edits", () => {
    const tiny = CatalogIndex.build(tinyCatalog([
      listed({ subject: "CS", number: "1000", title: "𐐷abcde" }),
      listed({ subject: "CS", number: "2000", title: "𐐷𐐷z" }),
    ]));
    const ids = (q: string) => searchCatalog(tiny, q, emptySearchFilters(), "relevance").results.map((r) => r.id);
    expect(ids("xabc")).toEqual(["CS 1000"]);
    expect(ids("𐐷𐐷x")).toEqual([]);
    expect(ids("ＣＳ１０００")).toEqual(["CS 1000"]);
    expect(searchCatalog(tiny, "１００００", emptySearchFilters(), "relevance").crnMatch?.crn).toBe("10000");
  });

  it("does not match an instructor initial just because the query contains another word", () => {
    const catalog = tinyCatalog([
      listed({ subject: "CS", number: "1000", title: "Writing" }),
      listed({ subject: "CS", number: "2000", title: "Writing J" }),
    ]);
    catalog.sections[0]!.instructors = [{ name: "Test, Jamie", primary: true }];
    const tiny = CatalogIndex.build(catalog);
    const ids = (q: string) => searchCatalog(tiny, q, emptySearchFilters(), "relevance").results.map((r) => r.id);
    expect(ids("writing j")).toEqual(["CS 2000"]);
    expect(ids("writing ja")).toEqual(["CS 1000"]);
  });

  it("allows an initial with a surname but skips professor suggestions for initials alone", () => {
    const catalog = tinyCatalog([listed({ subject: "CS", number: "1000", title: "Seminar" })]);
    catalog.sections[0]!.instructors = [
      { name: "Brown, Alex", primary: true },
      { name: "Smith, Jamie", primary: false },
    ];
    const tiny = CatalogIndex.build(catalog);
    const names = (q: string) => searchCatalog(tiny, q, emptySearchFilters(), "relevance").instructors.map((i) => i.displayName);
    expect.soft(names("a b")).toEqual([]);
    expect.soft(names("j s")).toEqual([]);
    expect(names("j smith")).toEqual(["Jamie Smith"]);
  });

  it("finds a one-character surname and searches both sides of a room query consistently", () => {
    const catalog = tinyCatalog([listed({ subject: "CS", number: "1000", title: "Café" })]);
    catalog.sections[0]!.instructors = [{ name: "林, 明", primary: true }];
    const tiny = CatalogIndex.build(catalog);
    const result = searchCatalog(tiny, "林", emptySearchFilters(), "relevance");
    expect(result.instructors.map((i) => i.displayName)).toEqual(["明 林"]);
    expect(result.results[0]?.matchNote).toBe("Taught by 明 林");
    const building = availabilityOf({ code: "AB", name: "École 南館", rooms: [] }, roomMoment(1, 500));
    expect(filterBuildings([building], "eco 南")).toEqual([building]);
    expect(filterBuildings([building], "école")).toEqual([building]);
  });
});

describe("Directory names and numeric collation", () => {
  it("keeps equivalent names together without conflating accents or losing suffixes", () => {
    const catalog = tinyCatalog([listed({ subject: "CS", number: "1000", title: "Seminar" })]);
    const first = catalog.sections[0]!;
    first.instructors = [{ name: "Test, É, Jr.", primary: true }];
    catalog.sections.push({
      ...first, crn: "20000", instructors: [
        { name: "Test, E\u0301, Jr.", primary: true },
        { name: "Test, E, Jr.", primary: false },
      ],
    });
    const tiny = CatalogIndex.build(catalog);
    expect(tiny.instructors.map((i) => i.crns)).toEqual([["10000", "20000"], ["20000"]]);
    expect(tiny.stats(first).instructorNames).toEqual(["É Test, Jr.", "E Test, Jr."]);
    expect(instructorDisplayName("林，明")).toBe("明 林");
    expect(graphemePrefix("👩🏾‍💻 Test", 1)).toBe("👩🏾‍💻");
    expect(graphemePrefix("E\u0301 Test", 1)).toBe("E\u0301");
    expect(decodeEntities("&Eacute; &#x20000; &#xD800; &#9999999;")).toBe("É 𠀀 &#xD800; &#9999999;");
    expect(uniqueName("Test É", ["test e\u0301"])).toBe("Test É 2");

    const prefs = normalizePreferences({
      ...emptyPreferences(), preferredInstructors: ["TEST, E\u0301, JR.", "Test, É, Jr."],
      avoidedInstructors: ["Test, É, Jr.", "Test, E, Jr."],
    });
    expect(prefs.preferredInstructors).toHaveLength(1);
    expect(prefs.avoidedInstructors).toEqual(["Test, E, Jr."]);
    expect(sectionScore(first, [], prefs)).toBeGreaterThan(0);
  });

  it("sorts numeric substrings across catalog views and preserves distinct IDs", () => {
    const catalog = tinyCatalog(["10", "2"].map((n) =>
      listed({ subject: "CS", number: "1A" + n, title: "Étude " + n })));
    for (const [i, s] of catalog.sections.entries()) {
      const n = i ? "2" : "10";
      s.instructors = [{ name: "講師" + n, primary: true }];
      s.meetings = [{ kind: "Class", start: 600, end: 650, days: Day.monday, buildingCode: n, building: "Hall " + n, room: "A" + n }];
    }
    const tiny = CatalogIndex.build(catalog);
    expect(tiny.instructors.map((i) => i.name)).toEqual(["講師2", "講師10"]);
    expect(tiny.buildings.map((b) => b.name)).toEqual(["Hall 2", "Hall 10"]);
    for (const sort of ["title", "courseNumber"] as const) {
      expect(searchCatalog(tiny, "", emptySearchFilters(), sort).results.map((r) => r.id)).toEqual(["CS 1A2", "CS 1A10"]);
    }
    expect(compareCourseKeys({ subject: "CS", number: "2" }, { subject: "CS", number: "02" })).not.toBe(0);
    expect(compareCourseKeys({ subject: "CS", number: "2" }, { subject: "CS", number: "１０" })).toBeLessThan(0);
    const programs = ["10", "2"].map((n) => ({ title: "Étude " + n + ", BS", path: n }));
    expect(suggestedPrograms("X-BS", programs).map((p) => p.path)).toEqual(["2", "10"]);
  });
});
