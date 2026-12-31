import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SeatText, SectionFacts } from "@/components/bits";
import { SectionDetails, SectionsGrid } from "@/components/course-view";
import { SectionView } from "@/components/section-view";
import { sectionsFromBanner, type BannerSection } from "./banner";
import { makeStats } from "./catalog-index";
import { emptyScheduleFilters, openSeats, sectionChoice, sectionIsOpen, sectionMatchesFilters, seatsLabel, type SearchFilters, type CourseSection, type ScheduleFilters } from "./models";
import { emptyPreferences } from "./preferences";
import { GeneratedSchedule, generateSchedules, rejectionReasons } from "./schedule/generator";
import { preferenceRejectionBits, sectionIsFull } from "./schedule/preference-rules";
import { newWatchItem } from "./watchlist";

let appSection: CourseSection | undefined;
vi.mock("@/lib/app-state", () => ({
  useApp: () => ({
    index: { catalog: { term: { code: "202730" } }, sectionByCRN: () => appSection },
    termCode: "202730",
    setTermCode: () => {},
    isWatched: () => false,
    plan: null,
  }),
}));

function sectionOf(partial: Partial<BannerSection>): CourseSection {
  return sectionsFromBanner(
    [{ courseReferenceNumber: "39766", courseNumber: "1925", subject: "INAM", maximumEnrollment: 15, enrollment: 15, seatsAvailable: 0, ...partial }],
    new Map(),
  )[0]!;
}

const full = sectionOf({ seatsAvailable: 0, waitCapacity: 10, waitCount: 7 });
const queued = sectionOf({ seatsAvailable: 2, waitCapacity: 10, waitCount: 3 });
const queuedNoCap = sectionOf({ seatsAvailable: 2, waitCapacity: 0, waitCount: 3 });
const open = sectionOf({ seatsAvailable: 2, waitCapacity: 10, waitCount: 0 });
const html = (section: CourseSection) => renderToStaticMarkup(createElement(SectionFacts, { section }));

describe("openSeats", () => {
  it("is 0 behind a waitlist and raw otherwise", () => {
    expect(openSeats(queued)).toBe(0);
    expect(openSeats(queuedNoCap)).toBe(0);
    expect(openSeats(open)).toBe(2);
    expect(sectionIsOpen(queued)).toBe(false);
  });
});

describe("rendered seat status", () => {
  it("INAM 1925 reads Full with Waitlist 7/10", () => {
    const out = html(full);
    expect(out).toContain("seat-full");
    expect(out).toContain(">Full<");
    expect(out).toContain("Waitlist 7/10");
  });

  it("a queued section with seats is orange, not open, and says Waitlist once", () => {
    const out = html(queued);
    expect(out).toContain("seat-waitlist");
    expect(out).not.toContain("seat-open");
    expect(out).toContain("0 of 15 open");
    expect(out.match(/Waitlist/g)).toHaveLength(1);
  });

  it("a queue with no capacity shows the count only", () => {
    const out = html(queuedNoCap);
    expect(out).toContain("seat-waitlist");
    expect(out).toContain("Waitlist 3");
    expect(out).not.toContain("Waitlist 3/");
  });

  it("an open section is not waitlist toned, and no fact shows without a waitlist", () => {
    expect(html(open)).toContain("2 of 15 open");
    expect(html(open)).toContain("seat-low");
    expect(html(open)).not.toContain("seat-waitlist");
    expect(html(sectionOf({ seatsAvailable: 2 }))).not.toContain("Waitlist");
  });

  it("SeatText distinguishes a queued section from an open section with the same raw count", () => {
    const text = (section: CourseSection) => renderToStaticMarkup(createElement(SeatText, { section }));
    expect(text(queued)).toContain('class="seat-waitlist">0 of 15 open');
    expect(text(open)).toContain('class="seat-low">2 of 15 open');
  });
});

describe("aggregates", () => {
  it("search seat totals and the Open seats sort ignore queued sections", () => {
    const stats = makeStats([queued]);
    expect(stats.seatsRemaining).toBe(0);
    expect(makeStats([queued, open]).seatsRemaining).toBe(2);
  });
});

describe("watch seeding", () => {
  it("seeds 0 behind a waitlist and the raw count otherwise", () => {
    expect(newWatchItem(queued, "202730", 1).lastSeatsRemaining).toBe(0);
    expect(newWatchItem(open, "202730", 1).lastSeatsRemaining).toBe(2);
  });
});

