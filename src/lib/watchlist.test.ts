import { describe, expect, it, vi } from "vitest";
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

  it.each([{ success: false, data: [] }, {}, { totalCount: 1, data: [] }])(
    "treats an invalid Banner result as an unchecked term: %j", async page => {
      const fetch = vi.spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(new Response("", { headers: { "Set-Cookie": "session=test" } }))
        .mockResolvedValueOnce(Response.json(page));
      try {
        expect(await fetchWatchlist([watch], refreshWatched)).toEqual({ live: {}, failedTerms: [term] });
        expect(fetch).toHaveBeenCalledTimes(2);
      } finally {
        fetch.mockRestore();
      }
    },
  );
});
