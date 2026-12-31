import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CourseView } from "@/components/course-view";
import { SectionView } from "@/components/section-view";
import { parseDescription, sectionsFromBanner } from "./banner";
import { decodeEntities } from "./html";
import { CPS_ONLY_NOTE, parseRestrictions } from "./restrictions";

const term = "202730";
const crn = "12345";
const description = parseDescription(
  "<section><p>Read <b>Chapter 1</b> &amp; discuss.</p>Examples: &amp;lt;em&amp;gt;notes&amp;lt;/em&amp;gt;</section>",
);
const restrictions = parseRestrictions(
  "<h3>Must be enrolled in one of the following Levels:</h3><ul><li><strong>CPS - Undergraduate</strong> &lt;note&gt;</li></ul>",
);
const sections = sectionsFromBanner([{
  courseReferenceNumber: crn, courseNumber: "1000", subject: "CS", courseTitle: "Reading &lt;em&gt;notes&lt;/em&gt;",
  maximumEnrollment: 10, seatsAvailable: 5,
}], new Map()).map((section) => ({ ...section, restrictions }));

vi.mock("@/lib/app-state", () => ({
  useApp: () => ({
    termCode: term, terms: [],
    index: {
      catalog: { term: { code: term } },
      course: () => ({ title: "Example", description }),
      sectionsOf: () => sections,
      sectionByCRN: () => sections[0],
    },
    isSaved: () => false, isWatched: () => false,
  }),
}));

describe("Banner display text", () => {
  it("extracts visible text and preserves paragraphs and line breaks", () => {
    const fragment = "<style>p { color: blue }</style><p>A<!-- editor note --> &amp; B</p><template>Preview</template>C<br/>D";
    expect(parseDescription(fragment)).toBe("A & B\nC\nD");
    expect(description).toBe("Read Chapter 1 & discuss.\nExamples: <em>notes</em>");
  });

  it("renders literal angle brackets as text on course and section pages", () => {
    const course = renderToStaticMarkup(createElement(CourseView, { term, subject: "CS", number: "1000" }));
    const section = renderToStaticMarkup(createElement(SectionView, { term, crn }));
    expect(course).toContain("Read Chapter 1 &amp; discuss.");
    for (const page of [course, section]) {
      expect(page).toContain("&lt;em&gt;notes&lt;/em&gt;");
      expect(page).not.toContain("<em>notes</em>");
      expect(page).toContain(CPS_ONLY_NOTE);
      expect(page).not.toContain("<note>");
    }
  });

  it("decodes valid Unicode and handles incomplete or out-of-range entities", () => {
    expect(decodeEntities("&#x1F4DA; &#233;")).toBe("📚 é");
    expect(decodeEntities("&#0; &#xD800; &#1114112;")).toBe("\ufffd \ufffd \ufffd");
    expect(decodeEntities("&#20pt; &unknown; &amp")).toBe("&#20pt; &unknown; &amp");
  });
});
