/**
 * Push subscriptions kept on this server so seat alerts can be sent while no tab is open.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { watchId, type WatchItem } from "./user";
import path from "node:path";
import { normalizeSubscription, type PushSubscriptionRecord } from "./push-logic";

function storePath() {
  return path.join(process.cwd(), "data", "built", "push-subscriptions.json");
}

function isStoredRecord(record: PushSubscriptionRecord): boolean {
  return !!record && Number.isFinite(record.lastRunAt)
    && record.intervalMinutes >= 1 && record.intervalMinutes <= 120
    && normalizeSubscription(record, record.watchlist, record.intervalMinutes) !== null;
}

export async function loadPushSubscriptions(): Promise<PushSubscriptionRecord[]> {
  let contents: string;
  try {
    contents = await readFile(storePath(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const parsed = JSON.parse(contents);
  if (!Array.isArray(parsed?.subscriptions) || !parsed.subscriptions.every(isStoredRecord)) {
    throw new Error("Invalid push subscription store.");
  }
  return parsed.subscriptions;
}

async function replaceStore(subscriptions: PushSubscriptionRecord[]) {
  const filePath = storePath();
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  await mkdir(path.dirname(filePath), { recursive: true });
  try {
    await writeFile(temporary, JSON.stringify({ subscriptions }), { flag: "wx", mode: 0o600 });
    await rename(temporary, filePath);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

// Next route handlers and the timer share one file in this server process.
// Serialize short read-modify-write operations, leaving network calls outside.
const state = globalThis as { __termOrganizePushWrite?: Promise<void> };

function updateSubscriptions(change: (records: PushSubscriptionRecord[]) => boolean): Promise<boolean> {
  const result = (state.__termOrganizePushWrite ?? Promise.resolve()).then(async () => {
    const subscriptions = await loadPushSubscriptions();
    if (!change(subscriptions)) return false;
    await replaceStore(subscriptions);
    return true;
  });
  state.__termOrganizePushWrite = result.then(() => undefined, () => undefined);
  return result;
}

export async function upsertPushSubscription(record: PushSubscriptionRecord): Promise<void> {
  await updateSubscriptions(all => {
    const index = all.findIndex(item => item.endpoint === record.endpoint);
    const previous = all[index];
    if (!previous) {
      all.push({ ...record, lastRunAt: 0 });
      return true;
    }
    // A reopened tab may still have the numbers from before a background alert.
    const saved = new Map(previous.watchlist.map(item => [watchId(item), item]));
    const watchlist = record.watchlist.map(item => {
      const old = saved.get(watchId(item));
      if (!old || old.addedAt !== item.addedAt || (old.lastCheckedAt ?? 0) <= (item.lastCheckedAt ?? 0)) return item;
      return { ...old, notifyOnWaitlist: item.notifyOnWaitlist };
    });
    all[index] = { ...record, watchlist, lastRunAt: previous.lastRunAt };
    return true;
  });
}

/** Discard a pending check if the subscription changed or was removed during the fetch. */
export function savePushCheck(start: PushSubscriptionRecord, watchlist: WatchItem[], now: number): Promise<boolean> {
  return updateSubscriptions(all => {
    const current = all.find(item => item.endpoint === start.endpoint);
    if (!current || !isDeepStrictEqual(current, start)) return false;
    current.watchlist = watchlist;
    current.lastRunAt = now;
    return true;
  });
}

export async function removePushSubscription(endpoint: string): Promise<void> {
  await updateSubscriptions(all => {
    const index = all.findIndex(item => item.endpoint === endpoint);
    if (index < 0) return false;
    all.splice(index, 1);
    return true;
  });
}
