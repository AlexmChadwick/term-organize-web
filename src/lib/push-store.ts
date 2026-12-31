/**
 * Push subscriptions kept on this server so seat alerts can be sent while no tab is open.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { normalizeSubscription, type PushSubscriptionRecord } from "./push-logic";

const filePath = path.join(process.cwd(), "data", "built", "push-subscriptions.json");

export type StoredSubscription = PushSubscriptionRecord & { revision: string };

// Route bundles and the sender share one queue on the single-process host.
// Only file operations run here. Banner and push delivery never hold the queue.
const store = globalThis as { __termOrganizePushWrites?: Promise<void> };

function mutate<T>(change: (records: StoredSubscription[]) => T | undefined): Promise<T | undefined> {
  const operation = (store.__termOrganizePushWrites ?? Promise.resolve()).then(async () => {
    const records = await loadPushSubscriptions();
    const result = change(records);
    if (result === undefined) return;
    await mkdir(path.dirname(filePath), { recursive: true });
    // Atomic replacement also keeps readers from seeing a partially written file.
    await writeFile(filePath + ".tmp", JSON.stringify({ subscriptions: normalizedRecords(records) }), { mode: 0o600 });
    await rename(filePath + ".tmp", filePath);
    return result;
  });
  store.__termOrganizePushWrites = operation.then(() => undefined, () => undefined);
  return operation;
}

/** Strip metadata from legacy records and from the shared seat comparison before persisting. */
function normalizedRecords(records: StoredSubscription[]): StoredSubscription[] {
  return records.flatMap((item) => {
    const clean = normalizeSubscription(item, item?.watchlist, item?.intervalMinutes, item?.lastRunAt);
    if (!clean) return [];
    const revision = typeof item.revision === "string" && /^[a-f0-9-]{36}$/.test(item.revision) ? item.revision : "legacy";
    return [{ ...clean, revision }];
  });
}

export async function loadPushSubscriptions(): Promise<StoredSubscription[]> {
  try {
    const parsed = JSON.parse(await readFile(filePath, "utf8")) as { subscriptions?: StoredSubscription[] };
    return Array.isArray(parsed.subscriptions) ? normalizedRecords(parsed.subscriptions) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function upsertPushSubscription(record: PushSubscriptionRecord): Promise<void> {
  await mutate((all) => {
    const index = all.findIndex((item) => item.endpoint === record.endpoint);
    const next = { ...record, lastRunAt: all[index]?.lastRunAt ?? 0, revision: randomUUID() };
    if (index >= 0) all[index] = next;
    else all.push(next);
    return true;
  });
}

export async function removePushSubscription(endpoint: string, revision?: string): Promise<void> {
  await mutate((all) => {
    const index = all.findIndex((item) => item.endpoint === endpoint && (revision === undefined || revision === item.revision));
    if (index < 0) return;
    all.splice(index, 1);
    return true;
  });
}

/** Commit a check only if neither the subscriber nor another check has changed this record. */
export function commitPushCheck(record: StoredSubscription, watchlist: PushSubscriptionRecord["watchlist"], now: number) {
  return mutate((all) => {
    const current = all.find((item) => item.endpoint === record.endpoint && item.revision === record.revision);
    if (!current) return;
    current.watchlist = watchlist;
    current.lastRunAt = now;
    current.revision = randomUUID();
    return current.revision;
  });
}
