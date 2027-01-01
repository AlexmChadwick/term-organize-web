import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { disableClosedAlerts, enableClosedAlerts, nextRevision, pendingRemoval, readPushState, retryUntilConfirmed, syncClosedAlerts } from "./push-client";
import { loadUserData, STORAGE_KEY } from "./user";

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
const getSubscription = vi.fn(async (): Promise<typeof subscription | null> => subscription);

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

it("persists a new enrollment's baseline before the next check", async () => {
  storage.set(STORAGE_KEY, JSON.stringify({ watchlist: [{ ...watch, checkGeneration: 2, checkVersion: 3 }] }));
  vi.stubGlobal("Notification", { permission: "granted" });
  const baseline = [{ ...watch, checkGeneration: 4, checkVersion: 1 }];
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json({ configured: true, publicKey: "test" }))
    .mockResolvedValueOnce(Response.json({ missing: true }, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ ok: true, watchlist: baseline })));
  expect(await enableClosedAlerts()).toBeNull();
  expect(loadUserData().watchlist).toEqual(baseline);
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
    return Response.json({ ok: true, watchlist: body.watchlist?.map((item: typeof watch) => ({ ...item, checkVersion: 1 })) });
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
  expect(await Promise.all([populated, empty, removed])).toEqual([[{ ...watch, checkVersion: 1 }], [], { browserRemoved: true, serverRemoved: true }]);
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
  expect(await readPushState()).toEqual({ status: "unavailable" });
  expect(await readPushState()).toEqual({ status: "unavailable" });
  expect(await readPushState()).toEqual({ status: "shared", snapshot });
  getSubscription.mockResolvedValueOnce(null);
  expect(await readPushState()).toEqual({ status: "local" });
  getSubscription.mockRejectedValueOnce(new Error("Worker unavailable"));
  expect(await readPushState()).toEqual({ status: "unavailable" });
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
  expect(await syncClosedAlerts(2)).toBe("inactive");
  expect(fetch).not.toHaveBeenCalled();
});

it("checks locally and skips watch sync without an enrollment when the worker is blocked", async () => {
  storage.set(STORAGE_KEY, JSON.stringify({ watchRevision: 1, watchlist: [watch] }));
  vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => undefined } });
  expect(await readPushState()).toEqual({ status: "local" });
  expect(await syncClosedAlerts(1)).toBe("inactive");
});

it.each([true, false])("defers if the worker disappears after enrollment was attempted (saved: %s)", async saved => {
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json({ configured: true, publicKey: "test" }))
    .mockResolvedValueOnce(Response.json({ missing: true }, { status: 404 }))
    .mockResolvedValueOnce(saved ? Response.json({ ok: true, watchlist: [] }) : new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ok: true })));
  expect(await enableClosedAlerts()).toBe(saved ? null : "Could not save the push subscription.");
  getSubscription.mockRejectedValueOnce(new Error("Blocked"));
  expect(await readPushState()).toEqual({ status: "unavailable" });
  expect(await disableClosedAlerts()).toEqual({ browserRemoved: true, serverRemoved: true });
  getSubscription.mockRejectedValueOnce(new Error("Blocked"));
  expect(await readPushState()).toEqual({ status: "local" });
});

it("reconciles while browser removal is unconfirmed and compares locally once it is gone", async () => {
  const snapshot = { revision: 1, watchlist: [], accepted: [] };
  storage.set("term-organize.pending-unsubscribe", endpoint);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(snapshot)));
  expect(await readPushState()).toEqual({ status: "shared", snapshot });
  getSubscription.mockRejectedValueOnce(new Error("Blocked"));
  expect(await readPushState()).toEqual({ status: "unavailable" });
  getSubscription.mockResolvedValueOnce(null);
  expect(await readPushState()).toEqual({ status: "local" });
  expect(pendingRemoval()).toBe(endpoint);
});

it.each([
  { browser: "reject", status: 503, browserRemoved: false, serverRemoved: false },
  { browser: "false", status: 200, browserRemoved: false, serverRemoved: true },
  { browser: "true", status: 409, browserRemoved: true, serverRemoved: false },
  { browser: "true", status: 503, browserRemoved: true, serverRemoved: false },
])("reports browser $browser and server $status separately", async ({ browser, status, browserRemoved, serverRemoved }) => {
  if (browser === "reject") subscription.unsubscribe.mockRejectedValueOnce(new Error("Blocked"));
  else subscription.unsubscribe.mockResolvedValueOnce(browser === "true");
  const fetch = vi.fn(async () => Response.json({ ok: true }, { status }));
  vi.stubGlobal("fetch", fetch);
  expect(await disableClosedAlerts()).toEqual({ browserRemoved, serverRemoved });
  expect(fetch).toHaveBeenCalledOnce();
  expect(pendingRemoval()).toBe(endpoint);
});

