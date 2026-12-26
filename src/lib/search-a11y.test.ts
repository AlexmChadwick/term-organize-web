import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import HomePage from "@/app/page";
import SearchPage from "@/app/search/page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams("q=cs"),
}));

vi.mock("@/lib/app-state", () => ({
  useApp: () => ({
    termCode: "202710",
    index: { sectionsOf: () => [], courseCountBySubject: new Map() },
    user: { preferences: {}, saved: [], recents: [], watchlist: [] },
  }),
}));

vi.mock("@/lib/search", () => ({
  searchCatalog: () => ({
    instructors: [],
    results: ["1000", "2000"].map((number) => ({
      id: number,
      course: { subject: "CS", number, title: "Example", attributes: [], minCredits: 4, maxCredits: 4 },
      stats: { sectionCount: 0, seatsRemaining: 0, seatCapacity: 0 },
    })),
  }),
}));

describe("course search accessibility", () => {
  it("names the home search landmark and labels its input", () => {
    const html = renderToStaticMarkup(createElement(HomePage));
    expect(html).toContain('role="search" aria-label="Course catalog"');
    expect(html).toContain('for="home-q">Search courses</label>');
    expect(html).toContain('id="home-q"');
  });

  it("exposes filter state, result count and a single row of tabbable controls", () => {
    const html = renderToStaticMarkup(createElement(SearchPage));
    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(/role="status"[^>]*><p[^>]*>2 courses/);
    expect(html).toContain('role="grid" aria-label="Search results"');
    const rows = html.split('role="row"').slice(1);
    expect(rows).toHaveLength(2);
    for (const [index, row] of rows.entries()) {
      const tab = index === 0 ? "0" : "-1";
      expect(row).toContain(`aria-selected="false" tabindex="${tab}"`);
      expect(row).toContain('role="gridcell"');
      expect(row).toMatch(new RegExp(`<a [^>]*tabindex="${tab}"[^>]*>CS ${index + 1}000</a>`));
    }
  });
});
