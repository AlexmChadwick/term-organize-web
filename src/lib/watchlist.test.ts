import { afterEach, describe, expect, it, vi } from "vitest";
import { compareCurrentWatches, fetchWatchlist } from "./watch-refresh";
import { refreshWatched } from "./banner-server";
import { sectionsFromBanner } from "./banner";
import { compareWatchlist, newWatchItem, watchlistStatus } from "./watchlist";

const term = "202710";
const other = "202730";
const section = sectionsFromBanner([{
  subject: "CS", courseNumber: "3000", courseReferenceNumber: "12345",
  maximumEnrollment: 20, seatsAvailable: 2, waitCapacity: 5, waitCount: 5,
}], new Map())[0]!;
const watch = newWatchItem(section, term, 1);

describe("watchlist transitions", () => {
  it("alerts once for waitlist room and once when the queue clears", () => {
    expect(watch.lastSeatsRemaining).toBe(0);
    const queued = { ...section, waitlistCount: 4, waitlistRemaining: 1 };
    const live = { [term]: { "CS 3000": [queued] } };
    const room = compareWatchlist([watch], live, 2);
    expect(room.alerts).toMatchObject([{ kind: "waitlist", seatsRemaining: 0 }]);
    const repeat = compareWatchlist(room.items, live, 3);
    expect(repeat.alerts).toEqual([]);
    expect(repeat.items[0]?.lastNotifiedAt).toBe(2);
    const clear = { ...section, waitlistCount: 0, waitlistRemaining: 5 };
    const open = compareWatchlist(repeat.items, { [term]: { "CS 3000": [clear] } }, 4);
    expect(open.alerts).toMatchObject([{ kind: "seats", seatsRemaining: 2 }]);
    expect(open.items[0]?.lastNotifiedAt).toBe(4);
    expect(compareWatchlist(open.items, live, 5).items[0]?.lastSeatsRemaining).toBe(0);
  });

  it("prefers the seat alert when both open and handles unknown capacity", () => {
    const single = { ...section, waitlistCount: 0, waitlistRemaining: 5, seatCapacity: 0, seatsRemaining: 1 };
    const result = compareWatchlist([watch], { [term]: { "CS 3000": [single] } });
    expect(result.alerts).toMatchObject([{ kind: "seats", body: expect.stringMatching(/^1 seat in /) }]);
  });

  it("keeps missing status across failed checks and clears it only for a matching return", () => {
    const saved = { ...watch, lastSeatsRemaining: 2 };
    const gone = compareWatchlist([saved, { ...watch, termCode: other }], {
      [term]: { "CS 4000": [{ ...section, number: "4000" }] },
      [other]: { "CS 3000": [section] },
    }, 2);
    expect(gone.missingIDs).toEqual([term + "|12345"]);
    expect(gone.items.map(item => watchlistStatus(item))).toEqual(["missing", "full"]);
    expect(gone.items[0]).toMatchObject({ lastSeatsRemaining: 2, lastCheckedAt: 2 });
    const partial = compareWatchlist(gone.items, { [other]: {} }, 3);
    expect(partial.items[0]).toEqual(gone.items[0]);
    const back = compareWatchlist(partial.items, { [term]: { "CS 3000": [{ ...section, waitlistCount: 0 }] } }, 4);
    expect(back.items.map(item => watchlistStatus(item))).toEqual(["open", "missing"]);
    expect(back.alerts).toEqual([]);
  });
});