it("retries the saved endpoint without a browser subscription after a network failure", async () => {
  const fetch = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  expect(await disableClosedAlerts()).toEqual({ browserRemoved: true, serverRemoved: false });
  expect(pendingRemoval()).toBe(endpoint);
  getSubscription.mockResolvedValueOnce(null);
  expect(await disableClosedAlerts()).toEqual({ browserRemoved: true, serverRemoved: true });
  expect(subscription.unsubscribe).toHaveBeenCalledOnce();
  expect(JSON.parse(fetch.mock.calls[1]![1].body)).toMatchObject({ endpoint });
  expect(pendingRemoval()).toBeNull();
});

it("does not report removal when the browser lookup fails or the server does not confirm", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: false })));
  expect(await disableClosedAlerts()).toEqual({ browserRemoved: true, serverRemoved: false });
  getSubscription.mockRejectedValueOnce(new Error("Unknown"));
  expect(await disableClosedAlerts()).toEqual({ browserRemoved: false, serverRemoved: false });
  expect(pendingRemoval()).toBe(endpoint);
});

it("reports a successful lookup with no subscription apart from a failed lookup", async () => {
  storage.set("term-organize.push-enrollment", "confirmed");
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  getSubscription.mockResolvedValueOnce(null);
  expect(await disableClosedAlerts()).toEqual({ browserRemoved: true, serverRemoved: false, absent: true });
  expect(storage.has("term-organize.push-enrollment")).toBe(false);
  expect(pendingRemoval()).toBeNull();
  storage.set("term-organize.push-enrollment", "confirmed");
  getSubscription.mockRejectedValueOnce(new Error("Blocked"));
  expect(await disableClosedAlerts()).toEqual({ browserRemoved: false, serverRemoved: false });
  expect(storage.get("term-organize.push-enrollment")).toBe("confirmed");
  vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => undefined } });
  expect(await disableClosedAlerts()).toEqual({ browserRemoved: false, serverRemoved: false });
  expect(storage.get("term-organize.push-enrollment")).toBe("confirmed");
  expect(fetch).not.toHaveBeenCalled();
});

it("removes only the saved endpoint when the browser subscription has changed", async () => {
  const oldEndpoint = "https://push.example/old";
  storage.set("term-organize.pending-unsubscribe", oldEndpoint);
  storage.set("term-organize.push-enrollment", "confirmed");
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  expect(await disableClosedAlerts()).toEqual({ browserRemoved: false, serverRemoved: true, replaced: true });
  expect(subscription.unsubscribe).not.toHaveBeenCalled();
  expect(JSON.parse(fetch.mock.calls[0]![1].body).endpoint).toBe(oldEndpoint);
  expect(pendingRemoval()).toBeNull();
  expect(storage.get("term-organize.push-enrollment")).toBe("confirmed");
});

it("never enrolls a browser while explicit removal is pending", async () => {
  const fetch = vi.fn(async () => Response.json({}, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  await disableClosedAlerts();
  expect(pendingRemoval()).toBe(endpoint);
  expect(await enableClosedAlerts()).toContain("Finish removing");
  expect(fetch).toHaveBeenCalledOnce();
  expect(pendingRemoval()).toBe(endpoint);
});

it("caps membership retry delays and stops after confirmation", async () => {
  vi.useFakeTimers();
  try {
    const events = new EventTarget();
    vi.stubGlobal("window", Object.assign(events, { setTimeout, clearTimeout }));
    const times: number[] = [];
    const start = Date.now();
    retryUntilConfirmed(async () => {
      times.push(Date.now() - start);
      return times.length === 8;
    });
    await vi.advanceTimersByTimeAsync(300_000);
    events.dispatchEvent(new Event("online"));
    expect(times).toEqual([0, 2_000, 6_000, 14_000, 30_000, 62_000, 122_000, 182_000]);
  } finally {
    vi.useRealTimers();
  }
});

it("rereads the latest edit after lookup and recognizes an acknowledged removal after a lost response", async () => {
  storage.set(STORAGE_KEY, JSON.stringify({ watchRevision: 2, watchlist: [watch] }));
  const fetch = vi.fn(async () => {
    storage.set(STORAGE_KEY, JSON.stringify({ watchRevision: 3, watchlist: [], watchSyncPending: true }));
    return Response.json({ revision: 3, watchlist: [], accepted: [] });
  });
  vi.stubGlobal("fetch", fetch);
  expect(await syncClosedAlerts(2)).toBe("inactive");
  expect(await syncClosedAlerts(3)).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenCalledWith("/api/push/check", expect.anything());
});

it("does not treat a missing route as an absent subscription or a removal acknowledgment", async () => {
  storage.set(STORAGE_KEY, JSON.stringify({ watchRevision: 2, watchlist: [], watchSyncPending: true }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response("Not found", { status: 404 })));
  expect(await readPushState()).toEqual({ status: "unavailable" });
  expect(await syncClosedAlerts(2)).toBeNull();
});

it("requires the server to issue a baseline before reporting enrollment success", async () => {
  storage.set(STORAGE_KEY, JSON.stringify({ watchlist: [watch] }));
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json({ configured: true, publicKey: "test" }))
    .mockResolvedValueOnce(Response.json({ missing: true }, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ ok: true, watchlist: [watch] })));
  expect(await enableClosedAlerts()).toContain("Could not save");
  expect(loadUserData().watchlist).toEqual([watch]);
});
