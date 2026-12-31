import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import webpush from "web-push";
import { sectionsFromBanner } from "@/lib/banner";
import { refreshWatched } from "@/lib/banner-server";
import { sendDuePushes } from "@/lib/push-sender";
import { loadPushSubscriptions } from "@/lib/push-store";
import { compareCurrentWatches } from "@/lib/watch-refresh";
import { deliverOpenings } from "@/lib/watch-foreground";
import { STORAGE_KEY } from "@/lib/user";
import { newWatchItem } from "@/lib/watchlist";
import { POST as check } from "./check/route";
import { POST as subscribe } from "./subscribe/route";
import { POST as unsubscribe } from "./unsubscribe/route";

vi.mock("server-only", () => ({}));
vi.mock("web-push", () => ({
  default: { setVapidDetails: vi.fn(), sendNotification: vi.fn(async () => ({ statusCode: 201 })) },
}));
vi.mock("@/lib/banner-server", () => ({ refreshWatched: vi.fn() }));
vi.mock("@/lib/push-sender", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/push-sender")>(),
  ensurePushSender: vi.fn(),
}));

const subscription = { endpoint: "https://push.example/one", keys: { auth: "a", p256dh: "p" } };
const term = "202710";
const closed = sectionsFromBanner([{
  courseReferenceNumber: "12345", subject: "CS", courseNumber: "3000",
  maximumEnrollment: 20, seatsAvailable: 0, sequenceNumber: "01",
}])[0]!;
const open = { ...closed, seatsRemaining: 1 };
const watch = newWatchItem(closed, term, 1);
let dir: string;

function request(body: unknown) {
  return new Request("http://localhost/api/push", { method: "POST", body: JSON.stringify(body) });
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "push-routes-"));
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  vi.stubEnv("VAPID_PUBLIC_KEY", "test");
  vi.stubEnv("VAPID_PRIVATE_KEY", "test");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

it.each([1_050_000, 930_000])("orders checks independently of browser time %i and alerts on reopen", async browserTime => {
  const local = [newWatchItem(closed, term, browserTime)];
  const first = await subscribe(request({ subscription, baseRevision: 0, watchlist: local, revision: 1 }));
  expect(first.status).toBe(200);
  const original = await first.json();
  expect(original.watchlist[0].checkVersion).toBe(1);
  vi.mocked(refreshWatched).mockResolvedValueOnce([open]);
  expect(await sendDuePushes(1_000_000)).toBe(1);
  expect(webpush.sendNotification).toHaveBeenCalledExactlyOnceWith(subscription, expect.stringContaining("/section/202710/12345"), expect.any(Object));

  const sync = await check(request({ subscription, checks: original.watchlist }));
  const body = await sync.json();
  expect(body).toMatchObject({ accepted: [], watchlist: [{ checkVersion: 3, lastNotifiedAt: 1_000_000, lastSeatsRemaining: 1 }] });
  expect(body).not.toHaveProperty("keys");
  const available = { [term]: { "CS 3000": [open] } };
  const unchanged = compareCurrentWatches(local, local, available, body.watchlist);
  expect(unchanged.alerts).toEqual([]);
  expect(unchanged.items[0]?.lastNotifiedAt).toBe(1_000_000);
  const full = compareCurrentWatches(unchanged.items, unchanged.items, { [term]: { "CS 3000": [closed] } }, body.watchlist);
  expect(full.alerts).toEqual([]);
  const saved = await (await check(request({ subscription, checks: full.items }))).json();
  expect(saved).toMatchObject({ accepted: [term + "|12345"], watchlist: [{ checkVersion: 4, lastSeatsRemaining: 0 }] });
  const reopened = compareCurrentWatches(full.items, full.items, available, saved.watchlist);
  expect(reopened.alerts).toMatchObject([{ kind: "seats", crn: "12345" }]);
});