describe("watchlist refresh", () => {
  it("deduplicates courses per term and still checks later terms after a failure", async () => {
    const items = [watch, { ...watch, crn: "23456" }, { ...watch, termCode: other }];
    const load = vi.fn(async (termCode: string) => {
      if (termCode === term) throw new Error("Unavailable");
      return [{ ...section, waitlistCount: 0 }];
    });
    const { live, failedTerms } = await fetchWatchlist(items, load);
    expect(load).toHaveBeenCalledWith(term, [watch.courseKey]);
    expect(load).toHaveBeenCalledWith(other, [watch.courseKey]);
    expect(failedTerms).toEqual([term]);
    const result = compareWatchlist(items, live, 3);
    expect(result.items.slice(0, 2)).toEqual(items.slice(0, 2));
    expect(result.alerts).toMatchObject([{ termCode: other, kind: "seats" }]);
    expect(result.missingIDs).toEqual([]);
  });

  it("discards incomplete terms when a second batch fails", async () => {
    const items = Array.from({ length: 41 }, (_, i) => ({
      ...watch, crn: String(i), courseKey: { subject: "CS", number: String(3000 + i) },
    }));
    const sizes: number[] = [];
    const result = await fetchWatchlist(items, async (_, courses) => {
      sizes.push(courses.length);
      if (sizes.length === 2) throw new Error("Unavailable");
      return [section];
    });
    expect(sizes).toEqual([40, 1]);
    expect(result).toEqual({ live: {}, failedTerms: [term] });
  });

  it("does not revive removed watches or check new and replaced watches", () => {
    const removed = { ...watch, crn: "23456" };
    const current = [{ ...watch, addedAt: 2 }, { ...watch, crn: "34567" }];
    const result = compareCurrentWatches([watch, removed], current, {
      [term]: { "CS 3000": [{ ...section, waitlistCount: 0 }] },
    });
    expect(result.items).toEqual(current);
    expect(result.alerts).toEqual([]);
    expect(result.missingIDs).toEqual([]);
  });

  const row = {
    subject: "CS", courseNumber: "3000", courseReferenceNumber: "12345",
    seatsAvailable: 2, waitCount: 0, waitAvailable: 0,
  };
  function mockPage(page: unknown) {
    return vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("", { headers: { "Set-Cookie": "session=test" } }))
      .mockResolvedValueOnce(Response.json(page));
  }

  afterEach(() => vi.restoreAllMocks());

  it.each([
    { seatsAvailable: undefined },
    { seatsAvailable: null, crossListAvailable: null },
    { crossListAvailable: "0" },
    { waitCount: undefined },
    { waitAvailable: null },
    { waitAvailable: 0.5 },
  ])("preserves open seats across unknown raw availability %j", async invalid => {
    const baseline = [{ ...watch, lastSeatsRemaining: 2 }];
    mockPage({ totalCount: 1, data: [{ ...row, ...invalid }] });
    const failed = await fetchWatchlist(baseline, refreshWatched);
    expect(failed.failedTerms).toEqual([term]);
    const unchanged = compareWatchlist(baseline, failed.live, 2);
    expect(unchanged.items).toEqual(baseline);
    mockPage({ totalCount: 1, data: [row] });
    const back = await fetchWatchlist(unchanged.items, refreshWatched);
    expect(back.failedTerms).toEqual([]);
    expect(compareWatchlist(unchanged.items, back.live, 3).alerts).toEqual([]);
  });

  it.each([{ seatsAvailable: 0 }, { crossListAvailable: 0 }])("accepts a real zero and a cross-list reopening %j", async zero => {
    const baseline = [{ ...watch, lastSeatsRemaining: 2 }];
    mockPage({ totalCount: 1, data: [{ ...row, ...zero }] });
    const full = await fetchWatchlist(baseline, refreshWatched);
    const checked = compareWatchlist(baseline, full.live, 2);
    expect(checked.items[0]?.lastSeatsRemaining).toBe(0);
    mockPage({ totalCount: 1, data: [{ ...row, seatsAvailable: null, crossListAvailable: 2 }] });
    const back = await fetchWatchlist(checked.items, refreshWatched);
    expect(compareWatchlist(checked.items, back.live, 3).alerts).toMatchObject([{ kind: "seats" }]);
  });

  it.each([
    { success: false, totalCount: 0, data: [] },
    {},
    { success: true, data: [] },
    { totalCount: null, data: [] },
    { totalCount: "0", data: [] },
    { totalCount: -1, data: [] },
    { totalCount: 0.5, data: [row] },
    { totalCount: 1, data: [] },
    { totalCount: 0, data: [row] },
    { totalCount: 1, data: [{ subject: "CS", courseNumber: "3000" }] },
    { totalCount: 1, data: [{ ...row, courseReferenceNumber: 12345 }] },
    { totalCount: 1, data: [{ ...row, courseReferenceNumber: " " }] },
    { totalCount: 1, data: [{ ...row, subject: "MATH" }] },
    { totalCount: 1, data: [{ ...row, term: other }] },
    { totalCount: 2, data: [row, row] },
  ])(
    "treats an invalid Banner result as an unchecked term: %j", async page => {
      const fetch = mockPage(page);
      const result = await fetchWatchlist([watch], refreshWatched);
      expect(result).toEqual({ live: {}, failedTerms: [term] });
      expect(compareWatchlist([watch], result.live)).toMatchObject({ items: [watch], missingIDs: [], alerts: [] });
      expect(fetch).toHaveBeenCalledTimes(2);
    },
  );

  it("marks a watch missing for a confirmed empty search and clears it on return", async () => {
    mockPage({ success: true, totalCount: 0, data: [] });
    const empty = await fetchWatchlist([watch], refreshWatched);
    expect(empty.failedTerms).toEqual([]);
    const gone = compareWatchlist([watch], empty.live, 2);
    expect(gone.missingIDs).toEqual([term + "|12345"]);
    mockPage({ totalCount: 1, data: [row] });
    const back = await fetchWatchlist([watch], refreshWatched);
    expect(compareWatchlist(gone.items, back.live, 3).items[0]?.missing).toBe(false);
  });

  it("rejects unusable sections in the browser response before comparison", async () => {
    const result = await fetchWatchlist([watch], async () => [{ ...section, crn: "" }]);
    expect(result).toEqual({ live: {}, failedTerms: [term] });
  });
});
