import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadPushSubscriptions, removePushSubscription, savePushCheck, upsertPushSubscription } from "./push-store";
import type { PushSubscriptionRecord } from "./push-logic";
import { normalizeSubscription } from "./push-logic";
import { mergeUserData } from "./user";

vi.mock("node:fs/promises", { spy: true });

const watch = {
  termCode: "202710", crn: "12345", courseKey: { subject: "CS", number: "3000" },
  courseTitle: "Algorithms and Data", sectionLabel: "Lecture 01", addedAt: 1,
  lastSeatsRemaining: 0, lastWaitlistRemaining: 0, seatCapacity: 20, lastCheckedAt: 1,
  notifyOnWaitlist: true, checkGeneration: 1, checkVersion: 1,
};
const initial: PushSubscriptionRecord = {
  endpoint: "https://push.example/one", keys: { auth: "a", p256dh: "p" },
  watchlist: [watch], intervalMinutes: 15, lastRunAt: 0, revision: 1,
};
const opened = { ...watch, lastCheckedAt: 2, lastNotifiedAt: 2, lastSeatsRemaining: 1 };
const otherEndpoint = { ...initial, endpoint: "https://push.example/two" };

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "push-store-"));
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  file = path.join(dir, "data", "built", "push-subscriptions.json");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ subscriptions: [initial] }));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

it("initializes a private file only when the store is absent", async () => {
  rmSync(file);
  expect(await loadPushSubscriptions()).toEqual([]);
  await upsertPushSubscription(initial, 0);
  expect(await loadPushSubscriptions()).toEqual([initial]);
  expect(statSync(file).mode & 0o777).toBe(0o600);
});

it("skips malformed local watches and rejects incomplete subscription updates", () => {
  const watchlist = [watch, { ...watch, termCode: "bad" }, { ...watch, courseKey: null }, { ...watch, crn: 12345 }];
  expect(mergeUserData({ watchlist }).watchlist).toEqual([watch]);
  expect(normalizeSubscription(initial, watchlist, 15)).toBeNull();
  expect(normalizeSubscription(initial, undefined, 15)).toBeNull();
});

it.each(["{", "null", "{}", '{"subscriptions":{}}', '{"subscriptions":[null]}',
  JSON.stringify({ subscriptions: [initial, { ...otherEndpoint, watchlist: [{}] }] }),
])("leaves invalid store contents untouched (%#)", async contents => {
  writeFileSync(file, contents);
  await expect(upsertPushSubscription(otherEndpoint, 0)).rejects.toThrow();
  expect(readFileSync(file, "utf8")).toBe(contents);
});

it.each(["readFile", "writeFile", "rename"] as const)("preserves all records and recovers after a %s failure", async operation => {
  await upsertPushSubscription(otherEndpoint, 0);
  const before = readFileSync(file);
  vi.mocked(fs[operation]).mockRejectedValueOnce(Object.assign(new Error("I/O error"), { code: "EIO" }));
  await expect(upsertPushSubscription({ ...initial, revision: 2, watchlist: [] }, 1)).rejects.toThrow("I/O error");
  expect(readFileSync(file)).toEqual(before);
  expect(readdirSync(path.dirname(file))).toEqual([path.basename(file)]);
  await upsertPushSubscription({ ...initial, revision: 2, watchlist: [] }, 1);
  expect(await loadPushSubscriptions()).toEqual([{ ...initial, revision: 2, watchlist: [] }, otherEndpoint]);
  expect(statSync(file).mode & 0o777).toBe(0o600);
});

it("discards late results after a watch is removed or a browser unsubscribes", async () => {
  await upsertPushSubscription({ ...initial, revision: 2, watchlist: [] }, 1);
  expect(await savePushCheck(initial, [opened], 2, [watch.termCode])).toBe(false);
  expect((await loadPushSubscriptions())[0]?.watchlist).toEqual([]);
  await removePushSubscription(initial.endpoint, 3);
  expect(await savePushCheck(initial, [opened], 2, [watch.termCode])).toBe(false);
  expect(await loadPushSubscriptions()).toEqual([]);
});

it("commits a transition once and preserves concurrent subscriptions", async () => {
  const results = await Promise.all([
    savePushCheck(initial, [opened], 2, [watch.termCode]),
    upsertPushSubscription(otherEndpoint, 0),
    savePushCheck(initial, [opened], 3, [watch.termCode]),
  ]);
  expect(results).toEqual([true, [watch], false]);
  expect(await loadPushSubscriptions()).toEqual([{ ...initial, watchlist: [{ ...opened, checkVersion: 2 }], lastRunAt: 2 }, otherEndpoint]);
});

it("retains newer background counts only for the same term and watch", async () => {
  await savePushCheck(initial, [opened], 2, [watch.termCode]);
  const other = { ...watch, termCode: "202730" };
  await upsertPushSubscription({ ...initial, revision: 2, watchlist: [other, { ...watch, notifyOnWaitlist: false }] }, 1);
  expect((await loadPushSubscriptions())[0]?.watchlist).toEqual([{ ...other, checkGeneration: 2 }, { ...opened, checkVersion: 2, notifyOnWaitlist: false }]);
  const replacement = { ...watch, addedAt: 3 };
  await upsertPushSubscription({ ...initial, revision: 3, watchlist: [replacement] }, 2);
  expect((await loadPushSubscriptions())[0]?.watchlist).toEqual([{ ...replacement, checkGeneration: 3 }]);
});

it("rejects a late populated list after removal, unsubscribe and resubscribe", async () => {
  const late = { ...initial, revision: 2, watchlist: [opened] };
  await upsertPushSubscription({ ...initial, revision: 3, watchlist: [] }, 1);
  expect(await upsertPushSubscription(late, 1)).toBe(false);
  expect(await upsertPushSubscription({ ...initial, revision: 3 }, 3)).toBe(false);
  expect((await loadPushSubscriptions())[0]?.watchlist).toEqual([]);

  await removePushSubscription(initial.endpoint, 5);
  expect(readFileSync(file, "utf8")).not.toContain(initial.endpoint);
  expect(await upsertPushSubscription({ ...initial, revision: 4 }, 0)).toBe(false);
  expect(await loadPushSubscriptions()).toEqual([]);

  const resubscribed = { ...initial, revision: 6, watchlist: [] };
  await upsertPushSubscription(resubscribed, 0);
  expect(await removePushSubscription(initial.endpoint, 5)).toBe(false);
  expect(await loadPushSubscriptions()).toEqual([resubscribed]);
});

it("records an unsubscribe even when it arrives before the first sync", async () => {
  await removePushSubscription(otherEndpoint.endpoint, 2);
  expect(await upsertPushSubscription(otherEndpoint, 0)).toBe(false);
  expect(await loadPushSubscriptions()).toEqual([initial]);
});

it("upgrades legacy records while retaining their newer seat check", async () => {
  const legacy = { ...opened, checkGeneration: undefined };
  writeFileSync(file, JSON.stringify({ subscriptions: [{ ...initial, revision: undefined, watchlist: [{ ...legacy, checkVersion: undefined }] }] }));
  expect(await upsertPushSubscription(initial, 0)).toEqual([legacy]);
  expect(await loadPushSubscriptions()).toEqual([{ ...initial, watchlist: [legacy] }]);
});
