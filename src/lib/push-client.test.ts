import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkClosedAlerts, disableClosedAlerts, nextRevision, syncClosedAlerts } from "./push-client";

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

let storage: Map<string, string>;
beforeEach(() => {
  storage = new Map([["term-organize.push-revision", String(Date.now() + 60_000)]]);
  vi.stubGlobal("window", { PushManager: {} });
  vi.stubGlobal("navigator", {
    serviceWorker: {
      getRegistration: async () => ({ active: {}, pushManager: { getSubscription } }),
    },
  });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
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
    if (_url === "/api/push/check") {
      return Response.json({ revision: sent.at(-1)?.revision ?? 1, watchlist: [], accepted: [] });
    }
    sent.push(body);
    if (sent.length === 1) await blocked;
    return Response.json({ watchlist: body.watchlist });
  }));
  const first = nextRevision();
  storage.set("term-organize.user.v1", JSON.stringify({ watchRevision: first, watchlist: [watch] }));
  const populated = syncClosedAlerts(first);
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  const second = nextRevision();
  storage.set("term-organize.user.v1", JSON.stringify({ watchRevision: second, watchlist: [] }));
  const empty = syncClosedAlerts(second);
  const removed = disableClosedAlerts();
  expect(getSubscription).toHaveBeenCalledTimes(1);
  expect(subscription.unsubscribe).not.toHaveBeenCalled();
  finish();
  expect(await Promise.all([populated, empty, removed])).toEqual([[watch], [], undefined]);
  expect(sent).toMatchObject([
    { subscription: { endpoint }, watchlist: [watch], baseRevision: 1 },
    { subscription: { endpoint }, watchlist: [], baseRevision: first },
    { endpoint },
  ]);
  expect(sent[0]!.revision).toBeGreaterThan(Date.now());
  expect(sent[1]!.revision).toBeGreaterThan(sent[0]!.revision);
  expect(sent[2]!.revision).toBeGreaterThan(sent[1]!.revision);
});

it("checks without assigning edit revisions and rejects invalid server state", async () => {
  const snapshot = { revision: 1, watchlist: [], accepted: [] };
  const fetch = vi.fn()
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce(Response.json({ ...snapshot, watchlist: [{ ...watch, crn: null }] }))
    .mockResolvedValueOnce(Response.json(snapshot));
  vi.stubGlobal("fetch", fetch);
  const before = storage.get("term-organize.push-revision");
  expect(await checkClosedAlerts()).toBeNull();
  expect(await checkClosedAlerts()).toBeNull();
  expect(await checkClosedAlerts()).toEqual(snapshot);
  expect(storage.get("term-organize.push-revision")).toBe(before);
  for (const [url, init] of fetch.mock.calls) {
    expect(url).toBe("/api/push/check");
    expect(JSON.parse(init.body)).toEqual({ subscription: { endpoint } });
  }
});

it("discards a queued membership edit superseded in another tab", async () => {
  const fetch = vi.fn(async () => Response.json({ revision: 1, watchlist: [], accepted: [] }));
  vi.stubGlobal("fetch", fetch);
  storage.set("term-organize.user.v1", JSON.stringify({ watchRevision: 3, watchlist: [] }));
  expect(await syncClosedAlerts(2)).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith("/api/push/check", expect.anything());
});