it("rejects stale revisions across both routes and keeps the subscription cap", async () => {
  const watchlist = Array.from({ length: 41 }, (_, i) => ({ ...watch, crn: String(10000 + i) }));
  const sync = (revision: unknown) => subscribe(request({ subscription, baseRevision: 0, watchlist, revision }));
  expect((await sync(1)).status).toBe(200);
  expect((await loadPushSubscriptions())[0]?.watchlist).toHaveLength(40);
  expect((await sync("2")).status).toBe(400);
  expect((await subscribe(request({ subscription, baseRevision: 0, revision: 2, watchlist: [null] }))).status).toBe(400);
  expect((await subscribe(request({ subscription, baseRevision: 1, revision: 3, watchlist: [] }))).status).toBe(200);
  expect((await sync(2)).status).toBe(409);
  expect((await loadPushSubscriptions())[0]?.watchlist).toEqual([]);
  expect((await unsubscribe(request({ endpoint: subscription.endpoint, revision: 2 }))).status).toBe(409);
  expect((await unsubscribe(request({ endpoint: subscription.endpoint, revision: 5 }))).status).toBe(200);
  expect((await sync(4)).status).toBe(409);
  expect(await loadPushSubscriptions()).toEqual([]);
});

it.each([404, 410])("keeps only a fingerprint and revision after provider %i until re-enrollment", async statusCode => {
  const enroll = (revision: number) => subscribe(request({ subscription, baseRevision: 0, revision, watchlist: [watch] }));
  const store = () => JSON.parse(readFileSync(path.join(dir, "data/built/push-subscriptions.json"), "utf8"));
  expect((await enroll(1)).status).toBe(200);
  vi.mocked(refreshWatched).mockResolvedValueOnce([open]);
  vi.mocked(webpush.sendNotification).mockRejectedValueOnce({ statusCode });
  expect(await sendDuePushes(1_000_000)).toBe(0);
  const fingerprint = createHash("sha256").update(subscription.endpoint).digest("hex");
  expect(store()).toEqual({ subscriptions: [], removed: { [fingerprint]: 1 } });
  expect((await enroll(1)).status).toBe(409);
  expect((await enroll(2)).status).toBe(200);
  expect(store().removed).toEqual({});
});

it("only accepts checks for a known subscription and observed watch creation", async () => {
  const initial = await subscribe(request({ subscription, baseRevision: 0, watchlist: [{ ...watch, checkVersion: 99 }], revision: 1 }));
  expect((await initial.json()).watchlist[0].checkVersion).toBe(1);
  expect((await check(request({ subscription, checks: [watch] }))).status).toBe(400);
  const missing = await check(request({ subscription: { ...subscription, keys: { ...subscription.keys, auth: "other" } } }));
  expect(missing.status).toBe(404);
  expect(await missing.json()).toMatchObject({ missing: true });
  const checks = [{ ...watch, checkVersion: 1, addedAt: 2, lastSeatsRemaining: 5 }];
  const stale = await check(request({ subscription, checks }));
  expect(await stale.json()).toMatchObject({ accepted: [], watchlist: [{ lastSeatsRemaining: 0, checkVersion: 1 }] });
});

it("uses the current subscription's version after resubscribing with an existing local watch", async () => {
  const local = [{ ...watch, checkVersion: 12 }];
  const initial = await subscribe(request({ subscription, baseRevision: 0, watchlist: local, revision: 1 }));
  const baseline = (await initial.json()).watchlist;
  const result = compareCurrentWatches(local, local, { [term]: { "CS 3000": [open] } }, baseline);
  const saved = await check(request({ subscription, checks: result.items }));
  expect(await saved.json()).toMatchObject({ accepted: [term + "|12345"], watchlist: [{ checkVersion: 2 }] });
});

