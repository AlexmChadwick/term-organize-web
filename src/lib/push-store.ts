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
import { withWatchCheck } from "./watchlist";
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
  // Existing checks predate versions. Issue their first version on read.
  for (const record of subscriptions as PushSubscriptionRecord[]) {
    for (const item of record.watchlist) item.checkVersion ??= 1;
  }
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
const state = globalThis as {
  __termOrganizePushWrite?: Promise<void>;
  __termOrganizePushClaims?: Set<string>;
};
const claims = state.__termOrganizePushClaims ??= new Set<string>();

/** Prevent overlapping senders while the provider is deciding a pending delivery. */
export async function withPushClaim(endpoint: string, send: () => Promise<number>) {
  if (claims.has(endpoint)) return 0;
  claims.add(endpoint);
  try {
    return await send();
  } finally {
    claims.delete(endpoint);
  }
}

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

export function upsertPushSubscription(record: PushSubscriptionRecord, baseRevision: number): Promise<WatchItem[] | false> {
  return updateSubscriptions(({ subscriptions: all, removed }) => {
    const index = all.findIndex(item => item.endpoint === record.endpoint);
    const previous = all[index];
    const id = endpointId(record.endpoint);
    if (baseRevision !== (previous?.revision ?? 0) || !isPushRevision(record.revision)
        || record.revision <= Math.max(baseRevision, removed[id] ?? 0)) {
      return false;
    }
    delete removed[id];
    const saved = new Map(previous?.watchlist.map(item => [watchId(item), item]));
    const sameKeys = isDeepStrictEqual(previous?.keys, record.keys);
    const watchlist = record.watchlist.map(item => {
      const check = saved.get(watchId(item));
      return sameKeys && check?.addedAt === item.addedAt
        ? withWatchCheck(item, check)
        : { ...item, checkGeneration: record.revision, checkVersion: 1 };
    });
    all[previous ? index : all.length] = { ...record, watchlist, lastRunAt: previous?.lastRunAt ?? 0 };
    return watchlist;
  });
}

/** A check can update existing watches only, and only from the version observed before fetching. */
export async function reconcilePushChecks(subscription: PushSubscriptionRecord, checks?: WatchItem[]) {
  const snapshot = ({ subscriptions }: PushStore) => {
    const record = subscriptions.find(item => item.endpoint === subscription.endpoint);
    if (!record || !isDeepStrictEqual(record.keys, subscription.keys)) return false;
    const accepted: string[] = [];
    if (checks) {
      const changes = new Map(checks.map(item => [watchId(item), item]));
      record.watchlist = record.watchlist.map(item => {
        const check = changes.get(watchId(item));
        if (!check || check.addedAt !== item.addedAt || check.checkGeneration !== item.checkGeneration ||
            check.checkVersion !== item.checkVersion) return item;
        if (item.pendingDelivery && claims.has(record.endpoint)) return item;
        accepted.push(watchId(item));
        return { ...withWatchCheck(item, check), checkVersion: item.checkVersion! + 1 };
      });
    }
    return { revision: record.revision ?? 0, watchlist: record.watchlist, accepted };
  };
  return checks ? updateSubscriptions(snapshot) : snapshot(await readStore());
}

/** Discard a pending check if the subscription changed or was removed during the fetch. */
export function savePushCheck(start: PushSubscriptionRecord, watchlist: WatchItem[], now: number, checkedTerms: string[]): Promise<boolean> {
  return updateSubscriptions(({ subscriptions: all }) => {
    const current = all.find(item => item.endpoint === start.endpoint);
    if (!current || !isDeepStrictEqual(current, start)) return false;
    current.watchlist = watchlist.map(item => checkedTerms.includes(item.termCode)
      ? { ...item, checkVersion: item.checkVersion! + 1 }
      : item);
    current.lastRunAt = now;
    return true;
  });
}

function pendingOpening(subscriptions: PushSubscriptionRecord[], subscription: PushSubscriptionRecord, start: WatchItem) {
  const record = subscriptions.find(item => item.endpoint === subscription.endpoint);
  if (!record || !isDeepStrictEqual(record.keys, subscription.keys)) return;
  const item = record.watchlist.find(item => watchId(item) === watchId(start));
  if (item?.pendingDelivery && item.addedAt === start.addedAt && item.checkGeneration === start.checkGeneration &&
      item.checkVersion === start.checkVersion! + 1) {
    return item;
  }
}

/** A previous send in the same batch may have taken several seconds. */
export async function stillPending(subscription: PushSubscriptionRecord, start: WatchItem) {
  await state.__termOrganizePushWrite;
  return !!pendingOpening(await loadPushSubscriptions(), subscription, start);
}

/** Confirm only the opening claimed by this sender, even if membership changed during delivery. */
export function markPushDelivered(subscription: PushSubscriptionRecord, start: WatchItem, now: number) {
  return updateSubscriptions(({ subscriptions }) => {
    const item = pendingOpening(subscriptions, subscription, start);
    if (!item) return false;
    delete item.pendingDelivery;
    item.lastNotifiedAt = now;
    item.checkVersion = item.checkVersion! + 1;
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
