import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { disableClosedAlerts, syncClosedAlerts } from "./push-client";

const watch = {
  termCode: "202710", crn: "12345", courseKey: { subject: "CS", number: "3000" },
  courseTitle: "Algorithms and Data", sectionLabel: "Lecture 01", addedAt: 1,
  lastSeatsRemaining: 0, lastWaitlistRemaining: 0, seatCapacity: 20, lastCheckedAt: 1,
  notifyOnWaitlist: true,
};
const endpoint = "https://push.example/one";
const subscription = {
  endpoint, toJSON: () => ({ endpoint }), unsubscribe: vi.fn(async () => true),
};
const getSubscription = vi.fn(async () => subscription);

beforeEach(() => {
  vi.stubGlobal("window", { PushManager: {} });
  vi.stubGlobal("navigator", {
    serviceWorker: {
      getRegistration: async () => ({ active: {}, pushManager: { getSubscription } }),
    },
  });
  vi.stubGlobal("localStorage", { getItem: () => String(Date.now() + 60_000), setItem: vi.fn() });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("orders edits and unsubscribe before asynchronous lookup and delivery", async () => {
  const sent: { revision: number; watchlist?: unknown[]; endpoint?: string }[] = [];
  let finish!: () => void;
  const blocked = new Promise<void>(resolve => { finish = resolve; });
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    if (sent.length === 1) await blocked;
    return Response.json({ watchlist: body.watchlist });
  }));
  const populated = syncClosedAlerts([watch], 15);
  const empty = syncClosedAlerts([], 15);
  const removed = disableClosedAlerts();
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(getSubscription).toHaveBeenCalledTimes(1);
  expect(subscription.unsubscribe).not.toHaveBeenCalled();
  finish();
  expect(await Promise.all([populated, empty, removed])).toEqual([[watch], [], undefined]);
  expect(sent).toMatchObject([
    { subscription: { endpoint }, watchlist: [watch] },
    { subscription: { endpoint }, watchlist: [] },
    { endpoint },
  ]);
  expect(sent[0]!.revision).toBeGreaterThan(Date.now());
  expect(sent[1]!.revision).toBeGreaterThan(sent[0]!.revision);
  expect(sent[2]!.revision).toBeGreaterThan(sent[1]!.revision);
});

it("continues after a rejected update and ignores invalid server state", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce(Response.json({ watchlist: [{ ...watch, crn: null }] }))
    .mockResolvedValueOnce(Response.json({ watchlist: [] })));
  expect(await syncClosedAlerts([watch], 15)).toBeNull();
  expect(await syncClosedAlerts([watch], 15)).toBeNull();
  expect(await syncClosedAlerts([], 15)).toEqual([]);
});
