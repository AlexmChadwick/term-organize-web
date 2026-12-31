import { describe, expect, it } from "vitest";
import { mergeCatalog, type BannerSection } from "@/lib/banner";
import { courseColorIndex, distinctCourseColorIndexes, termApproximateWindow, type Course } from "@/lib/models";
import { offeringWindow } from "@/lib/offering-history";
import type { Term } from "@/lib/models";

describe("course colors", () => {
  it("matches the iOS 64-bit djb2 palette index", () => {
    expect(courseColorIndex("CS 3000")).toBe(2);
    expect(courseColorIndex("CS 2500")).toBe(0);
    expect(courseColorIndex("CS 1800")).toBe(0);
    expect(courseColorIndex("MATH 1341")).toBe(6);
    expect(courseColorIndex("EECE 2160")).toBe(8);
    expect(courseColorIndex("DS 3000")).toBe(1);
    expect(courseColorIndex("CY 2550")).toBe(3);
    expect(courseColorIndex("ARTF 1122")).toBe(4);
    expect(courseColorIndex("ENGW 1111")).toBe(0);
    expect(courseColorIndex("PHIL 1145")).toBe(7);
    expect(courseColorIndex("CS3000")).toBe(4);
    expect(courseColorIndex("Honors")).toBe(2);
  });

  it("gives colliding course colors distinct slots on a professor page", () => {
    const colors = distinctCourseColorIndexes([
      { subject: "CS", number: "2500" },
      { subject: "CS", number: "1800" },
      { subject: "ENGW", number: "1111" },
    ]);
    expect(colors.get("CS 2500")).toBe(0);
    expect(colors.get("CS 1800")).toBe(1);
    expect(colors.get("ENGW 1111")).toBe(2);
    expect(new Set(colors.values()).size).toBe(3);
  });
});

describe("term windows", () => {
  it("places fall before the next spring", () => {
    const fall = termApproximateWindow("202710");
    const spring = termApproximateWindow("202730");
    expect(fall).not.toBeNull();
    expect(spring).not.toBeNull();
    const zone = { timeZone: "America/New_York", year: "numeric", month: "numeric" } as const;
    const fallParts = new Intl.DateTimeFormat("en-US", zone).formatToParts(new Date(fall!.start));
    const springParts = new Intl.DateTimeFormat("en-US", zone).formatToParts(new Date(spring!.start));
    const pick = (parts: Intl.DateTimeFormatPart[], type: string) => parts.find((part) => part.type === type)?.value;
    expect(pick(fallParts, "year")).toBe("2026");
    expect(pick(fallParts, "month")).toBe("9");
    expect(pick(springParts, "year")).toBe("2027");
    expect(fall!.end).toBeLessThan(spring!.start);
  });
});

describe("offering window", () => {
  it("covers two years of Northeastern terms, summers included", () => {
    const codes = ["202710", "202655", "202650", "202632", "202630", "202610", "202560", "202550", "202540", "202530", "202510", "202460"];
    const terms: Term[] = codes.filter((code) => !["2", "4", "5", "8"].includes(code.at(-1)!)).map((code) => ({ code, bannerDescription: code }));
    expect(offeringWindow(terms, 24).map((term) => term.code)).toEqual([
      "202710",
      "202650",
      "202630",
      "202610",
      "202560",
      "202550",
      "202540",
      "202530",
      "202510",
    ]);
    expect(offeringWindow([], 24)).toEqual([]);
  });
});

