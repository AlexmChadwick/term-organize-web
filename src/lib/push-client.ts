"use client";

import { loadUserData, saveUserData, watchId, type WatchItem } from "@/lib/user";
import { reconcileWatchChecks, type WatchAlert } from "@/lib/watchlist";
import { isPushRevision, isReceipt, pushPayload, type DeliveryReceipt } from "./push-logic";
import { sameWatchBaseline } from "./watch-refresh";
import { isWatchItem } from "./watch-validation";

export async function displayWatchAlert(alert: WatchAlert, check: WatchItem): Promise<boolean> {
  const { title, body, url } = pushPayload(alert);
  // ready may never resolve if registration failed. Only use an active worker.
  const registration = await activeRegistration();
  const current = loadUserData().watchlist.find(item => watchId(item) === watchId(alert));
  if (!sameWatchBaseline(current, check)) return false;
  if (registration) {
    return await bounded(registration.showNotification(title, { body, data: { url } }).then(() => true)) === true;
  }
  const notification = new Notification(title, { body });
  notification.onclick = () => {
    notification.close();
    window.focus();
    window.location.assign(url);
  };
  return await bounded(new Promise<boolean>(resolve => {
    notification.onshow = () => resolve(true);
    notification.onerror = () => resolve(false);
  })) === true;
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

// The default refresh preference is also true on browsers that never enrolled.
// Keep evidence of a possible server subscription out of portable backups.
const enrollmentKey = "term-organize.push-enrollment";

export function hasPushEnrollment() {
  return !!localStorage.getItem(enrollmentKey) || !!pendingRemoval();
}

async function lookupSubscription() {
  if (!("PushManager" in window)) return null;
  const registration = await activeRegistration();
  if (!registration) return null;
  return { subscription: await registration.pushManager.getSubscription() };
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const lookup = await bounded(lookupSubscription()).catch(() => null);
  if (!lookup && hasPushEnrollment()) throw new Error("Could not confirm browser subscription.");
  return lookup?.subscription ?? null;
}

// The site has one worker subscription. Queue before even looking it up, since
// two getSubscription calls can finish in the opposite order to the edits.
let updates = Promise.resolve();
let lastRevision = 0;
const revisionKey = "term-organize.push-revision";

export function nextRevision() {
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

function queueUpdate<T>(change: () => Promise<T>): Promise<T> {
  const result = updates.then(change);
  updates = result.then(() => undefined, () => undefined);
  return result;
}

/** Turns on Web Push and stores the watched sections on this server. Returns an error string, or null. */
export async function enableClosedAlerts(): Promise<string | null> {
  const failed = "Could not save the push subscription.";
  const revision = nextRevision();
  return queueUpdate(async () => {
    if (pendingRemoval()) return "Finish removing closed-browser alerts before enabling them again.";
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
    const current = await requestChecks(subscription);
    const { watchlist, preferences, watchRevision } = loadUserData();
    const saved = await syncSubscription(subscription, watchlist, preferences.watchlistIntervalMinutes, revision, current?.revision ?? 0);
    if (!saved || pendingRemoval() || Number(localStorage.getItem(disabledKey)) > revision) return failed;
    const latest = loadUserData();
    if (latest.watchRevision === watchRevision) {
      saveUserData({ ...latest, watchSyncPending: undefined, watchlist: reconcileWatchChecks(latest.watchlist, saved) });
    }
    return null;
  }).catch(() => failed);
}

interface PushChecks {
  revision: number;
  watchlist: WatchItem[];
  accepted: string[];
  tokens?: Record<string, string>;
}

function issuedWatchlist(value: unknown): value is WatchItem[] {
  return Array.isArray(value) && value.every(item => isWatchItem(item) && item.checkVersion !== undefined);
}

async function requestChecks(subscription: PushSubscription, checks?: WatchItem[], receipts?: DeliveryReceipt[]): Promise<PushChecks | null> {
  // This also covers subscriptions created before enrollment tracking, and a
  // first save whose response never reaches the browser.
  const readingEnrollment = !checks && !receipts;
  if (readingEnrollment && !localStorage.getItem(enrollmentKey)) localStorage.setItem(enrollmentKey, "attempted");
  const res = await fetch("/api/push/check", {
    method: "POST",
    signal: AbortSignal.timeout(syncTimeout),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription: subscription.toJSON(), checks, receipts }),
  });
  // A generic proxy or routing error says nothing about server membership.
  if (res.status === 404 && (await res.json())?.missing === true) return null;
  if (!res.ok) throw new Error("Could not check the push subscription.");
  const body = await res.json();
  if ((body?.revision !== 0 && !isPushRevision(body?.revision)) ||
      !issuedWatchlist(body.watchlist) ||
      !Array.isArray(body.accepted) || !body.accepted.every((id: unknown) => typeof id === "string") ||
      (body.tokens !== undefined && (!body.tokens || typeof body.tokens !== "object" || Array.isArray(body.tokens) ||
        !Object.entries(body.tokens).every(([id, token]) => isReceipt({ id, token, delivered: false }))))) {
    throw new Error("Invalid seat check response.");
  }
  if (readingEnrollment) localStorage.setItem(enrollmentKey, "confirmed");
  return body;
}

type PushState =
  | { status: "local" | "missing" | "unavailable" }
  | { status: "shared"; snapshot: PushChecks };

