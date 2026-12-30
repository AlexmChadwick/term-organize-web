import { afterEach, describe, expect, it, vi } from "vitest";
import { mergeCatalog, type BannerSection } from "./banner";
import { buildTermCatalog, fetchAllSections, fetchSectionAttributes, refreshCourse, refreshWatched } from "./banner-server";
import type { TermCatalog } from "./models";

const store = vi.hoisted(() => new Map<string, TermCatalog>());

vi.mock("./catalog-store", async (importOriginal) => ({
  ...await importOriginal<typeof import("./catalog-store")>(),
  loadBestCatalog: async (code: string) => store.get(code) ?? null,
  saveBuiltCatalog: async (catalog: TermCatalog) => { store.set(catalog.term.code, catalog); },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  store.clear();
});

const term = "202735";
const course = { subject: "ITC", number: "1000" };

function row(id: number, overrides: Partial<BannerSection> = {}): BannerSection {
  return { term, courseReferenceNumber: String(10000 + id), subject: course.subject, courseNumber: course.number, ...overrides };
}

function rows(count: number, overrides?: Partial<BannerSection>): BannerSection[] {
  return Array.from({ length: count }, (_, id) => row(id, overrides));
}

interface Search {
  offset: number;
  size: number;
  cookie: string;
  params: URLSearchParams;
}

function installBanner(search: (request: Search) => unknown, resetStatus = 200) {
  const sessions: string[] = [];
  const searches: Search[] = [];
  const resets: string[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const { pathname, searchParams: params } = new URL(input);
    if (pathname.endsWith("/term/search")) {
      const code = (init.body as URLSearchParams).get("term")!;
      sessions.push(code);
      return new Response("", { headers: { "Set-Cookie": "session=" + sessions.length + "; Path=/" } });
    }
    const cookie = new Headers(init.headers).get("cookie")!;
    if (pathname.endsWith("/resetDataForm")) {
      resets.push(cookie);
      return new Response("", { status: resetStatus });
    }
    if (pathname.endsWith("/searchResults/searchResults")) {
      const request = { offset: Number(params.get("pageOffset")), size: Number(params.get("pageMaxSize")), cookie, params };
      searches.push(request);
      const result = await search(request);
      return result instanceof Response ? result : Response.json(result);
    }
    // Optional reference data can be unavailable during a successful refresh.
    return new Response("", { status: 404 });
  });
  return { sessions, searches, resets };
}

