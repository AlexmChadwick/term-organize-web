"use client";

import { courseHref, sectionHref } from "@/components/bits";
import { Button } from "@/components/ui";
import { useApp } from "@/lib/app-state";
import { keyId } from "@/lib/models";
import { enableClosedAlerts, hasPushEnrollment, pendingRemoval, pushConfigured, readPushState } from "@/lib/push-client";
import { watchlistDetail, watchlistStatus } from "@/lib/watchlist";
import Link from "next/link";
import { useEffect, useState } from "react";

export default function WatchlistPage() {
  const { user, updateUser, unwatch, refreshWatchlist, watchCheckStatus, checkingWatches, termCode, retryRemoval, removeClosedAlerts } = useApp();
  const [status, setStatus] = useState<string | null>(null);
  const [pushReady, setPushReady] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(true);
  const [retryEnrollment, setRetryEnrollment] = useState(false);
  useEffect(() => {
    void pushConfigured().then(setPushReady).catch(() => setPushReady(false));
  }, []);
  useEffect(() => {
    if (retryRemoval) {
      setRetryEnrollment(false);
      setPushBusy(false);
      return;
    }
    let cancelled = false;
    void readPushState().then(result => {
      if (cancelled) return;
      setSubscribed(result.status === "shared");
      setRetryEnrollment(result.status === "missing" || result.status === "unavailable");
      setPushBusy(false);
    });
    return () => { cancelled = true; };
  }, [retryRemoval]);

  async function changeClosedAlerts(enabled: boolean) {
    setPushBusy(true);
    try {
      if (!enabled) {
        setStatus("Turning off closed-browser alerts…");
        const result = await removeClosedAlerts();
        if (result === "unavailable") {
          setStatus("Could not look up the browser subscription. Closed-browser alerts may still be active.");
        } else if (result === "removed" || result === "absent") {
          setRetryEnrollment(false);
          setSubscribed(false);
          setStatus(result === "absent" ? "This browser has no push subscription." : "Closed-browser alerts are off.");
        } else {
          setStatus(result === "replaced" ? "Previous subscription removed." : null);
        }
        return;
      }
      setStatus("Asking this browser for push…");
      const error = await enableClosedAlerts();
      if (error) {
        setStatus(error);
        setRetryEnrollment(hasPushEnrollment() && !pendingRemoval());
        return;
      }
      setRetryEnrollment(false);
      setSubscribed(true);
      updateUser(prev => ({ ...prev, preferences: { ...prev.preferences, backgroundRefreshEnabled: true, notificationsEnabled: true } }));
      setStatus("Closed-browser alerts are enabled.");
    } finally {
      setPushBusy(false);
    }
  }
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
          disabled={checkingWatches}
          onClick={() => void refreshWatchlist()}
        >
          {checkingWatches ? "Checking Banner…" : "Check now"}
        </Button>
      </header>
      <p data-watch-status role="status" aria-live="polite" aria-atomic="true" className="text-sm text-muted empty:sr-only">{watchCheckStatus}</p>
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
          checked={subscribed || retryRemoval}
          aria-describedby={retryRemoval ? "pending-removal" : undefined}
          disabled={pushBusy || retryRemoval || (!pushReady && !subscribed)}
          onChange={(event) => void changeClosedAlerts(event.target.checked)}
        />
        Also alert when this browser is closed
      </label>
      <p aria-live="polite" aria-atomic="true" className="text-sm text-muted empty:sr-only">{status}</p>
      {user.watchSyncPending && user.preferences.backgroundRefreshEnabled && (subscribed || retryEnrollment) && !retryRemoval ? (
        <p role="alert" className="text-sm">Watchlist changes are pending. Removed sections may still send alerts until the server confirms the update. This tab will retry automatically.</p>
      ) : null}
      {retryEnrollment ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-sm">Could not confirm closed-browser alerts with the server.</p>
          <Button type="button" disabled={pushBusy || !pushReady} onClick={() => void changeClosedAlerts(true)}>Retry enrollment</Button>
          <Button type="button" disabled={pushBusy} onClick={() => void changeClosedAlerts(false)}>Remove subscription</Button>
        </div>
      ) : null}
      {retryRemoval ? (
        <div className="flex flex-wrap items-center gap-2">
          <p id="pending-removal" role="alert" className="text-sm">Could not confirm removal. Closed-browser alerts may still be active.</p>
          <Button type="button" disabled={pushBusy} onClick={() => void changeClosedAlerts(false)}>Retry removal</Button>
        </div>
      ) : null}
      {!pushReady ? (
        <p className="text-sm text-muted">
          Closed-browser alerts need VAPID keys on the server. Generate a pair with <code>npx web-push generate-vapid-keys</code> and set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY. VAPID_SUBJECT is optional. See the README.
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
