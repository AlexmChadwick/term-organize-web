"use client";

import { courseHref, sectionHref, SeatText } from "@/components/bits";
import { Button } from "@/components/ui";
import { useApp } from "@/lib/app-state";
import { keyId } from "@/lib/models";
import { disableClosedAlerts, enableClosedAlerts, pushConfigured } from "@/lib/push-client";
import { PUSH_WATCH_LIMIT } from "@/lib/watch-data";
import Link from "next/link";
import { useEffect, useState } from "react";

export default function WatchlistPage() {
  const { user, updateUser, unwatch, refreshWatchlist, termCode } = useApp();
  const [status, setStatus] = useState<string | null>(null);
  const [pushReady, setPushReady] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  useEffect(() => {
    void pushConfigured().then(setPushReady);
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
    void navigator.serviceWorker.ready
      .then((registration) => registration.pushManager.getSubscription())
      .then((subscription) => setSubscribed(!!subscription))
      .catch(() => setSubscribed(false));
  }, []);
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
      {status ? <p className="text-sm text-muted">{status}</p> : null}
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
          disabled={!pushReady}
          onChange={(event) => {
            const enabled = event.target.checked;
            if (!enabled) {
              updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, backgroundRefreshEnabled: false } }));
              setSubscribed(false);
              void disableClosedAlerts();
              setStatus("Closed-browser alerts are off.");
              return;
            }
            setStatus("Asking this browser for push…");
            void enableClosedAlerts(user.watchlist, user.preferences.watchlistIntervalMinutes).then((error) => {
              if (error) {
                setStatus(error);
                return;
              }
              setSubscribed(true);
              updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, backgroundRefreshEnabled: true, notificationsEnabled: true } }));
              setStatus("Closed-browser alerts are on.");
            });
          }}
        />
        Also alert when this browser is closed
      </label>
      {user.watchlist.length > PUSH_WATCH_LIMIT ? (
        <p className="text-sm text-warn" role="status">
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
