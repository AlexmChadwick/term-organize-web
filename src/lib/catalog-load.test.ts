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
