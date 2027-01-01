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
import { keyId, courseKeyOf } from "./models";
import type { CourseSection } from "./models";
import { pushPayload, subscriptionIsDue } from "./push-logic";
import { commitPushCheck, loadPushSubscriptions, removePushSubscription, type StoredSubscription } from "./push-store";
import { watchBatches } from "./watch-data";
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
  for (const record of due) sent += await pushOne(record, now);
  return sent;
}

async function stillSubscribed(endpoint: string, revision: string) {
  return (await loadPushSubscriptions()).some((item) => item.endpoint === endpoint && item.revision === revision);
}

async function pushOne(record: StoredSubscription, now: number): Promise<number> {
  const live: Record<string, Record<string, CourseSection[]>> = {};
  try {
    for (const { term, courses } of watchBatches(record.watchlist)) {
      if (!await stillSubscribed(record.endpoint, record.revision)) return 0;
      const sections = await refreshWatched(term, courses);
      const byCourse = live[term] ??= {};
      for (const section of sections) {
        const id = keyId(courseKeyOf(section));
        (byCourse[id] ??= []).push(section);
      }
    }
  } catch {
    await commitPushCheck(record, record.watchlist, now);
    return 0;
  }
  const outcome = compareWatchlist(record.watchlist, live, now);
  const revision = await commitPushCheck(record, outcome.items, now);
  if (!revision) return 0;
  let sent = 0;
  for (const alert of outcome.alerts) {
    if (!await stillSubscribed(record.endpoint, revision)) break;
    const payload = pushPayload(alert);
    try {
      await webpush.sendNotification(
        { endpoint: record.endpoint, keys: record.keys },
        JSON.stringify(payload),
      );
      sent += 1;
    } catch (error) {
      const status = typeof error === "object" && error && "statusCode" in error ? Number(error.statusCode) : 0;
      if (status === 404 || status === 410) {
        await removePushSubscription(record.endpoint, revision);
        break;
      }
    }
  }
  return sent;
}

const globalTimer = globalThis as { __termOrganizePushTimer?: ReturnType<typeof setInterval> };

/** Starts the sender once per process. Does nothing until VAPID keys are set. */
export function ensurePushSender(): void {
  if (globalTimer.__termOrganizePushTimer || !vapidConfig()) return;
  globalTimer.__termOrganizePushTimer = setInterval(() => {
    void sendDuePushes().catch(() => console.error("Could not process seat alerts."));
  }, 60_000);
}
