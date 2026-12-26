import { beforeEach, expect, it, vi } from "vitest";
import { loadPushSubscriptions, removePushSubscription, savePushCheck, upsertPushSubscription } from "./push-store";
import type { PushSubscriptionRecord } from "./push-logic";

let file: string;
vi.mock("node:fs/promises", () => ({
  mkdir: async () => {},
  readFile: async () => file,
  writeFile: async (_path: string, contents: string) => { file = contents; },
}));

const watch = {
  termCode: "202710", crn: "12345", courseKey: { subject: "CS", number: "3000" },
  courseTitle: "Algorithms and Data", sectionLabel: "Lecture 01", addedAt: 1,
  lastSeatsRemaining: 0, lastWaitlistRemaining: 0, seatCapacity: 20, lastCheckedAt: 1,
  notifyOnWaitlist: true,
};
const initial: PushSubscriptionRecord = {
  endpoint: "https://push.example/one", keys: { auth: "a", p256dh: "p" },
  watchlist: [watch], intervalMinutes: 15, lastRunAt: 0,
};
const opened = { ...watch, lastCheckedAt: 2, lastNotifiedAt: 2, lastSeatsRemaining: 1 };

beforeEach(() => {
  file = JSON.stringify({ subscriptions: [initial] });
});

it("discards late results after a watch is removed or a browser unsubscribes", async () => {
  await upsertPushSubscription({ ...initial, watchlist: [] });
  expect(await savePushCheck(initial, [opened], 2)).toBe(false);
  expect((await loadPushSubscriptions())[0]?.watchlist).toEqual([]);
  await removePushSubscription(initial.endpoint);
  expect(await savePushCheck(initial, [opened], 2)).toBe(false);
  expect(await loadPushSubscriptions()).toEqual([]);
});

it("commits a transition once and preserves concurrent subscriptions", async () => {
  const other = { ...initial, endpoint: "https://push.example/two" };
  const results = await Promise.all([
    savePushCheck(initial, [opened], 2),
    upsertPushSubscription(other),
    savePushCheck(initial, [opened], 3),
  ]);
  expect(results).toEqual([true, undefined, false]);
  expect(await loadPushSubscriptions()).toEqual([{ ...initial, watchlist: [opened], lastRunAt: 2 }, other]);
});

it("retains newer background counts only for the same term and watch", async () => {
  await savePushCheck(initial, [opened], 2);
  const other = { ...watch, termCode: "202730" };
  await upsertPushSubscription({ ...initial, watchlist: [other, { ...watch, notifyOnWaitlist: false }] });
  expect((await loadPushSubscriptions())[0]?.watchlist).toEqual([other, { ...opened, notifyOnWaitlist: false }]);
  const replacement = { ...watch, addedAt: 3 };
  await upsertPushSubscription({ ...initial, watchlist: [replacement] });
  expect((await loadPushSubscriptions())[0]?.watchlist).toEqual([replacement]);
});
