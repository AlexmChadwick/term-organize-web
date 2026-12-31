/** SPDX-License-Identifier: AGPL-3.0-only */

import { writeFile } from "node:fs/promises";
import { beforeEach, expect, it, vi } from "vitest";
import { syncClosedAlerts } from "@/lib/push-client";
import { POST } from "./route";

vi.mock("@/lib/push-sender", () => ({ ensurePushSender: vi.fn(), vapidConfig: () => ({}) }));
vi.mock("node:fs/promises", () => ({ mkdir: vi.fn(), readFile: async () => "{}", writeFile: vi.fn(), rename: vi.fn() }));

const subscription = { endpoint: "https://example.invalid/alerts", keys: { auth: "test", p256dh: "fixture" } };
const item = {
  termCode: "202730", crn: "12345", courseKey: { subject: "CS", number: "3000" },
  lastSeatsRemaining: -1, lastWaitlistRemaining: 2, notifyOnWaitlist: true,
};

function subscribe(watchlist: unknown) {
  return POST(new Request("https://example.invalid/api/push/subscribe", {
    method: "POST", body: JSON.stringify({ subscription, watchlist, intervalMinutes: 5 }),
  }));
}

beforeEach(() => vi.clearAllMocks());

it("persists just the first 40 section keys and seat states even for older clients", async () => {
  const watches = Array.from({ length: 41 }, (_, i) => ({ ...item, crn: String(20000 + i) }));
  const response = await subscribe(watches.map((watch) => ({
    ...watch, studentID: "SYNTHETIC", courseTitle: "/Users/ExampleStudent/Downloads/title.txt",
    sectionLabel: "/Users/ExampleStudent/Documents/audit.pdf", lastCheckedAt: 1,
    courseKey: { ...watch.courseKey, studentID: "NESTED" },
    ...(watch.crn === "20000" ? {
      sectionLabel: "Student Name - TEST ONLY", courseTitle: "(000) 000-0000",
      addedAt: 12, lastCheckedAt: 13, lastNotifiedAt: 14, lastRunAt: 15, seatCapacity: 20,
    } : {}),
  })));
  expect(response.status).toBe(200);
  expect(writeFile).toHaveBeenCalledOnce();
  expect(JSON.parse(String(vi.mocked(writeFile).mock.calls[0][1]))).toEqual({
    subscriptions: [{ ...subscription, watchlist: watches.slice(0, 40), intervalMinutes: 5, lastRunAt: 0, revision: expect.any(String) }],
  });
});

it.each([
  null, {}, [null], [{ termCode: "202730" }],
  [{ ...item, termCode: 202730 }], [{ ...item, termCode: "20273" }],
  [{ ...item, crn: "12345.txt" }], [{ ...item, crn: 12345 }],
  [{ ...item, courseKey: { subject: "NUID", number: "1234" } }],
  [{ ...item, courseKey: { subject: "CS!", number: "3000" } }],
  [{ ...item, courseKey: { subject: "CS", number: "local.txt" } }],
  [{ ...item, lastSeatsRemaining: 0.5 }], [{ ...item, lastSeatsRemaining: 123456789 }],
  [{ ...item, lastWaitlistRemaining: "0" }], [{ ...item, notifyOnWaitlist: "yes" }],
].map((watchlist) => ({ watchlist })))("rejects invalid push data without writing ($watchlist)", async ({ watchlist }) => {
  expect((await subscribe(watchlist)).status).toBe(400);
  expect(writeFile).not.toHaveBeenCalled();
});

it("sends only the first 40 seat states, replacing a removed watch without transmitting labels or activity", async () => {
  const pushManager = { getSubscription: async () => ({ toJSON: () => subscription }) };
  vi.stubGlobal("navigator", { serviceWorker: { ready: Promise.resolve({ pushManager }) } });
  vi.stubGlobal("window", { PushManager: {} });
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetcher);
  try {
    const watches = Array.from({ length: 41 }, (_, i) => ({
      ...item, crn: String(20000 + i), termCode: i % 2 ? "202710" : "202730",
    }));
    const local = watches.map((watch) => ({
      ...watch, courseTitle: "Student Name - TEST ONLY", sectionLabel: "(000) 000-0000",
      addedAt: 101, lastCheckedAt: 102, lastNotifiedAt: 103, seatCapacity: 20,
    }));
    await syncClosedAlerts(local, 5);
    await syncClosedAlerts(local.slice(1), 5);
    expect(fetcher.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body))])).toEqual([
      ["/api/push/subscribe", { subscription, intervalMinutes: 5, watchlist: watches.slice(0, 40) }],
      ["/api/push/subscribe", { subscription, intervalMinutes: 5, watchlist: watches.slice(1) }],
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});