describe("generator and preferences", () => {
  const filters = (over: Partial<ScheduleFilters>): ScheduleFilters => ({ freeDays: 0, includeHonors: true, includeOnline: true, hideFullSections: false, minSeats: 0, ...over });

  it("hide full sections drops a queued section with seats", () => {
    expect(rejectionReasons(queued, filters({ hideFullSections: true }))).not.toBe(0);
    expect(rejectionReasons(open, filters({ hideFullSections: true }))).toBe(0);
  });

  it("min seats counts a queued section as 0 seats", () => {
    expect(rejectionReasons(queued, filters({ minSeats: 1 }))).not.toBe(0);
    expect(rejectionReasons(open, filters({ minSeats: 1 }))).toBe(0);
  });

  it("the generator will not place a student in a queued section when hiding full", () => {
    const input = { key: { subject: "INAM", number: "1925" }, isRequired: true, sections: [queued] };
    expect(generateSchedules([input], filters({ hideFullSections: true })).schedules).toHaveLength(0);
    expect(generateSchedules([{ ...input, sections: [open] }], filters({ hideFullSections: true })).schedules).toHaveLength(1);
  });

  it("the Open seats only preference and isFull treat a queue as full", () => {
    const prefs = { ...emptyPreferences(), seats: "openOnly" as const };
    expect(preferenceRejectionBits(queued, prefs)).not.toBe(0);
    expect(preferenceRejectionBits(open, prefs)).toBe(0);
    expect(sectionIsFull(queued)).toBe(true);
    expect(sectionIsFull(open)).toBe(false);
    const unknownCapacity = sectionOf({ maximumEnrollment: null, seatsAvailable: 2, waitCount: 1 });
    expect(sectionIsFull(unknownCapacity)).toBe(true);
    expect(preferenceRejectionBits(unknownCapacity, prefs)).not.toBe(0);
  });
});

describe.each([
  { section: queued, tone: "waitlist", count: 0, label: "Waitlist 3/10" },
  { section: queuedNoCap, tone: "waitlist", count: 0, label: "Waitlist 3" },
  { section: open, tone: "low", count: 2, label: "Waitlist 0/10" },
])("rendered section with $label", ({ section, tone, count, label }) => {
  function expectAvailability(out: string) {
    expect(out).toContain(`<span class="seat-${tone}">${count} of 15 open</span>`);
    expect(out.match(/Waitlist [0-9/]+/g)).toEqual([label]);
  }

  it("shows the open count and queue in the course grid", () => {
    const out = renderToStaticMarkup(createElement(SectionsGrid, { term: "202730", sections: [section], isWatched: () => false, onWatch: () => {} }));
    expectAvailability(out);
    expect(out).toContain(`${count} of 15 seats`);
  });

  it("shows the open count and queue in course details", () => {
    expectAvailability(renderToStaticMarkup(createElement(SectionDetails, { term: "202730", section })));
  });

  it("shows the open count and queue on the section page", () => {
    appSection = section;
    const out = renderToStaticMarkup(createElement(SectionView, { term: "202730", crn: section.crn }));
    expectAvailability(out);
    expect(out).toContain(`${count} of 15 seats`);
  });
});

describe("raw seat reads", () => {
  const searchFilters = (over: Partial<SearchFilters>): SearchFilters => ({ subjects: [], nupaths: [], levels: [], campuses: [], classTypes: [], honorsOnly: false, openSeatsOnly: false, noPrerequisites: false, noCorequisites: false, instruction: "any", ...over });

  it("the schedule picker line counts a queued section as 0 open", () => {
    expect(sectionChoice(queued)).toContain(" · 0 open · Waitlist 3/10");
    expect(sectionChoice(open)).toContain(" · 2 open");
  });

  it("the Open seats filter drops a queued section", () => {
    expect(sectionMatchesFilters(queued, searchFilters({ openSeatsOnly: true }))).toBe(false);
    expect(sectionMatchesFilters(open, searchFilters({ openSeatsOnly: true }))).toBe(true);
  });

  it("the schedule picker line collapses the spaced en dash in times", () => {
    const timed = { ...open, meetings: [{ days: 2, start: 540, end: 630, kind: "Class" }] };
    expect(sectionChoice(timed)).toContain("9:00\u201310:30");
    expect(sectionChoice(timed)).not.toContain(" \u2013 ");
  });

  it("seatsLabel reads 0 of 15 seats for a queued section", () => {
    expect(seatsLabel(queued)).toBe("0 of 15 seats");
    expect(seatsLabel(open)).toBe("2 of 15 seats");
  });

  it("keeps raw seats for styling while the picker and search use open seats", () => {
    expect(queuedNoCap.seatsRemaining).toBe(2);
    expect(sectionChoice(queuedNoCap)).toMatch(/0 open \u00b7 Waitlist 3$/);
    expect(seatsLabel(queuedNoCap)).toBe("0 of 15 seats");
    expect(sectionMatchesFilters(queuedNoCap, searchFilters({ openSeatsOnly: true }))).toBe(false);
  });

  it.each([queued, queuedNoCap])("measures mixed schedules using open seats with capacity $waitlistCapacity", (waiting) => {
    const available = { ...open, subject: "MATH", number: "2331", crn: "12345" };
    const sections = [waiting, available];
    const inputs = sections.map((section) => ({
      key: { subject: section.subject, number: section.number },
      isRequired: true,
      sections: [section],
    }));
    const expected = { minSeats: 0, totalSeats: 2, fullSections: 1 };
    expect(GeneratedSchedule.fromSections(sections)).toMatchObject(expected);
    const filters = emptyScheduleFilters();
    expect(generateSchedules(inputs, filters).schedules).toMatchObject([expected]);
    expect(generateSchedules(inputs, { ...filters, minSeats: 1 }).schedules).toHaveLength(0);
    expect(sections.map((section) => section.seatsRemaining)).toEqual([2, 2]);
  });
});