it("rejects obsolete edits even under fresh revisions and never adds watches during a check", async () => {
  const edit = (baseRevision: number, revision: number, watchlist: typeof watch[]) =>
    subscribe(request({ subscription, baseRevision, revision, watchlist }));
  const first = await edit(0, 1, [watch]);
  const checks = (await first.json()).watchlist;
  expect((await edit(1, 2, [])).status).toBe(200);
  expect((await edit(1, 3, [watch])).status).toBe(409);
  expect((await subscribe(request({ subscription, revision: 3, watchlist: [watch] }))).status).toBe(400);
  const late = await check(request({ subscription, checks }));
  expect(await late.json()).toEqual({ revision: 2, watchlist: [], accepted: [] });
  expect((await loadPushSubscriptions())[0]?.watchlist).toEqual([]);
});

async function failedDelivery(section = open) {
  await subscribe(request({ subscription, baseRevision: 0, watchlist: [watch], revision: 1 }));
  vi.mocked(refreshWatched).mockResolvedValueOnce([section]);
  vi.mocked(webpush.sendNotification).mockRejectedValueOnce({ statusCode: 503 });
  expect(await sendDuePushes(1_000_000)).toBe(0);
  const state = await (await check(request({ subscription }))).json();
  expect(state.watchlist[0]).not.toHaveProperty("lastNotifiedAt");
  return state.watchlist;
}

it.each([
  { kind: "seats", section: open },
  { kind: "waitlist", section: { ...closed, waitlistRemaining: 2 } },
])("retries a failed $kind push only until the provider accepts it", async ({ kind, section }) => {
  const pending = await failedDelivery(section);
  expect(pending[0]).toMatchObject({ pendingDelivery: kind, lastSeatsRemaining: section.seatsRemaining });
  vi.mocked(refreshWatched).mockResolvedValueOnce([section]).mockResolvedValueOnce([section]);
  expect(await sendDuePushes(2_000_000)).toBe(1);
  const delivered = (await loadPushSubscriptions())[0]!.watchlist[0]!;
  expect(delivered.lastNotifiedAt).toBe(2_000_000);
  expect(delivered.pendingDelivery).toBeUndefined();
  expect(await sendDuePushes(3_000_000)).toBe(0);
  expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
});

it("allows a foreground alert after a failed push, without a later background duplicate", async () => {
  const pending = await failedDelivery();
  const foreground = compareCurrentWatches([watch], [watch], { [term]: { "CS 3000": [open] } }, pending);
  expect(foreground.alerts).toMatchObject([{ kind: "seats" }]);
  const id = term + "|12345";
  const saved = await (await check(request({ subscription, checks: foreground.items }))).json();
  expect(saved).toMatchObject({ accepted: [id], watchlist: [{ pendingDelivery: "seats" }] });
  expect(saved.watchlist[0]).not.toHaveProperty("lastNotifiedAt");
  expect(saved.tokens[id]).toBeTruthy();
  const competing = await (await check(request({ subscription, checks: saved.watchlist }))).json();
  expect(competing.accepted).toEqual([]);
  expect(competing).not.toHaveProperty("tokens");
  const receipts = [{ id, token: saved.tokens[id], delivered: true }];
  const ack = await (await check(request({ subscription, receipts }))).json();
  expect(ack.accepted).toEqual([id]);
  expect(ack.watchlist[0]).not.toHaveProperty("pendingDelivery");
  expect(ack.watchlist[0].lastNotifiedAt).toBeGreaterThan(0);
  expect((await (await check(request({ subscription, receipts }))).json()).accepted).toEqual([]);
  vi.mocked(refreshWatched).mockResolvedValueOnce([open]);
  expect(await sendDuePushes(2_000_000)).toBe(0);
});

