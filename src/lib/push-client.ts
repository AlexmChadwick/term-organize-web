"use client";

import type { WatchItem } from "@/lib/user";
import type { WatchAlert } from "@/lib/watchlist";
import { isPushRevision, pushPayload } from "./push-logic";
import { isWatchItem } from "./watch-validation";

export async function displayWatchAlert(alert: WatchAlert): Promise<void> {
  const { title, body, url } = pushPayload(alert);
  // ready may never resolve if registration failed. Only use an active worker.
  const registration = await activeRegistration();
  if (registration) {
    await registration.showNotification(title, { body, data: { url } });
    return;
  }
  const notification = new Notification(title, { body });
  notification.onclick = () => {
    notification.close();
    window.focus();
    window.location.assign(url);
  };
}

export async function pushConfigured(): Promise<boolean> {
  const res = await fetch("/api/push/vapid");
  if (!res.ok) return false;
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

const syncTimeout = 5_000;

async function bounded<T>(job: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      job,
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), syncTimeout); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function activeRegistration() {
  if (!navigator.serviceWorker?.getRegistration) return null;
  const registration = await bounded(navigator.serviceWorker.getRegistration()).catch(() => null);
  return registration?.active ? registration : null;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!("PushManager" in window)) return null;
  const registration = await activeRegistration();
  return registration ? bounded(registration.pushManager.getSubscription()) : null;
}

// The site has one worker subscription. Queue before even looking it up, since
// two getSubscription calls can finish in the opposite order to the edits.
let updates = Promise.resolve();
let lastRevision = 0;
const revisionKey = "term-organize.push-revision";

function nextRevision() {
  lastRevision = Math.max(Date.now(), lastRevision + 1);
  try {
    const saved = Number(localStorage.getItem(revisionKey));
    if (isPushRevision(saved)) lastRevision = Math.max(lastRevision, saved + 1);
    localStorage.setItem(revisionKey, String(lastRevision));
  } catch {
    // Storage may be unavailable. Still order all changes in this tab.
  }
  return lastRevision;
}

function queueUpdate<T>(change: (revision: number) => Promise<T>): Promise<T> {
  const revision = nextRevision();
  const result = updates.then(() => change(revision));
  updates = result.then(() => undefined, () => undefined);
  return result;
}

/** Turns on Web Push and stores the watched sections on this server. Returns an error string, or null. */
export async function enableClosedAlerts(watchlist: WatchItem[], intervalMinutes: number): Promise<string | null> {
  const failed = "Could not save the push subscription.";
  return queueUpdate(async revision => {
    const res = await fetch("/api/push/vapid", { signal: AbortSignal.timeout(syncTimeout) });
    const body = (await res.json()) as { configured?: boolean; publicKey?: string | null } | null;
    if (!body?.configured || !body.publicKey) return "Web Push is not configured on this server.";
    if (typeof Notification === "undefined") return "This browser cannot show notifications.";
    const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
    if (permission !== "granted") return "Notifications are blocked in this browser.";
    const registration = await activeRegistration();
    if (!registration) return "The notification worker is not active. Try again later.";
    const existing = await registration.pushManager.getSubscription();
    const subscription = existing ?? await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToBytes(body.publicKey) as BufferSource,
    });
    const saved = await syncSubscription(subscription, watchlist, intervalMinutes, revision);
    return saved ? null : failed;
  }).catch(() => failed);
}

export async function syncClosedAlerts(watchlist: WatchItem[], intervalMinutes: number): Promise<WatchItem[] | null> {
  if (!navigator.serviceWorker || !("PushManager" in window)) return null;
  return bounded(queueUpdate(async revision => {
    const subscription = await currentSubscription();
    return subscription ? syncSubscription(subscription, watchlist, intervalMinutes, revision) : null;
  })).catch(() => null);
}

export async function disableClosedAlerts(): Promise<void> {
  await queueUpdate(async revision => {
    const subscription = await currentSubscription();
    if (!subscription) return;
    const endpoint = subscription.endpoint;
    await subscription.unsubscribe().catch(() => undefined);
    await fetch("/api/push/unsubscribe", {
      method: "POST",
      signal: AbortSignal.timeout(syncTimeout),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint, revision }),
    });
  }).catch(() => undefined);
}

async function syncSubscription(subscription: PushSubscription, watchlist: WatchItem[], intervalMinutes: number, revision: number) {
  const res = await fetch("/api/push/subscribe", {
    method: "POST",
    signal: AbortSignal.timeout(syncTimeout),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription: subscription.toJSON(), watchlist, intervalMinutes, revision }),
  });
  if (!res.ok) return null;
  const body = await res.json();
  return Array.isArray(body?.watchlist) && body.watchlist.every(isWatchItem) ? body.watchlist as WatchItem[] : null;
}
