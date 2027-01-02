"use client";

import { courseHref, sectionHref, SeatText } from "@/components/bits";
import { Button } from "@/components/ui";
import { useApp } from "@/lib/app-state";
import { keyId } from "@/lib/models";
import { currentSubscription, disableClosedAlerts, enableClosedAlerts, pushConfigured, registeredSubscription } from "@/lib/push-client";
import { PUSH_WATCH_LIMIT } from "@/lib/watch-data";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

const ALERTS_ON = "Closed-browser alerts are on.";
const ALERTS_OFF = "Closed-browser alerts are off.";

export default function WatchlistPage() {
  const { user, currentUser, updateUser, unwatch, refreshWatchlist, termCode } = useApp();
  const [status, setStatus] = useState<string | null>(null);
  const [pushReady, setPushReady] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushStatus, setPushStatus] = useState("");
  const [pushError, setPushError] = useState<{ message: string; retryEnable: boolean } | null>(null);
  const syncPaused = subscribed && !user.preferences.backgroundRefreshEnabled;
  const mounted = useRef(false);
  const changing = useRef(false);
  const subscriptionRead = useRef(0);
  const turnedOn = useRef(false);
  const attempts = useRef(0);
  // An enabling attempt failed while this browser had no subscription.
  const failedWithoutSubscription = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    void pushConfigured().then(setPushReady).catch(() => setPushReady(false));
  }, []);
  useEffect(() => {
    turnedOn.current = user.preferences.backgroundRefreshEnabled;
    // Another tab can change the shared subscription. A change made here reports its own result.
    async function readSubscription() {
      if (changing.current) return;
      const read = ++subscriptionRead.current;
      const subscription = await currentSubscription().catch(() => undefined);
      if (subscription === undefined || read !== subscriptionRead.current) return;
      const active = !!subscription;
      setSubscribed(active);
      setPushStatus((message) => message === (active ? ALERTS_OFF : ALERTS_ON) ? "" : message);
      if (!active) setPushError((error) => error?.retryEnable ? error : null);
      // Alerts turned on since the last attempt here replace its error. Focus alone keeps it,
      // unless the attempt failed before any subscription existed and another tab has made one.
      else if (turnedOn.current || failedWithoutSubscription.current) setPushError(null);
      turnedOn.current = false;
      if (active) failedWithoutSubscription.current = false;
    }
    void readSubscription();
    window.addEventListener("focus", readSubscription);
    return () => window.removeEventListener("focus", readSubscription);
  }, [user.preferences.backgroundRefreshEnabled]);

  async function changeClosedAlerts(enabled: boolean) {
    changing.current = true;
    const attempt = ++attempts.current;
    turnedOn.current = false;
    failedWithoutSubscription.current = false;
    subscriptionRead.current++;
    setPushBusy(true);
    try {
      // Save the pause before attempting removal. A retry may already be paused.
      if (!enabled && currentUser().preferences.backgroundRefreshEnabled) {
        updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, backgroundRefreshEnabled: false } }));
      }
      setPushStatus(enabled ? "Asking this browser for push…" : "Turning off closed-browser alerts…");
      const { watchlistIntervalMinutes, backgroundRefreshEnabled } = user.preferences;
      const error = enabled
        ? await enableClosedAlerts(user.watchlist, watchlistIntervalMinutes, () => {
            const current = currentUser();
            return mounted.current && current.watchlist === user.watchlist &&
              current.preferences.backgroundRefreshEnabled === backgroundRefreshEnabled &&
              current.preferences.watchlistIntervalMinutes === watchlistIntervalMinutes;
          }).catch(() => "Could not enable closed-browser alerts. Try again.")
        : await disableClosedAlerts().catch(() => "Could not confirm removal.");
      if (error) {
        setPushStatus("");
        setPushError({ message: error, retryEnable: enabled });
        // Not awaited, so the error and controls never wait on the browser.
        // A failed lookup is unknown, so the error stays on any later read.
        if (enabled) {
          void registeredSubscription().then((subscription) => {
            if (attempt === attempts.current) failedWithoutSubscription.current = subscription === null;
          }).catch(() => undefined);
        }
        return;
      }

      // The browser subscription exists even if saving the local preferences fails.
      setSubscribed(enabled);
      if (enabled) {
        updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, backgroundRefreshEnabled: true, notificationsEnabled: true } }));
      }
      setPushError(null);
      setPushStatus(enabled ? ALERTS_ON : ALERTS_OFF);
    } catch {
      setPushStatus("");
      const message = enabled ? "Could not save alert settings." : "Could not pause watchlist sync.";
      setPushError({ message: message + " Alerts may still arrive. Check browser storage and try again.", retryEnable: enabled });
    } finally {
      changing.current = false;
      setPushBusy(false);
    }
  }

  const covered = new Set(user.watchlist.slice(0, PUSH_WATCH_LIMIT));
  const items = user.watchlist.filter((item) => item.termCode === termCode);
  const others = user.watchlist.filter((item) => item.termCode !== termCode);

  return (
    <div className="grid gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Seat alerts</h1>
          <p className="max-w-xl text-muted">
            With automatic checks on, watched sections refresh on a timer while this tab is open. Web Push can cover the first {PUSH_WATCH_LIMIT} sections across all terms after you close the browser. New watches go first.
          </p>
        </div>
        <Button
          type="button"
          onClick={() => {
            setStatus("Checking Banner…");
            void refreshWatchlist().then((message) => setStatus(message ?? "Checked. No new openings."));
          }}
        >
          Check now
        </Button>
      </header>
      <p role="status" aria-label="Seat check" className="text-sm text-muted empty:sr-only">{status}</p>
      <label className="label flex-row items-center gap-2">
        <input
          type="checkbox"
          checked={user.preferences.notificationsEnabled}
          onChange={(event) => {
            const enabled = event.target.checked;
            if (enabled && typeof Notification !== "undefined" && Notification.permission !== "granted") {
              void Notification.requestPermission().then((permission) => {
                updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, notificationsEnabled: permission === "granted" } }));
              });
              return;
            }
            updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, notificationsEnabled: enabled } }));
          }}
        />
        Browser notifications
      </label>
      <label className="label flex-row items-center gap-2">
        <input
          type="checkbox"
          checked={subscribed}
          disabled={pushBusy || (!pushReady && !subscribed)}
          onChange={(event) => void changeClosedAlerts(event.target.checked)}
        />
        Also alert when this browser is closed
      </label>
      {pushStatus ? <p role="status" className="text-sm text-muted">{pushStatus}</p> : null}
      {pushError || syncPaused ? (
        <div className="text-sm text-warn">
          <p role="alert">
            {!pushBusy && (pushError?.message ?? "This browser still has a subscription.")}
            {!pushBusy && syncPaused && " Watchlist sync is paused."}
          </p>
          <Button type="button" variant="ghost" disabled={pushBusy} onClick={() => void changeClosedAlerts(pushError?.retryEnable ?? false)}>
            {pushError?.retryEnable ? "Retry enabling" : "Retry removal"}
          </Button>
        </div>
      ) : null}
      {user.watchlist.length > PUSH_WATCH_LIMIT ? (
        <p className="text-sm text-warn" role="status" aria-label="Closed-browser alert coverage">
          Closed-browser alerts cover only the first {PUSH_WATCH_LIMIT} of your {user.watchlist.length} watched sections across all terms.
        </p>
      ) : null}
      {!pushReady ? (
        <p className="text-sm text-muted">
          Closed-browser alerts need VAPID keys on the server. Generate a pair with <code>npx web-push generate-vapid-keys</code> and set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT. See the README.
        </p>
      ) : null}
      {!items.length && !others.length ? <p className="state text-muted">Open a section and choose Watch seats. Full sections are the useful ones.</p> : null}
      <ul className="grid gap-2">
        {items.map((item) => (
          <li key={item.crn} className="card flex flex-wrap items-center justify-between gap-3 p-4">
            <div>
              <Link className="font-semibold underline" href={sectionHref(item.termCode, item.crn)}>
                {keyId(item.courseKey)} · CRN {item.crn}
              </Link>
              {subscribed || user.watchlist.length >= PUSH_WATCH_LIMIT ? (
                covered.has(item)
                  ? <p className="text-sm text-muted">Within the closed-browser alert limit</p>
                  : <p className="text-sm text-warn">Outside the closed-browser alert limit</p>
              ) : null}
              <div className="text-sm text-muted">
                {item.sectionLabel} · {item.courseTitle}
              </div>
              <div className="text-sm">
                <SeatText remaining={item.lastSeatsRemaining} capacity={item.seatCapacity} />
                {item.notifyOnWaitlist ? ` · waitlist spots last seen ${item.lastWaitlistRemaining}` : ""}
              </div>
              <Link className="text-sm underline" href={courseHref(item.termCode, item.courseKey)}>
                Course page
              </Link>
            </div>
            <Button variant="ghost" type="button" onClick={() => unwatch(item.crn)}>
              Remove
            </Button>
          </li>
        ))}
      </ul>
      {others.length ? <p className="text-sm text-muted">{others.length} watched sections belong to other terms. Switch the term in the header to see them.</p> : null}
    </div>
  );
}