it.each(["released", "expired"])("retries a failed push after a foreground claim is %s", async outcome => {
  const pending = await failedDelivery();
  const id = term + "|12345";
  const foreground = compareCurrentWatches([watch], [watch], { [term]: { "CS 3000": [open] } }, pending);
  const saved = await (await check(request({ subscription, checks: foreground.items }))).json();
  const receipt = { id, token: saved.tokens[id], delivered: false };
  expect((await check(request({ subscription, receipts: [{ ...receipt, delivered: "yes" }] }))).status).toBe(400);
  const wrong = await check(request({ subscription, receipts: [{ ...receipt, token: "0".repeat(36), delivered: true }] }));
  expect((await wrong.json()).accepted).toEqual([]);
  vi.mocked(refreshWatched).mockResolvedValueOnce([open]).mockResolvedValueOnce([open]);
  expect(await sendDuePushes(2_000_000)).toBe(0);
  if (outcome === "released") {
    const release = await check(request({ subscription, receipts: [receipt] }));
    expect((await release.json()).accepted).toEqual([id]);
  } else {
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);
  }
  const item = (await loadPushSubscriptions())[0]!.watchlist[0]!;
  expect(item.pendingDelivery).toBe("seats");
  expect(item.lastNotifiedAt).toBeUndefined();
  expect(await sendDuePushes(3_000_000)).toBe(1);
  expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
  const late = await check(request({ subscription, receipts: [{ ...receipt, delivered: true }] }));
  expect((await late.json()).accepted).toEqual([]);
});

it("preserves a provider 503 through worker rejection off the watchlist and the next provider send", async () => {
  const pending = await failedDelivery();
  const foreground = compareCurrentWatches([watch], [watch], { [term]: { "CS 3000": [open] } }, pending);
  const saved = await (await check(request({ subscription, checks: foreground.items }))).json();
  const showNotification = vi.fn().mockRejectedValue(new Error("Display failed"));
  const registration = { active: {}, showNotification, pushManager: {
    getSubscription: async () => ({ toJSON: () => subscription }),
  } };
  vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => registration } });
  vi.stubGlobal("window", { PushManager: {} });
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.stubGlobal("localStorage", { getItem: (key: string) => key === STORAGE_KEY
    ? JSON.stringify({ preferences: { notificationsEnabled: true }, watchlist: saved.watchlist }) : null });
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => check(new Request("http://localhost/api/push/check", init)));
  const apply = await deliverOpenings([{
    alert: foreground.alerts[0], check: saved.watchlist[0], token: saved.tokens[term + "|12345"],
  }], () => false);
  expect(showNotification).toHaveBeenCalledOnce();
  expect(apply(saved.watchlist)).toEqual(saved.watchlist);
  const [record] = await loadPushSubscriptions();
  expect(record.watchlist[0].pendingDelivery).toBe("seats");
  expect(record.watchlist[0].lastNotifiedAt).toBeUndefined();
  vi.mocked(refreshWatched).mockResolvedValueOnce([open]);
  expect(await sendDuePushes(2_000_000)).toBe(1);
  expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
});

it("keeps pending delivery across a failed read, cancels on closure and alerts on reopening", async () => {
  const pending = await failedDelivery();
  vi.mocked(refreshWatched).mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce([closed]).mockResolvedValueOnce([open]);
  expect(await sendDuePushes(2_000_000)).toBe(0);
  expect((await loadPushSubscriptions())[0]!.watchlist).toEqual(pending);
  expect(await sendDuePushes(3_000_000)).toBe(0);
  expect((await loadPushSubscriptions())[0]!.watchlist[0]!.pendingDelivery).toBeUndefined();
  expect(await sendDuePushes(4_000_000)).toBe(1);
  expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
});

