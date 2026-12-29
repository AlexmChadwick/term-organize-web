"use client";

import { displayWatchAlert, readPushState } from "./push-client";
import type { DeliveryReceipt } from "./push-logic";
import { loadUserData, watchId, type WatchItem } from "./user";
import { sameWatchBaseline } from "./watch-refresh";
import { withWatchCheck, type WatchAlert } from "./watchlist";

export interface ForegroundAlert {
  alert: WatchAlert;
  check: WatchItem;
  token?: string;
}

/** Publish the result before deciding whether it was delivered in the visible watchlist. */
export async function deliverOpenings(
  openings: ForegroundAlert[],
  announce: (count: number) => boolean,
) {
  const notify = loadUserData().preferences.notificationsEnabled &&
    typeof Notification !== "undefined" && Notification.permission === "granted";
  const displayed = await Promise.all(openings.map(({ alert, check }) =>
    notify && displayWatchAlert(alert, check).catch(() => false)));
  const latest = new Map(loadUserData().watchlist.map(item => [watchId(item), item]));
  const eligible = openings.map(({ check }) => sameWatchBaseline(latest.get(watchId(check)), check));
  const visible = announce(eligible.filter(Boolean).length);
  const receipts: DeliveryReceipt[] = [];
  const delivered = new Map<string, WatchItem>();
  openings.forEach(({ check, token }, index) => {
    const id = watchId(check);
    const shown = displayed[index] || (eligible[index] && visible);
    if (token) receipts.push({ id, token, delivered: shown });
    else if (shown) delivered.set(id, { ...check, pendingDelivery: undefined, lastNotifiedAt: Date.now() });
  });

  if (receipts.length) {
    // Retrying the same tokens cannot acknowledge a different opening.
    let result = await readPushState(undefined, receipts);
    if (result.status === "unavailable") result = await readPushState(undefined, receipts);
    if (result.status === "shared") {
      const confirmed = new Map(result.snapshot.watchlist.map(item => [watchId(item), item]));
      for (const { id, delivered: shown } of receipts) {
        const item = confirmed.get(id);
        if (shown && item && !item.pendingDelivery && item.lastNotifiedAt != null) delivered.set(id, item);
      }
    }
  }

  const claimed = new Map(openings.map(({ check }) => [watchId(check), check]));
  return (items: WatchItem[]) => items.map(item => {
    const id = watchId(item);
    const saved = delivered.get(id);
    return saved && saved.addedAt === item.addedAt && saved.checkGeneration === item.checkGeneration &&
      sameWatchBaseline(claimed.get(id), item) ? withWatchCheck(item, saved) : item;
  });
}