describe("Banner section pagination", () => {
  it("preserves page order and retries an overlapping page in a fresh session", async () => {
    let release!: () => void;
    const last = new Promise<void>((resolve) => { release = resolve; });
    const data = rows(1001);
    const { sessions, searches } = installBanner(async ({ size, offset, cookie }) => {
      if (size === 1) return { totalCount: data.length };
      if (offset === 0) await last;
      if (offset === 1000) release();
      const page = data.slice(offset, offset + size);
      if (offset === 500 && cookie === "session=2") page[0] = row(0);
      return { totalCount: data.length, data: page };
    });
    const result = await fetchAllSections(term, 2);
    expect(sessions).toEqual([term, term, term]);
    expect(searches.map(({ offset, size, cookie }) => [offset, size, cookie])).toEqual([
      [0, 1, "session=1"], [0, 500, "session=1"], [500, 500, "session=2"], [1000, 500, "session=2"],
      [500, 500, "session=3"],
    ]);
    expect(searches.every(({ params }) => params.get("txt_term") === term)).toBe(true);
    expect(result).toEqual(data);
  });

  it("keeps all 1000 stored sections when Banner repeatedly serves page zero at offset 500", async () => {
    const existing = mergeCatalog({ term: { code: term, bannerDescription: "Spring" }, fresh: rows(1000) });
    store.set(term, existing);
    const { searches } = installBanner(({ size }) => ({ totalCount: 1000, data: rows(size) }));
    await expect(buildTermCatalog(term, true)).rejects.toThrow(/unique/);
    expect(searches.filter(({ offset }) => offset === 500).map(({ cookie }) => cookie)).toEqual(["session=2", "session=3"]);
    expect(store.get(term)).toBe(existing);
    expect(existing.sections).toHaveLength(1000);
  });

  it("rejects duplicates within a single page too", async () => {
    installBanner(({ size }) => ({ totalCount: 2, data: size === 1 ? [row(0)] : [row(0), row(0)] }));
    await expect(fetchAllSections(term)).rejects.toThrow(/unique/);
  });

  it("renews a failed session once at the same offset and uses the replacement for the next page", async () => {
    const data = rows(501);
    const { searches } = installBanner(({ cookie, size, offset }) => {
      if (size === 500 && cookie === "session=1") return { success: false, totalCount: 0 };
      return { totalCount: data.length, data: data.slice(offset, offset + size) };
    });
    expect(await fetchAllSections(term, 1)).toEqual(data);
    expect(searches.map(({ cookie, offset }) => [cookie, offset])).toEqual([
      ["session=1", 0], ["session=1", 0], ["session=2", 0], ["session=2", 500],
    ]);
  });

  it.each([{}, { success: false, totalCount: 0 }, { totalCount: -1 }, { totalCount: 1.5 }, { totalCount: "2" }])(
    "rejects an invalid probe %j", async (probe) => {
      installBanner(() => probe);
      await expect(fetchAllSections(term)).rejects.toThrow(/section count/);
    },
  );

  it.each([
    { totalCount: 501, data: null },
    { totalCount: 501, data: [] },
    { totalCount: 500, data: [] },
    { totalCount: 501, data: [{}] },
    { totalCount: 501, data: [row(500, { term: "202730" })] },
    { totalCount: 501, data: [row(500, { creditHours: "0" as unknown as number })] },
  ])("keeps the previous catalog if a later page stays incomplete or invalid %j", async (lastPage) => {
    const existing = mergeCatalog({ term: { code: term, bannerDescription: "Spring 2027 CPS Quarter" }, fresh: [row(0)] });
    store.set(term, existing);
    const { searches } = installBanner(({ size, offset }) => offset === 0 ? { totalCount: 501, data: rows(size) } : lastPage);
    await expect(buildTermCatalog(term, true)).rejects.toThrow(/Banner/);
    expect(searches.filter(({ offset }) => offset === 500)).toHaveLength(2);
    expect(store.get(term)).toBe(existing);
  });

  it("distinguishes an empty term from an empty refresh of a populated catalog", async () => {
    const { searches } = installBanner(() => ({ success: true, totalCount: 0, data: null }));
    expect(await fetchAllSections(term)).toEqual([]);
    expect(searches).toHaveLength(1);
    const existing = mergeCatalog({ term: { code: term, bannerDescription: "Spring" }, fresh: [row(0)] });
    store.set(term, existing);
    await expect(buildTermCatalog(term)).rejects.toThrow(/no sections/);
    expect(store.get(term)).toBe(existing);
  });

  it("keeps reference data on a partial metadata failure and shares concurrent builds", async () => {
    const existing = mergeCatalog({
      term: { code: term, bannerDescription: "Spring 2027 CPS Quarter" }, fresh: [row(0)],
      campuses: [{ code: "CPS", name: "Professional Studies" }], subjects: [{ code: "ITC", name: "IT" }],
    });
    store.set(term, existing);
    const { sessions } = installBanner(() => ({ totalCount: 1, data: [row(0, { seatsAvailable: 3 })] }));
    const [first, second] = await Promise.all([buildTermCatalog(term), buildTermCatalog(term)]);
    expect(first).toBe(second);
    expect(sessions).toEqual([term]);
    expect(first).toMatchObject({ term: existing.term, campuses: existing.campuses, subjects: existing.subjects, sections: [{ seatsRemaining: 3 }] });
  });

  it("preserves cross-list links between the first and last pages of a term build", async () => {
    const data = rows(501);
    data[0]!.crossList = data[500]!.crossList = "X";
    installBanner(({ offset, size }) => ({ totalCount: data.length, data: data.slice(offset, offset + size) }));
    const { sections } = await buildTermCatalog(term);
    expect(sections[0]).toMatchObject({ crn: "10000", crossListCRNs: ["10500"] });
    expect(sections[500]).toMatchObject({ crn: "10500", crossListCRNs: ["10000"] });
  });

  it("filters prefix hits after pagination and resets the session between watched courses", async () => {
    const data = [...rows(500, { courseNumber: "1000A" }), row(500, { sectionAttributes: [{ code: "NCAD" }] })];
    const { searches, resets } = installBanner(({ offset, size, params }) => params.get("txt_courseNumber") === "1000"
      ? { totalCount: data.length, data: data.slice(offset, offset + size) }
      : { totalCount: 0 });
    expect(await refreshWatched(term, [course, { ...course, number: "2000" }])).toMatchObject([{ crn: "10500" }]);
    expect(resets).toEqual(["session=1"]);
    expect(searches.map(({ offset }) => offset)).toEqual([0, 500, 0]);
    expect(await fetchSectionAttributes(term, [course])).toEqual(new Map([["ITC 1000", new Set(["NCAD"])]]));
  });

  it("rejects a duplicate CRN instead of returning half of a live course", async () => {
    const existing = mergeCatalog({ term: { code: term, bannerDescription: "Spring" }, fresh: rows(2) });
    store.set(term, existing);
    installBanner(() => ({ totalCount: 2, data: [row(0), row(0)] }));
    await expect(refreshCourse(term, course.subject, course.number)).rejects.toThrow(/unique/);
    expect(existing.sections.map((section) => section.crn)).toEqual(["10000", "10001"]);
  });

  it("rejects a repeated prefix page even when none of its rows are exact matches", async () => {
    const prefix = rows(500, { courseNumber: "1000A" });
    const { searches } = installBanner(({ offset }) => ({
      totalCount: 1001, data: offset === 1000 ? [row(1000)] : prefix,
    }));
    await expect(refreshCourse(term, course.subject, course.number)).rejects.toThrow(/unique/);
    expect(searches.map(({ offset }) => offset)).toEqual([0, 500]);
  });

  it("rejects a changing total even when each filtered page has the advertised length", async () => {
    installBanner(({ offset }) => offset === 0
      ? { totalCount: 501, data: rows(500) }
      : { totalCount: 502, data: [row(500), row(501)] });
    await expect(refreshCourse(term, course.subject, course.number)).rejects.toThrow(/count changed/);
  });

  it("fails the entire seat check if the session cannot be reset", async () => {
    const { searches } = installBanner(() => ({ totalCount: 1, data: [row(0)] }), 403);
    await expect(refreshWatched(term, [course, { ...course, number: "2000" }])).rejects.toThrow(/403/);
    expect(searches).toHaveLength(1);
  });
});