describe("mergeCatalog", () => {
  const section = (overrides: Partial<BannerSection> = {}): BannerSection => ({
    courseReferenceNumber: "10001",
    subject: "CS",
    courseNumber: "2510",
    sequenceNumber: "01",
    courseTitle: "Fundamentals of Computer Science 1",
    creditHourLow: 4,
    creditHours: 4,
    seatsAvailable: 8,
    maximumEnrollment: 40,
    ...overrides,
  });

  it("borrows details from another term and drops that term's postreqs", () => {
    const known: Course = {
      subject: "CS",
      number: "2510",
      title: "Fundamentals 1",
      description: "The earlier description.",
      minCredits: 4,
      maxCredits: 4,
      attributes: ["NCPR"],
      prereqs: null,
      postreqs: [{ subject: "CS", number: "2511" }],
      specialTopics: false,
      detailsLoaded: true,
    };
    const catalog = mergeCatalog({
      fresh: [section()],
      term: { code: "202630", bannerDescription: "Spring 2026 Semester" },
      knowledge: new Map([["CS 2510", known]]),
      now: 100,
    });
    expect(catalog.sectionsUpdatedAt).toBe(100);
    expect(catalog.courses).toHaveLength(1);
    expect(catalog.courses[0]?.description).toBe("The earlier description.");
    expect(catalog.courses[0]?.detailsLoaded).toBe(true);
    expect(catalog.courses[0]?.postreqs).toEqual([]);
    expect(catalog.sections[0]?.seatsRemaining).toBe(8);
  });

  it("keeps details already stored for the term", () => {
    const existing = mergeCatalog({
      fresh: [section({ courseTitle: "Stub" })],
      term: { code: "202710", bannerDescription: "Fall 2026 Semester" },
      now: 1,
    });
    existing.courses[0]!.description = "Kept";
    existing.courses[0]!.detailsLoaded = true;
    existing.courses[0]!.prereqs = { s: "CS", n: "1800" };
    const again = mergeCatalog({
      existing,
      fresh: [section({ seatsAvailable: 1, creditHourLow: 1, creditHourHigh: undefined, creditHours: 4 })],
      term: existing.term,
      now: 2,
    });
    expect(again.courses[0]?.description).toBe("Kept");
    expect(again.courses[0]?.prereqs).toEqual({ s: "CS", n: "1800" });
    expect(again.courses[0]?.minCredits).toBe(1);
    expect(again.courses[0]?.maxCredits).toBe(1);
    expect(again.sections[0]?.seatsRemaining).toBe(1);
  });

  it("keeps a credit range, widens it across sections, and keeps loaded restrictions", () => {
    const existing = mergeCatalog({
      fresh: [section({ creditHourLow: 1, creditHourHigh: 8, creditHours: 4, creditHourIndicator: "TO" })],
      term: { code: "202710", bannerDescription: "Fall 2026 Semester" },
      now: 1,
    });
    expect(existing.courses[0]?.minCredits).toBe(1);
    expect(existing.courses[0]?.maxCredits).toBe(8);
    expect(existing.courses[0]?.defaultCredits).toBe(4);
    existing.sections[0]!.restrictions = [{ kind: "must", category: "Levels", values: ["CPS - Undergraduate Semester (UC)"] }];
    const again = mergeCatalog({
      existing,
      fresh: [
        section({ creditHourLow: 1, creditHourHigh: 8, creditHours: 4, creditHourIndicator: "TO" }),
        section({ courseReferenceNumber: "10002", sequenceNumber: "02", creditHourLow: 2, creditHourHigh: 4, creditHours: 4, creditHourIndicator: "TO" }),
      ],
      term: existing.term,
      now: 2,
    });
    expect(again.courses[0]?.minCredits).toBe(1);
    expect(again.courses[0]?.maxCredits).toBe(8);
    expect(again.courses[0]?.defaultCredits).toBe(4);
    expect(again.sections.find((item) => item.crn === "10001")?.restrictions?.[0]?.values).toEqual(["CPS - Undergraduate Semester (UC)"]);
    expect(again.sections.find((item) => item.crn === "10002")?.creditLow).toBe(2);
    expect(again.sections.find((item) => item.crn === "10002")?.restrictions).toBeUndefined();
  });
});

