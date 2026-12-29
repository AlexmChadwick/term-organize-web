/**
 * Sends seat alerts with VAPID Web Push. Optional: with no keys, nothing is sent.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 *
 * Set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT (a mailto: address)
 * in the environment. Generate a pair with `npx web-push generate-vapid-keys`.
 */

import "server-only";
import webpush from "web-push";
import { refreshWatched } from "./banner-server";
import { fetchWatchlist } from "./watch-refresh";
import { pushPayload, subscriptionIsDue, type PushSubscriptionRecord } from "./push-logic";
import { loadPushSubscriptions, markPushDelivered, removePushSubscription, savePushCheck, stillPending, withPushClaim } from "./push-store";
import { watchId } from "./user";
import { compareWatchlist } from "./watchlist";

export function vapidConfig(): { publicKey: string; privateKey: string; subject: string } | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim() || "mailto:term-organize@localhost";
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject };
}

let vapidReady = false;

function configureVapid(): boolean {
  const config = vapidConfig();
  if (!config) return false;
  if (!vapidReady) {
    webpush.setVapidDetails(config.subject, config.publicKey, config.privateKey);
    vapidReady = true;
  }
  return true;
}

/** Checks due subscriptions and pushes seat or waitlist openings. */
export async function sendDuePushes(now = Date.now()): Promise<number> {
  if (!configureVapid()) return 0;
  const records = await loadPushSubscriptions();
  const due = records.filter((record) => record.watchlist.length > 0 && subscriptionIsDue(record, now));
  if (!due.length) return 0;
  let sent = 0;
  for (const record of due) {
    sent += await withPushClaim(record.endpoint, () => pushOne(record, now));
  }
  return sent;
}

async function pushOne(record: PushSubscriptionRecord, now: number): Promise<number> {
  const { live } = await fetchWatchlist(record.watchlist, refreshWatched);
  const outcome = compareWatchlist(record.watchlist, live, now, "pending");
  if (!(await savePushCheck(record, outcome.items, now, outcome.checkedTermCodes))) return 0;
  let sent = 0;
  for (const alert of outcome.alerts) {
    const start = record.watchlist.find(item => watchId(item) === watchId(alert))!;
    if (!(await stillPending(record, start))) continue;
    const payload = pushPayload(alert);
    try {
      const response = await webpush.sendNotification(
        { endpoint: record.endpoint, keys: record.keys },
        JSON.stringify(payload),
        { timeout: 15_000 },
      );
      if (!(response.statusCode >= 200 && response.statusCode < 300)) throw response;
    } catch (error) {
      const status = typeof error === "object" && error && "statusCode" in error ? Number(error.statusCode) : 0;
      if (status === 404 || status === 410) {
        await removePushSubscription(record.endpoint, record.revision ?? 0);
        break;
      }
      continue;
    }
    await markPushDelivered(record, start, now);
    sent += 1;
  }
  return sent;
}

const globalTimer = globalThis as { __termOrganizePushTimer?: ReturnType<typeof setInterval> };

/** Starts the sender once per process. Does nothing until VAPID keys are set. */
export function ensurePushSender(): void {
  if (globalTimer.__termOrganizePushTimer || !vapidConfig()) return;
  globalTimer.__termOrganizePushTimer = setInterval(() => {
    void sendDuePushes().catch(() => console.error("Could not finish background seat checks."));
  }, 60_000);
}
