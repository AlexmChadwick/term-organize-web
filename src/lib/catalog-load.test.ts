import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeCatalog } from "./banner";
import { fetchCatalog, loadCatalogForTerm } from "./catalog-load";
import { idbGetCatalog, idbSetCatalog } from "./idb";

vi.mock("./idb", () => ({ idbGetCatalog: vi.fn(), idbSetCatalog: vi.fn() }));

const term = "202735";
const other = "202730";

function catalog(code = term, complete = true, now = 2) {
  const value = mergeCatalog({
    term: { code, bannerDescription: code }, now,
    fresh: [{ subject: "ITC", courseNumber: "1000", courseReferenceNumber: "10001", creditHours: 0 }],
  });
  value.courses[0]!.detailsLoaded = complete;
  value.sections[0]!.restrictions = [];
  return value;
}

function callbacks(rebuild = false) {
  const controller = new AbortController();
  return { controller, signal: controller.signal, rebuild, onBuilding: vi.fn(), onCatalog: vi.fn(), onDetail: vi.fn() };
}

beforeEach(() => {
  vi.mocked(idbGetCatalog).mockResolvedValue(null);
  vi.mocked(idbSetCatalog).mockResolvedValue(undefined);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("term catalog loading", () => {
  it.each([true, false])("rejects a different term from the server before use or persistence (rebuild %s)", async (rebuild) => {
    const events = callbacks(rebuild);
    vi.stubGlobal("fetch", async () => Response.json(catalog(other)));
    await expect(loadCatalogForTerm(term, events)).rejects.toThrow(/requested term/);
    expect(events.onCatalog).not.toHaveBeenCalled();
    expect(idbSetCatalog).not.toHaveBeenCalled();
  });

  it("keeps a newer cached catalog even if the server would request a detail pass", async () => {
    const cached = catalog(term, true, 4);
    vi.mocked(idbGetCatalog).mockResolvedValue(cached);
    const fetcher = vi.fn(async () => Response.json(catalog(term, false, 1)));
    vi.stubGlobal("fetch", fetcher);
    const events = callbacks();
    await loadCatalogForTerm(term, events);
    expect(events.onCatalog).toHaveBeenCalledExactlyOnceWith(cached);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(idbSetCatalog).not.toHaveBeenCalled();
  });

  it.each(["older", "404", "503", "network"])("resumes unfinished cached details after a stale or failed GET (%s)", async (result) => {
    const cached = catalog(term, false, 4);
    vi.mocked(idbGetCatalog).mockResolvedValue(cached);
    const complete = catalog(term, true, 4);
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith("/details")) return Response.json({ catalog: complete, remaining: 0 });
      if (result === "network") throw new Error("offline");
      if (result === "older") return Response.json(catalog(term, true, 1));
      return new Response(null, { status: Number(result) });
    });
    vi.stubGlobal("fetch", fetcher);
    const events = callbacks();
    await loadCatalogForTerm(term, events);
    expect(events.onBuilding).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenLastCalledWith("/api/catalog/202735/details", { method: "POST", signal: events.signal });
    expect(events.onCatalog.mock.calls).toEqual([[cached], [complete]]);
    expect(idbSetCatalog).toHaveBeenCalledExactlyOnceWith(term, complete);
    expect(events.onDetail).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("resumes unknown restrictions when the HTTP copy has fewer known restrictions at the same timestamp", async () => {
    const complete = catalog();
    complete.sections.push({ ...complete.sections[0]!, crn: "10002" });
    const cached = structuredClone(complete);
    cached.sections[1]!.restrictions = null;
    const stale = structuredClone(cached);
    stale.sections[0]!.restrictions = null;
    vi.mocked(idbGetCatalog).mockResolvedValue(cached);
    vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/details") ? { catalog: complete, remaining: 0 } : stale));
    const events = callbacks();
    await loadCatalogForTerm(term, events);
    expect(events.onCatalog.mock.calls).toEqual([[cached], [complete]]);
    expect(idbSetCatalog).toHaveBeenCalledExactlyOnceWith(term, complete);
  });

  it("clears progress without replacing the visible catalog when a later detail pass is older", async () => {
    const cached = catalog(term, false);
    cached.sections[0]!.restrictions = null;
    const partial = catalog(term, true);
    partial.sections[0]!.restrictions = null;
    vi.mocked(idbGetCatalog).mockResolvedValue(cached);
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json(cached))
      .mockResolvedValueOnce(Response.json({ catalog: partial, remaining: 1 }))
      .mockResolvedValueOnce(Response.json({ catalog: cached, remaining: 2 })));
    const events = callbacks();
    await loadCatalogForTerm(term, events);
    expect(events.onDetail.mock.calls).toEqual([[expect.stringContaining("1 left")], [null]]);
    expect(events.onCatalog.mock.calls).toEqual([[cached], [partial]]);
    expect(idbSetCatalog).toHaveBeenCalledExactlyOnceWith(term, partial);
  });

  it("keeps more known restrictions when a shorter detail snapshot has just as few pending reads", async () => {
    const shorter = catalog(term, false);
    const cached = structuredClone(shorter);
    cached.sections.push({ ...cached.sections[0]!, crn: "10002" });
    vi.mocked(idbGetCatalog).mockResolvedValue(cached);
    vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/details")
      ? { catalog: shorter, remaining: 0, filled: 0 } : shorter));
    const events = callbacks();
    await loadCatalogForTerm(term, events);
    expect(events.onCatalog).toHaveBeenCalledExactlyOnceWith(cached);
    expect(idbSetCatalog).not.toHaveBeenCalled();
  });

  it("finishes 25 restrictions across three productive passes with 1, 1 and 0 courses remaining", async () => {
    const termCatalog = catalog();
    termCatalog.sections = Array.from({ length: 25 }, (_, i) => ({
      ...termCatalog.sections[0]!, crn: String(10001 + i), restrictions: null,
    }));
    const remaining = [1, 1, 0];
    let pass = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (!url.endsWith("/details")) return Response.json(termCatalog);
      for (const section of termCatalog.sections.slice(pass * 12, (pass + 1) * 12)) section.restrictions = [];
      return Response.json({ catalog: termCatalog, filled: 1, remaining: remaining[pass++] });
    });
    const events = callbacks();
    await loadCatalogForTerm(term, events);
    expect(pass).toBe(3);
    expect(events.onDetail.mock.calls).toEqual([[expect.stringContaining("1 left")], [expect.stringContaining("1 left")], [null]]);
    expect(vi.mocked(idbSetCatalog).mock.calls.map(([, value]) => value.sections.filter((s) => s.restrictions != null).length))
      .toEqual([0, 12, 24, 25]);
  });

  it("stops and reports a stalled fill instead of polling indefinitely", async () => {
    const pending = catalog(term, false);
    const fetcher = vi.fn(async (url: string) => Response.json(url.endsWith("/details")
      ? { catalog: pending, filled: 0, remaining: 1 } : pending));
    vi.stubGlobal("fetch", fetcher);
    const events = callbacks();
    await loadCatalogForTerm(term, events);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(events.onDetail).toHaveBeenLastCalledWith(expect.stringContaining("could not be read"));
  });

  it("installs completed CPS restrictions even when section timestamps and course detail counts tie", async () => {
    const cached = catalog();
    cached.sections[0]!.restrictions = null;
    vi.mocked(idbGetCatalog).mockResolvedValue(cached);
    const remote = catalog();
    remote.sections[0]!.restrictions = [{ kind: "must", category: "Levels", values: ["CPS - Undergraduate Semester (UC)"] }];
    vi.stubGlobal("fetch", async () => Response.json(remote));
    const events = callbacks();
    await loadCatalogForTerm(term, events);
    expect(events.onCatalog).toHaveBeenCalledTimes(2);
    expect(events.onCatalog).toHaveBeenLastCalledWith(remote);
    expect(idbSetCatalog).toHaveBeenCalledExactlyOnceWith(term, remote);
  });

  it("distinguishes a missing snapshot from an unavailable one and normalizes the build and detail pass", async () => {
    const events = callbacks();
    const first = catalog(term, false);
    const last = catalog();
    for (const result of [first, last]) {
      result.sections[0]!.meetings.push({ kind: "Class", days: -1, room: "ROOM" });
    }
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(Response.json({ remaining: 0, catalog: last }));
    vi.stubGlobal("fetch", fetcher);
    await expect(fetchCatalog(term)).rejects.toThrow(/did not load/);
    await loadCatalogForTerm(term, events);
    expect(events.onBuilding).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls.slice(2).map(([url, init]) => [url, init.method])).toEqual([
      ["/api/catalog/202735", "POST"], ["/api/catalog/202735/details", "POST"],
    ]);
    expect(events.onCatalog).toHaveBeenCalledTimes(2);
    expect(idbSetCatalog).toHaveBeenCalledTimes(2);
    for (const [code, written] of vi.mocked(idbSetCatalog).mock.calls) {
      expect(code).toBe(term);
      expect(written.sections[0]).toMatchObject({ creditHours: 0, meetings: [{ days: 0, room: null }] });
    }
  });

  it.each(["rebuild", "details"])("ignores a late %s response after switching terms, even if fetch ignores abort", async (stage) => {
    const events = callbacks(true);
    let release!: (response: Response) => void;
    const delayed = new Promise<Response>((resolve) => { release = resolve; });
    let requestStarted!: () => void;
    const started = new Promise<void>((resolve) => { requestStarted = resolve; });
    vi.stubGlobal("fetch", (url: string) => {
      if (url.endsWith(other)) return Response.json(catalog(other));
      if (stage === "details" && !url.endsWith("/details")) return Response.json(catalog(term, false));
      requestStarted();
      return delayed;
    });
    const pending = loadCatalogForTerm(term, events);
    await started;
    events.controller.abort();
    const next = callbacks();
    await loadCatalogForTerm(other, next);
    const callsBefore = events.onCatalog.mock.calls.length;
    release(Response.json(stage === "rebuild" ? catalog() : { catalog: catalog(), remaining: 0 }));
    await pending;
    expect(events.onCatalog).toHaveBeenCalledTimes(callsBefore);
    expect(events.onDetail).not.toHaveBeenCalled();
    expect(next.onCatalog).toHaveBeenCalledTimes(1);
    expect(vi.mocked(idbSetCatalog).mock.calls.at(-1)?.[0]).toBe(other);
  });

  it.each(["wrong term", "network", "older"])("preserves the visible snapshot on a failed detail response (%s)", async (failure) => {
    const events = callbacks(true);
    vi.stubGlobal("fetch", async (url: string) => {
      if (!url.endsWith("/details")) return Response.json(catalog(term, false));
      if (failure === "network") throw new Error("offline");
      return Response.json({ catalog: catalog(failure === "wrong term" ? other : term, true, 1), remaining: 0 });
    });
    await loadCatalogForTerm(term, events);
    expect(events.onCatalog).toHaveBeenCalledTimes(1);
    expect(idbSetCatalog).toHaveBeenCalledTimes(1);
    if (failure !== "older") expect(events.onDetail).toHaveBeenCalledWith(expect.stringContaining("Could not load"));
  });
});