describe("Banner section and course credits", () => {
  const term = { code: "202735", bannerDescription: "Spring 2027 CPS Quarter" };
  const base = { subject: "ITC", courseNumber: "1000", courseReferenceNumber: "10001" };

  it.each([
    { wire: {}, bounds: [0, 0, null] },
    { wire: { creditHourLow: null, creditHourHigh: null, creditHours: null }, bounds: [0, 0, null] },
    { wire: { creditHours: 0 }, bounds: [0, 0, 0] },
    { wire: { creditHourLow: 0, creditHourHigh: 0, creditHours: 4 }, bounds: [0, 0, 4] },
    { wire: { creditHourLow: 0, creditHourHigh: 6, creditHours: 0, creditHourIndicator: "TO" }, bounds: [0, 6, 0] },
    { wire: { creditHours: 2.5, creditHourLow: null }, bounds: [2.5, 2.5, 2.5] },
    { wire: { creditHourLow: 1, creditHours: 4 }, bounds: [1, 1, 4] },
    { wire: { creditHourHigh: 8 }, bounds: [0, 8, null] },
  ])("preserves the section fields and derives the Swift course span for $wire", ({ wire, bounds }) => {
    const input: BannerSection = { ...base, ...wire };
    const catalog = mergeCatalog({ term, fresh: [input] });
    const section = catalog.sections[0]!;
    const course = catalog.courses[0]!;
    expect([section.creditLow, section.creditHigh, section.creditHours, section.creditHourIndicator]).toStrictEqual([
      input.creditHourLow, input.creditHourHigh, input.creditHours, input.creditHourIndicator,
    ]);
    expect([course.minCredits, course.maxCredits, course.defaultCredits]).toStrictEqual(bounds);
    expect(JSON.parse(JSON.stringify(section)).creditHours).toBe(input.creditHours);
  });

  it("takes the first non-null default including zero and clears it when Banner removes it", () => {
    const fresh = [
      { ...base, creditHourLow: 2, creditHours: null },
      { ...base, courseReferenceNumber: "10002", creditHourLow: 0, creditHours: 0 },
      { ...base, courseReferenceNumber: "10003", creditHourLow: 1, creditHourHigh: 8, creditHours: 4 },
    ];
    const existing = mergeCatalog({ term, fresh });
    expect(existing.courses[0]).toMatchObject({ minCredits: 0, maxCredits: 8, defaultCredits: 0 });
    const updated = [{ ...base, creditHourLow: 1, creditHourHigh: 5, creditHours: null }];
    const knowledge = new Map([["ITC 1000", existing.courses[0]!]]);
    for (const source of [{ existing }, { knowledge }]) {
      expect(mergeCatalog({ ...source, term, fresh: updated }).courses[0])
        .toMatchObject({ minCredits: 1, maxCredits: 5, defaultCredits: null });
    }
    expect(existing.courses[0]?.defaultCredits).toBe(0);
  });

  it("never transfers instructor or restriction data to a reused CRN across courses or terms", () => {
    const existing = mergeCatalog({
      term, fresh: [{ ...base, meetingsFaculty: [{ faculty: [{ displayName: "Instructor" }] }] }],
      subjects: [{ code: "ITC", name: "IT" }], campuses: [{ code: "CPS", name: "Professional Studies" }], now: 1,
    });
    existing.sections[0]!.restrictions = [];
    existing.courses[0]!.description = "Old description";
    const changed = mergeCatalog({ term, existing, fresh: [{ ...base, courseNumber: "2000" }] });
    const switched = mergeCatalog({ term: { code: "202730", bannerDescription: "Spring" }, existing, fresh: [base], now: 2 });
    for (const catalog of [changed, switched]) {
      expect(catalog.sections[0]?.restrictions).toBeUndefined();
      expect(catalog.sections[0]?.instructors).toBeNull();
      expect(catalog.courses[0]?.description).toBe("");
    }
    expect(switched).toMatchObject({ generatedAt: 2, subjects: [], campuses: [] });
  });
});
