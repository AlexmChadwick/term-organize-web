/** SPDX-License-Identifier: AGPL-3.0-only */

import { decodeBackup as decodeSharedBackup } from "./backup";
import { mergeUserData, type UserData } from "./user";

export interface DecodedBackup {
  data: UserData;
  removed: Set<string>;
}

/** Keep the shared decoder's result and collect field names from the original input. */
export function decodeBackup(value: unknown): DecodedBackup | null {
  const data = decodeSharedBackup(value);
  if (!data) return null;
  const removed = new Set<string>();
  mergeUserData(value, removed);
  return { data, removed };
}
