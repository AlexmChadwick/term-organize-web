import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CourseView } from "@/components/course-view";
import { SectionView } from "@/components/section-view";
import { sectionsFromBanner } from "./banner";

const term = "202710";
const sections = sectionsFromBanner(
  ["12345", "12346"].map((courseReferenceNumber) => ({
    courseReferenceNumber, courseNumber: "1000", subject: "CS", maximumEnrollment: 10, seatsAvailable: 5,
  })),
  new Map(),
);

vi.mock("@/lib/app-state", () => ({
  useApp: () => ({
    termCode: term,
    terms: [],
    index: {
      catalog: { term: { code: term } },
      course: () => ({ title: "Example", minCredits: 4, maxCredits: 4 }),
      sectionsOf: () => sections,
      sectionByCRN: (crn: string) => sections.find((section) => section.crn === crn),
    },
    isSaved: () => true,
    isWatched: (crn: string) => crn === "12346",
    plan: {
      courses: [{ key: { subject: "CS", number: "1000" }, isRequired: true, pinnedCRN: "12346" }],
      selectedCRNs: ["12345", "12346"],
    },
  }),
}));

describe("course and section accessibility", () => {
  it("names watch toggles by CRN and limits tab stops to the active row", () => {
    const html = renderToStaticMarkup(createElement(CourseView, { term, subject: "CS", number: "1000" }));
    expect(html).toMatch(/aria-pressed="true"[^>]*>Save course/);
    expect(html).toContain('role="status"');
    expect(html).toContain('role="grid" aria-label="Sections"');
    const rows = html.split("<tbody>")[1]!.split("</tbody>")[0]!.split("</tr>").filter(Boolean);
    expect(rows).toHaveLength(2);
    for (const [index, row] of rows.entries()) {
      const crn = sections[index]!.crn;
      expect(row).toContain(`aria-pressed="${crn === "12346"}" aria-label="Watch seats for CRN ${crn}"`);
      expect(row.match(/tabindex="-?\d"/g)).toEqual(Array(3).fill(index === 0 ? 'tabindex="0"' : 'tabindex="-1"'));
    }
  });

  it("announces placement and exposes the seat watch state on the section page", () => {
    const html = renderToStaticMarkup(createElement(SectionView, { term, crn: "12346" }));
    expect(html).toMatch(/aria-pressed="true"[^>]*>Watch seats/);
    expect(html).toMatch(/role="status"[^>]*>On your week/);
  });

  it("does not announce a superseded section as active", () => {
    const html = renderToStaticMarkup(createElement(SectionView, { term, crn: "12345" }));
    expect(html).not.toContain("On your week");
  });
});
