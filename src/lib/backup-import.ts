/** SPDX-License-Identifier: AGPL-3.0-only */

import { decodeBackup as decodeSharedBackup } from "./backup";
import { mergeUserData, savedId, watchId, type UserData } from "./user";

export interface DecodedBackup {
  data: UserData;
  removed: Set<string>;
}

function unique(keys: string[]): boolean {
  return new Set(keys).size === keys.length;
}

function uniqueIds(rows: { id: string }[]): boolean {
  return unique(rows.map((row) => row.id));
}

// Match the scope of each edit or deletion. A row can move between terms or
// completed courses, so its ID has to be unique across the entire degree plan.
function unambiguous(data: UserData): boolean {
  return uniqueIds(data.plans) && uniqueIds(data.degreePlans)
    && unique(data.saved.map(savedId)) && unique(data.recents.map(savedId))
    && unique(data.watchlist.map(watchId))
    && data.plans.every((plan) => uniqueIds(plan.preferences?.blockedTimes ?? []))
    && data.degreePlans.every((plan) =>
      uniqueIds(plan.terms) && uniqueIds(plan.substitutions ?? []) && uniqueIds(plan.courseEquivalences ?? [])
      && uniqueIds([...plan.completed, ...plan.terms.flatMap((term) => term.courses)]));
}

/** Keep the shared decoder's result and collect field names from the original input. */
export function decodeBackup(value: unknown): DecodedBackup | null {
  const data = decodeSharedBackup(value);
  // The shared decoder checks the v1 shape. Check original IDs before a
  // migration can give a repeated, unsupported ID two different defaults.
  if (!data || !unambiguous(value as UserData)) return null;
  const removed = new Set<string>();
  mergeUserData(value, removed);
  return { data, removed };
}
