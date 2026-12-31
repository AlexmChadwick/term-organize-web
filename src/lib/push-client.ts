"use client";

import { pushWatchlist } from "@/lib/watch-data";
import type { WatchItem } from "@/lib/user";

export async function pushConfigured(signal?: AbortSignal): Promise<boolean> {
  const res = await fetch("/api/push/vapid", { signal });
  if (!res.ok) throw new Error("Push settings unavailable");
  const body = (await res.json()) as { configured?: boolean };
  return body.configured === true;
}

function urlBase64ToBytes(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}

/** Turns on Web Push and stores the watched sections on this server. Returns an error string, or null. */
export async function enableClosedAlerts(watchlist: WatchItem[], intervalMinutes: number, current: () => boolean): Promise<string | null> {
  const revision = ++syncRevision;
  const cancelled = "Your alert settings or watchlist changed. Try again.";
  const stale = () => revision !== syncRevision || !current();
  const res = await fetch("/api/push/vapid");
  if (stale()) return cancelled;
  const body = (await res.json().catch(() => null)) as { configured?: boolean; publicKey?: string | null } | null;
  if (!body?.configured || !body.publicKey) return "Web Push is not configured on this server.";
  if (typeof Notification === "undefined") return "This browser cannot show notifications.";
  const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (permission !== "granted") return "Notifications are blocked in this browser.";
  const registration = await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  if (stale()) return cancelled;
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToBytes(body.publicKey) as BufferSource,
    }));
  const result = await queueWrite(() => stale() ? cancelled : syncSubscription(subscription, watchlist, intervalMinutes));
  return stale() ? cancelled : result;
}

// Keep writes in order. A removal waits for any POST already sent and cancels queued syncs.
let pendingSync = Promise.resolve();
let syncRevision = 0;

function queueWrite<T>(write: () => T | Promise<T>) {
  const result = pendingSync.then(write);
  pendingSync = result.then(() => undefined, () => undefined);
  return result;
}

export function syncClosedAlerts(watchlist: WatchItem[], intervalMinutes: number, current: () => boolean = () => true): Promise<void> {
  const revision = ++syncRevision;
  const write = pendingSync.then(async () => {
    if (revision !== syncRevision) return;
    const subscription = await currentSubscription();
    if (!subscription || revision !== syncRevision || !current()) return;
    const error = await syncSubscription(subscription, watchlist, intervalMinutes);
    if (error) throw new Error(error);
  });
  pendingSync = write.catch(() => undefined);
  return write;
}

export function disableClosedAlerts(): Promise<string | null> {
  syncRevision++;
  return queueWrite(removeSubscription);
}

/** Keep the browser endpoint available for retries until the server confirms deletion. */
async function removeSubscription(): Promise<string | null> {
  const subscription = await currentSubscription().catch(() => null);
  if (!subscription?.endpoint) return "Could not read the browser subscription to confirm removal.";
  const response = await fetch("/api/push/unsubscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint: subscription.endpoint }),
  }).catch(() => null);
  if (!response?.ok || (await response.json().catch(() => null))?.ok !== true) {
    return "The server did not confirm removal. Alerts may still arrive.";
  }
  if (!await subscription.unsubscribe().catch(() => false)) {
    return "The server removed the subscription, but this browser could not unsubscribe.";
  }
  return null;
}

async function syncSubscription(subscription: PushSubscription, watchlist: WatchItem[], intervalMinutes: number): Promise<string | null> {
  const covered = pushWatchlist(watchlist);
  if (!covered) return "Could not sync an invalid watched section.";
  const res = await fetch("/api/push/subscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription: subscription.toJSON(), watchlist: covered, intervalMinutes }),
  });
  if (!res.ok) return "Could not save the push subscription.";
  return null;
}
