import { describe, expect, it } from "vitest";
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