it("lets only one sender claim an opening while delivery is in flight", async () => {
  await subscribe(request({ subscription, baseRevision: 0, watchlist: [watch], revision: 1 }));
  let finish!: () => void;
  const blocked = new Promise<void>(resolve => { finish = resolve; });
  vi.mocked(refreshWatched).mockResolvedValueOnce([open]);
  vi.mocked(webpush.sendNotification).mockImplementationOnce(async () => {
    await blocked;
    return { statusCode: 201, body: "", headers: {} };
  });
  const first = sendDuePushes(1_000_000);
  await vi.waitFor(() => expect(webpush.sendNotification).toHaveBeenCalledOnce());
  const pending = (await loadPushSubscriptions())[0]!.watchlist;
  expect(pending[0]?.pendingDelivery).toBe("seats");
  expect(pending[0]?.lastNotifiedAt).toBeUndefined();
  expect(await sendDuePushes(2_000_000)).toBe(0);
  const concurrent = await check(request({ subscription, checks: pending }));
  expect((await concurrent.json()).accepted).toEqual([]);
  finish();
  expect(await first).toBe(1);
  expect(webpush.sendNotification).toHaveBeenCalledOnce();
});

it.each(["removed", "replaced", "unsubscribed"])("skips a second opening %s while the first send is blocked", async change => {
  const second = { ...watch, crn: "23456" };
  await subscribe(request({ subscription, baseRevision: 0, watchlist: [watch, second], revision: 1 }));
  vi.mocked(refreshWatched).mockResolvedValueOnce([open, { ...open, crn: second.crn }]);
  let finish!: () => void;
  const blocked = new Promise<void>(resolve => { finish = resolve; });
  vi.mocked(webpush.sendNotification).mockImplementationOnce(async () => {
    await blocked;
    return { statusCode: 201, body: "", headers: {} };
  });
  const sending = sendDuePushes(1_000_000);
  await vi.waitFor(() => expect(webpush.sendNotification).toHaveBeenCalledOnce());
  const watchlist = change === "removed" ? [watch] : [watch, { ...second, addedAt: 2 }];
  const edit = change === "unsubscribed"
    ? await unsubscribe(request({ endpoint: subscription.endpoint, revision: 2 }))
    : await subscribe(request({ subscription, baseRevision: 1, watchlist, revision: 2 }));
  finish();
  expect(edit.status).toBe(200);
  expect(await sending).toBe(1);
  expect(webpush.sendNotification).toHaveBeenCalledExactlyOnceWith(subscription, expect.stringContaining("/section/202710/12345"), expect.any(Object));
});

it("rejects a previous enrollment's version 3 and reconciles equal counters after a successful push", async () => {
  const enroll = (revision: number, watchlist: typeof watch[]) =>
    subscribe(request({ subscription, baseRevision: 0, revision, watchlist })).then(res => res.json());
  let old = await enroll(1, [watch]);
  for (let i = 0; i < 2; i++) {
    old = await (await check(request({ subscription, checks: old.watchlist }))).json();
  }
  expect(old.watchlist[0]).toMatchObject({ checkVersion: 3, lastSeatsRemaining: 0 });
  await unsubscribe(request({ endpoint: subscription.endpoint, revision: 2 }));
  const fresh = await enroll(3, old.watchlist);
  expect(fresh.watchlist[0].checkVersion).toBe(1);
  vi.mocked(refreshWatched).mockResolvedValueOnce([open]);
  expect(await sendDuePushes(1_000_000)).toBe(1);
  const snapshot = await (await check(request({ subscription }))).json();
  expect(snapshot.watchlist[0]).toMatchObject({ checkVersion: 3, lastSeatsRemaining: 1 });
  const live = { [term]: { "CS 3000": [open] } };
  expect(compareCurrentWatches(old.watchlist, old.watchlist, live, snapshot.watchlist).alerts).toEqual([]);
  const stale = await (await check(request({ subscription, checks: old.watchlist }))).json();
  expect(stale.accepted).toEqual([]);
  expect(stale.watchlist).toEqual(snapshot.watchlist);
  expect(fresh.watchlist[0].checkGeneration).not.toBe(old.watchlist[0].checkGeneration);
  const inconsistent = [{ ...snapshot.watchlist[0], lastSeatsRemaining: 0 }];
  expect(compareCurrentWatches(inconsistent, inconsistent, live, snapshot.watchlist).alerts).toEqual([]);
});
