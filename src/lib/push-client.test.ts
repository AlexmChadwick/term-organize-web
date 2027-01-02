/** SPDX-License-Identifier: AGPL-3.0-only */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { disableClosedAlerts, enableClosedAlerts, syncClosedAlerts } from "./push-client";

const unsubscribe = vi.fn(async () => true);
const subscription = { endpoint: "https://example.invalid/push", toJSON: () => ({}), unsubscribe };
const getSubscription = vi.fn(async (): Promise<typeof subscription | null> => subscription);
const fetcher = vi.fn<typeof fetch>();

beforeEach(() => {
  const ready = Promise.resolve({ pushManager: { getSubscription } });
  vi.stubGlobal("navigator", { serviceWorker: { ready } });
  vi.stubGlobal("window", { PushManager: {} });
  vi.stubGlobal("fetch", fetcher);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("does not release the endpoint after a transport error or unconfirmed response", async () => {
  fetcher.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(Response.json({ ok: false }));
  expect(await disableClosedAlerts()).toMatch(/server did not confirm/);
  expect(await disableClosedAlerts()).toMatch(/server did not confirm/);
  expect(unsubscribe).not.toHaveBeenCalled();
});

it("distinguishes browser failure after server confirmation and permits retry", async () => {
  fetcher.mockImplementation(async () => Response.json({ ok: true }));
  unsubscribe.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("Failed"));
  expect(await disableClosedAlerts()).toMatch(/browser could not unsubscribe/);
  expect(await disableClosedAlerts()).toMatch(/browser could not unsubscribe/);
  expect(await disableClosedAlerts()).toBeNull();
  expect(unsubscribe).toHaveBeenCalledTimes(3);
});

it("cannot confirm removal if the browser cannot retrieve the endpoint", async () => {
  getSubscription.mockRejectedValueOnce(new Error("Unavailable"));
  expect(await disableClosedAlerts()).toMatch(/Could not read/);
  expect(fetcher).not.toHaveBeenCalled();
});

it("treats a subscription already removed by another tab as off", async () => {
  getSubscription.mockResolvedValueOnce(null);
  expect(await disableClosedAlerts()).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
});

it("waits for an outstanding upload and discards queued syncs before removal", async () => {
  const started = Promise.withResolvers<void>();
  const upload = Promise.withResolvers<Response>();
  fetcher.mockImplementationOnce(() => {
    started.resolve();
    return upload.promise;
  }).mockResolvedValueOnce(Response.json({ ok: true }));
  const first = syncClosedAlerts([], 15);
  await started.promise;
  const queued = syncClosedAlerts([], 10);
  const removal = disableClosedAlerts();
  expect(unsubscribe).not.toHaveBeenCalled();
  upload.resolve(Response.json({ ok: true }));
  await Promise.all([first, queued]);
  expect(await removal).toBeNull();
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual(["/api/push/subscribe", "/api/push/unsubscribe"]);
});

it("waits for server and browser removal before looking up a subscription for a later sync", async () => {
  const started = Promise.withResolvers<void>();
  getSubscription.mockResolvedValueOnce(subscription).mockResolvedValueOnce(null);
  const response = Promise.withResolvers<Response>();
  fetcher.mockImplementationOnce(() => {
    started.resolve();
    return response.promise;
  });
  const removal = disableClosedAlerts();
  await started.promise;
  const sync = syncClosedAlerts([], 15);
  response.resolve(Response.json({ ok: true }));
  expect(await removal).toBeNull();
  await sync;
  expect(getSubscription).toHaveBeenCalledTimes(2);
  expect(getSubscription.mock.invocationCallOrder[1]).toBeGreaterThan(unsubscribe.mock.invocationCallOrder[0]);
});

it("does not send an outdated list when consent changes during subscription lookup", async () => {
  const started = Promise.withResolvers<void>();
  const lookup = Promise.withResolvers<typeof subscription>();
  getSubscription.mockImplementationOnce(() => {
    started.resolve();
    return lookup.promise;
  });
  fetcher.mockResolvedValueOnce(Response.json({ ok: true }));
  let consent = true;
  const sync = syncClosedAlerts([], 15, () => consent);
  await started.promise;
  consent = false;
  lookup.resolve(subscription);
  await sync;
  expect(fetcher).not.toHaveBeenCalled();
});

it("cancels enrollment when the requested watches change during permission setup", async () => {
  vi.stubGlobal("Notification", { permission: "granted" });
  const started = Promise.withResolvers<void>();
  const lookup = Promise.withResolvers<typeof subscription>();
  getSubscription.mockImplementationOnce(() => {
    started.resolve();
    return lookup.promise;
  });
  fetcher.mockResolvedValueOnce(Response.json({ configured: true, publicKey: "abc" }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  let current = true;
  const enable = enableClosedAlerts([], 15, () => current);
  await started.promise;
  current = false;
  lookup.resolve(subscription);
  expect(await enable).toMatch(/changed/);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
