/** SPDX-License-Identifier: AGPL-3.0-only */

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import webpush from "web-push";
import { refreshWatched } from "./banner-server";
import type { CourseSection } from "./models";
import { sendDuePushes } from "./push-sender";
import { loadPushSubscriptions, removePushSubscription, upsertPushSubscription } from "./push-store";

vi.mock("server-only", () => ({}));
vi.mock("./banner-server", () => ({ refreshWatched: vi.fn() }));
vi.mock("web-push", () => ({ default: { setVapidDetails: vi.fn(), sendNotification: vi.fn() } }));

// Run the real file operations in a private test directory, including atomic replacement.
let root: string;
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  const file = (name: string) => path.join(root, path.basename(name));
  return {
    ...fs, mkdir: async () => undefined,
    readFile: (name: string) => fs.readFile(file(name), "utf8"),
    writeFile: (name: string, data: string) => fs.writeFile(file(name), data),
    rename: (from: string, to: string) => fs.rename(file(from), file(to)),
  };
});

const now = 1_800_000;
function subscription(name: string, crn = "12345") {
  return {
    endpoint: "https://example.invalid/" + name,
    keys: { auth: "test", p256dh: "fixture" }, intervalMinutes: 5, lastRunAt: 0,
    watchlist: [{
      termCode: "202730", courseKey: { subject: "TEST", number: "1000" }, crn,
      lastSeatsRemaining: 0, lastWaitlistRemaining: 0, notifyOnWaitlist: true,
    }],
  };
}

const open = {
  subject: "TEST", number: "1000", crn: "12345", seatsRemaining: 3, waitlistRemaining: 0,
  seatCapacity: 20, sectionNumber: "01", classType: "Lecture", title: "Example",
} as CourseSection;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "push-store-"));
  vi.stubEnv("VAPID_PUBLIC_KEY", "test");
  vi.stubEnv("VAPID_PRIVATE_KEY", "test");
  vi.mocked(refreshWatched).mockResolvedValue([open]);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  await rm(root, { recursive: true, force: true });
});

it("keeps an unsubscribe, a replacement and a new subscription while Banner is pending", async () => {
  const removed = subscription("removed");
  const edited = subscription("edited");
  const unchanged = subscription("unchanged");
  await Promise.all([removed, edited, unchanged].map(upsertPushSubscription));
  const started = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<CourseSection[]>();
  vi.mocked(refreshWatched).mockImplementationOnce(() => {
    started.resolve();
    return delayed.promise;
  });
  const run = sendDuePushes(now);
  await started.promise;
  const replacement = subscription("edited", "54321");
  const added = subscription("new");
  await Promise.all([
    removePushSubscription(removed.endpoint), upsertPushSubscription(replacement), upsertPushSubscription(added),
  ]);
  const before = await loadPushSubscriptions();
  delayed.resolve([open]);
  expect(await run).toBe(1);
  expect(webpush.sendNotification).toHaveBeenCalledExactlyOnceWith(
    { endpoint: unchanged.endpoint, keys: unchanged.keys }, expect.any(String),
  );
  const saved = JSON.parse(await readFile("push-subscriptions.json", "utf8"));
  expect(saved.subscriptions).toEqual([
    { ...replacement, revision: before[0].revision },
    {
      ...unchanged, revision: expect.any(String), lastRunAt: now,
      watchlist: [{ ...unchanged.watchlist[0], lastSeatsRemaining: 3 }],
    },
    { ...added, revision: before[2].revision },
  ]);
  expect(JSON.stringify(saved)).not.toContain(removed.endpoint);
});

it("does not delete a new enrollment when the old endpoint returns gone", async () => {
  const old = subscription("reused");
  await upsertPushSubscription(old);
  const started = Promise.withResolvers<void>();
  const delivery = Promise.withResolvers<never>();
  vi.mocked(webpush.sendNotification).mockImplementationOnce(() => {
    started.resolve();
    return delivery.promise;
  });
  const run = sendDuePushes(now);
  await started.promise;
  await removePushSubscription(old.endpoint);
  await upsertPushSubscription(old);
  const current = await loadPushSubscriptions();
  delivery.reject({ statusCode: 410 });
  expect(await run).toBe(0);
  expect(await loadPushSubscriptions()).toEqual(current);
  expect(current).toMatchObject([old]);
});