/** A browser subscription alone cannot confirm enrollment on this server. */
export async function readPushState(checks?: WatchItem[], receipts?: DeliveryReceipt[]): Promise<PushState> {
  const result = await bounded(queueUpdate(async (): Promise<PushState> => {
    const subscription = await currentSubscription();
    if (!subscription) return { status: "local" };
    const snapshot = await requestChecks(subscription, checks, receipts);
    return snapshot ? { status: "shared", snapshot } : { status: "missing" };
  })).catch(() => null);
  return result ?? { status: hasPushEnrollment() ? "unavailable" : "local" };
}

function sameMembership(local: WatchItem[], saved: WatchItem[]) {
  return Math.min(local.length, 40) === saved.length && saved.every((item, i) =>
    watchId(local[i]) === watchId(item) && local[i].addedAt === item.addedAt);
}

/** A missing subscription requires explicit enrollment. Never create one during an edit. */
export async function syncClosedAlerts(revision: number): Promise<WatchItem[] | "inactive" | null> {
  return queueUpdate(async () => {
    if (pendingRemoval() || loadUserData().watchRevision !== revision) return "inactive" as const;
    const subscription = await currentSubscription();
    if (!subscription) return "inactive" as const;
    const current = await requestChecks(subscription);
    const { watchRevision, watchlist, preferences } = loadUserData();
    if (!current || revision !== watchRevision || !preferences.backgroundRefreshEnabled || pendingRemoval()) return "inactive" as const;
    // A previous POST may have succeeded even when the response was lost.
    if (current.revision >= revision) return sameMembership(watchlist, current.watchlist) ? current.watchlist : null;
    return syncSubscription(subscription, watchlist, preferences.watchlistIntervalMinutes, revision, current.revision);
  }).catch(() => null);
}

/** Retry while a tab is open, independently of the seat timer or the number of watches. */
export function retryUntilConfirmed(attempt: () => Promise<boolean>, immediate = true) {
  let delay = 2_000;
  let timer: number | undefined;
  let done = false;
  let busy = false;
  function stop() {
    done = true;
    window.clearTimeout(timer);
    window.removeEventListener("online", run);
  }
  function schedule() {
    timer = window.setTimeout(run, delay);
    delay = Math.min(delay * 2, 60_000);
  }
  async function run() {
    if (busy || done) return;
    window.clearTimeout(timer);
    busy = true;
    const confirmed = await attempt().catch(() => false);
    busy = false;
    if (confirmed) stop();
    else if (!done) schedule();
  }
  window.addEventListener("online", run);
  if (immediate) void run();
  else schedule();
  return stop;
}

export const removalKey = "term-organize.pending-unsubscribe";
const disabledKey = "term-organize.push-disabled-revision";

export function pendingRemoval(): string | null {
  const endpoint = localStorage.getItem(removalKey);
  return endpoint?.startsWith("https://") ? endpoint : null;
}

interface RemovalResult {
  browserRemoved: boolean;
  serverRemoved: boolean;
  replaced?: boolean;
  /** The lookup succeeded and this browser has no push subscription. */
  absent?: boolean;
}

async function removeFromServer(endpoint: string, revision: number): Promise<boolean> {
  const res = await fetch("/api/push/unsubscribe", {
    method: "POST",
    signal: AbortSignal.timeout(syncTimeout),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint, revision }),
  });
  return res.ok && (await res.json())?.ok === true;
}

export async function disableClosedAlerts(): Promise<RemovalResult> {
  const revision = nextRevision();
  localStorage.setItem(disabledKey, String(revision));
  return queueUpdate(async () => {
    // A timeout or failed lookup cannot confirm that the browser is unsubscribed.
    const lookup = await bounded(lookupSubscription()).catch(() => null);
    const subscription = lookup?.subscription;
    const endpoint = pendingRemoval() ?? subscription?.endpoint;
    if (!endpoint) {
      if (subscription !== null) return { browserRemoved: false, serverRemoved: false };
      // Nothing to unsubscribe here and no endpoint to ask the server about.
      localStorage.removeItem(enrollmentKey);
      return { browserRemoved: true, serverRemoved: false, absent: true };
    }
    // Persist only the endpoint, outside exported user data, before the browser
    // can lose it. A reload can then retry a failed server removal.
    localStorage.setItem(removalKey, endpoint);
    const [browserRemoved, serverRemoved] = await Promise.all([
      subscription?.endpoint === endpoint
        ? bounded(Promise.resolve().then(() => subscription.unsubscribe())).then(removed => removed === true).catch(() => false)
        : subscription === null,
      removeFromServer(endpoint, revision).catch(() => false),
    ]);
    const replaced = subscription && subscription.endpoint !== endpoint;
    if (serverRemoved && (browserRemoved || replaced)) {
      localStorage.removeItem(removalKey);
      if (replaced) return { browserRemoved, serverRemoved, replaced };
      localStorage.removeItem(enrollmentKey);
    }
    return { browserRemoved, serverRemoved };
  }).catch(() => ({ browserRemoved: false, serverRemoved: false }));
}

async function syncSubscription(subscription: PushSubscription, watchlist: WatchItem[], intervalMinutes: number, revision: number, baseRevision: number) {
  const res = await fetch("/api/push/subscribe", {
    method: "POST",
    signal: AbortSignal.timeout(syncTimeout),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription: subscription.toJSON(), watchlist, intervalMinutes, revision, baseRevision }),
  });
  if (!res.ok) return null;
  const body = await res.json();
  if (body?.ok !== true || !issuedWatchlist(body.watchlist) || !sameMembership(watchlist, body.watchlist)) return null;
  localStorage.setItem(enrollmentKey, "confirmed");
  return body.watchlist;
}
