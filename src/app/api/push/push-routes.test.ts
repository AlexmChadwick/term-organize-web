import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import webpush from "web-push";
import { sectionsFromBanner } from "@/lib/banner";
import { refreshWatched } from "@/lib/banner-server";
import { sendDuePushes } from "@/lib/push-sender";
import { loadPushSubscriptions } from "@/lib/push-store";
import { compareCurrentWatches } from "@/lib/watch-refresh";
import { newWatchItem } from "@/lib/watchlist";
import { POST as subscribe } from "./subscribe/route";
import { POST as unsubscribe } from "./unsubscribe/route";

vi.mock("server-only", () => ({}));
vi.mock("web-push", () => ({
  default: { setVapidDetails: vi.fn(), sendNotification: vi.fn(async () => ({})) },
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
const local = [watch];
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
  rmSync(dir, { recursive: true, force: true });
});

it("does not repeat a background alert on return, but alerts after the seat closes and reopens", async () => {
  const first = await subscribe(request({ subscription, watchlist: local, revision: 1 }));
  expect(first.status).toBe(200);
  vi.mocked(refreshWatched).mockResolvedValueOnce([open]);
  expect(await sendDuePushes(1_000_000)).toBe(1);
  expect(webpush.sendNotification).toHaveBeenCalledExactlyOnceWith(subscription, expect.stringContaining("/section/202710/12345"));

  const sync = await subscribe(request({ subscription, watchlist: local, revision: 2 }));
  const body = await sync.json();
  expect(body).toMatchObject({ watchlist: [{ lastNotifiedAt: 1_000_000, lastSeatsRemaining: 1 }] });
  expect(body).not.toHaveProperty("keys");
  const available = { [term]: { "CS 3000": [open] } };
  const unchanged = compareCurrentWatches(local, local, available, body.watchlist);
  expect(unchanged.alerts).toEqual([]);
  expect(unchanged.items[0]?.lastNotifiedAt).toBe(1_000_000);
  const full = compareCurrentWatches(unchanged.items, unchanged.items, { [term]: { "CS 3000": [closed] } }, body.watchlist);
  expect(full.alerts).toEqual([]);
  const reopened = compareCurrentWatches(full.items, full.items, available, body.watchlist);
  expect(reopened.alerts).toMatchObject([{ kind: "seats", crn: "12345" }]);
});

it("rejects stale revisions across both routes and keeps the subscription cap", async () => {
  const watchlist = Array.from({ length: 41 }, (_, i) => ({ ...watch, crn: String(10000 + i) }));
  const sync = (revision: unknown) => subscribe(request({ subscription, watchlist, revision }));
  expect((await sync(1)).status).toBe(200);
  expect((await loadPushSubscriptions())[0]?.watchlist).toHaveLength(40);
  expect((await sync("2")).status).toBe(400);
  expect((await subscribe(request({ subscription, revision: 2, watchlist: [null] }))).status).toBe(400);
  expect((await subscribe(request({ subscription, revision: 3, watchlist: [] }))).status).toBe(200);
  expect((await sync(2)).status).toBe(409);
  expect((await loadPushSubscriptions())[0]?.watchlist).toEqual([]);
  expect((await unsubscribe(request({ endpoint: subscription.endpoint, revision: 2 }))).status).toBe(409);
  expect((await unsubscribe(request({ endpoint: subscription.endpoint, revision: 5 }))).status).toBe(200);
  expect((await sync(4)).status).toBe(409);
  expect(await loadPushSubscriptions()).toEqual([]);
});
