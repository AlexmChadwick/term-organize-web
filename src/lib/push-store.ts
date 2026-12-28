/**
 * Push subscriptions kept on this server so seat alerts can be sent while no tab is open.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { watchId, type WatchItem } from "./user";
import path from "node:path";
import { isPushRevision, normalizeSubscription, type PushSubscriptionRecord } from "./push-logic";

interface PushStore {
  subscriptions: PushSubscriptionRecord[];
  removed: Record<string, number>;
}

// Keep only the revision and a fingerprint after a browser unsubscribes.
function endpointId(endpoint: string) {
  return createHash("sha256").update(endpoint).digest("hex");
}

function storePath() {
  return path.join(process.cwd(), "data", "built", "push-subscriptions.json");
}

function isStoredRecord(record: PushSubscriptionRecord): boolean {
  return !!record && Number.isFinite(record.lastRunAt)
    && (record.revision === undefined || isPushRevision(record.revision))
    && record.intervalMinutes >= 1 && record.intervalMinutes <= 120
    && normalizeSubscription(record, record.watchlist, record.intervalMinutes) !== null;
}

async function readStore(): Promise<PushStore> {
  let contents: string;
  try {
    contents = await readFile(storePath(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { subscriptions: [], removed: {} };
    throw error;
  }
  const parsed = JSON.parse(contents);
  if (!Array.isArray(parsed?.subscriptions) || !parsed.subscriptions.every(isStoredRecord)) {
    throw new Error("Invalid push subscription store.");
  }
  const { subscriptions, removed = {} } = parsed;
  if (!removed || typeof removed !== "object" || Array.isArray(removed) ||
      !Object.entries(removed).every(([id, revision]) => /^[a-f0-9]{64}$/.test(id) && isPushRevision(revision))) {
    throw new Error("Invalid push removal history.");
  }
  return { subscriptions, removed };
}

export async function loadPushSubscriptions(): Promise<PushSubscriptionRecord[]> {
  return (await readStore()).subscriptions;
}

async function replaceStore(store: PushStore) {
  const filePath = storePath();
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  await mkdir(path.dirname(filePath), { recursive: true });
  try {
    await writeFile(temporary, JSON.stringify(store), { flag: "wx", mode: 0o600 });
    await rename(temporary, filePath);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

// Next route handlers and the timer share one file in this server process.
// Serialize short read-modify-write operations, leaving network calls outside.
const state = globalThis as { __termOrganizePushWrite?: Promise<void> };

function updateSubscriptions<T>(change: (store: PushStore) => T | false): Promise<T | false> {
  const result = (state.__termOrganizePushWrite ?? Promise.resolve()).then(async () => {
    const store = await readStore();
    const value = change(store);
    if (value !== false) await replaceStore(store);
    return value;
  });
  state.__termOrganizePushWrite = result.then(() => undefined, () => undefined);
  return result;
}

export function upsertPushSubscription(record: PushSubscriptionRecord): Promise<WatchItem[] | false> {
  return updateSubscriptions(({ subscriptions: all, removed }) => {
    const index = all.findIndex(item => item.endpoint === record.endpoint);
    const previous = all[index];
    const id = endpointId(record.endpoint);
    if (!isPushRevision(record.revision) || record.revision <= Math.max(previous?.revision ?? 0, removed[id] ?? 0)) {
      return false;
    }
    delete removed[id];
    if (!previous) {
      all.push({ ...record, lastRunAt: 0 });
      return record.watchlist;
    }
    // A reopened tab may still have the numbers from before a background alert.
    const saved = new Map(previous.watchlist.map(item => [watchId(item), item]));
    const watchlist = record.watchlist.map(item => {
      const old = saved.get(watchId(item));
      if (!old || old.addedAt !== item.addedAt || (old.lastCheckedAt ?? 0) <= (item.lastCheckedAt ?? 0)) return item;
      return { ...old, notifyOnWaitlist: item.notifyOnWaitlist };
    });
    all[index] = { ...record, watchlist, lastRunAt: previous.lastRunAt };
    return watchlist;
  });
}

/** Discard a pending check if the subscription changed or was removed during the fetch. */
export function savePushCheck(start: PushSubscriptionRecord, watchlist: WatchItem[], now: number): Promise<boolean> {
  return updateSubscriptions(({ subscriptions: all }) => {
    const current = all.find(item => item.endpoint === start.endpoint);
    if (!current || !isDeepStrictEqual(current, start)) return false;
    current.watchlist = watchlist;
    current.lastRunAt = now;
    return true;
  });
}

export function removePushSubscription(endpoint: string, revision: number): Promise<boolean> {
  return updateSubscriptions(({ subscriptions: all, removed }) => {
    const index = all.findIndex(item => item.endpoint === endpoint);
    const id = endpointId(endpoint);
    if (revision < (all[index]?.revision ?? 0) || revision <= (removed[id] ?? -1)) return false;
    if (index >= 0) all.splice(index, 1);
    // An expired legacy subscription may have no browser revision yet.
    if (isPushRevision(revision)) removed[id] = revision;
    return true;
  });
}
