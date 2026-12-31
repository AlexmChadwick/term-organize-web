/** SPDX-License-Identifier: AGPL-3.0-only */

import { writeFile } from "node:fs/promises";
import { beforeEach, expect, it, vi } from "vitest";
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
