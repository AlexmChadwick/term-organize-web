"use client";

import { courseHref, sectionHref } from "@/components/bits";
import { Button } from "@/components/ui";
import { useApp } from "@/lib/app-state";
import { keyId } from "@/lib/models";
import { disableClosedAlerts, enableClosedAlerts, pushConfigured } from "@/lib/push-client";
import { watchlistDetail, watchlistStatus } from "@/lib/watchlist";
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
  const items = user.watchlist.filter((item) => item.termCode === termCode);
  const others = user.watchlist.filter((item) => item.termCode !== termCode);

  return (
    <div className="grid gap-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Seat alerts</h1>
          <p className="max-w-xl text-muted">
            While this tab is open, watched sections refresh on a timer. With Web Push configured, the same alert can arrive after you close the browser.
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
      <p role="status" aria-live="polite" aria-atomic="true" className="text-sm text-muted empty:sr-only">{status}</p>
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
              setStatus("This browser will get a seat alert even when it is closed.");
            });
          }}
        />
        Also alert when this browser is closed
      </label>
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
              {item.missing ? (
                <span className="font-semibold">{keyId(item.courseKey)} · CRN {item.crn}</span>
              ) : (
                <Link className="font-semibold underline" href={sectionHref(item.termCode, item.crn)}>
                  {keyId(item.courseKey)} · CRN {item.crn}
                </Link>
              )}
              <div className="text-sm text-muted">
                {item.sectionLabel} · {item.courseTitle}
              </div>
              <div className="text-sm">
                {watchlistDetail(watchlistStatus(item), item)}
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
