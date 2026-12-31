"use client";

import { courseHref, sectionHref, SeatText } from "@/components/bits";
import { RequestNotice } from "@/components/request-notice";
import { Button } from "@/components/ui";
import { useApp } from "@/lib/app-state";
import { keyId } from "@/lib/models";
import type { WatchItem } from "@/lib/user";
import { watchlistDetail, watchlistStatus } from "@/lib/watchlist";
import { disableClosedAlerts, enableClosedAlerts, pushConfigured } from "@/lib/push-client";
import { PUSH_WATCH_LIMIT } from "@/lib/watch-data";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

export default function WatchlistPage() {
  const { user, currentUser, updateUser, unwatch, refreshWatchlist, watchCheck, alertSync, retryAlertSync, termCode } = useApp();
  const [pushReady, setPushReady] = useState<boolean | "loading" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [subscribed, setSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushStatus, setPushStatus] = useState("");
  const [removalError, setRemovalError] = useState("");
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setPushReady("loading");
    void pushConfigured(controller.signal).then(setPushReady).catch(() => {
      if (!controller.signal.aborted) setPushReady("error");
    });
    return () => controller.abort();
  }, [attempt]);
  useEffect(() => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
    void navigator.serviceWorker.ready
      .then((registration) => registration.pushManager.getSubscription())
      .then((subscription) => setSubscribed(!!subscription))
      .catch(() => setSubscribed(false));
  }, []);

  async function changeClosedAlerts(enabled: boolean) {
    setPushBusy(true);
    if (enabled) {
      setRemovalError("");
      setPushStatus("Asking this browser for push…");
      const { watchlistIntervalMinutes, backgroundRefreshEnabled } = user.preferences;
      const error = await enableClosedAlerts(user.watchlist, watchlistIntervalMinutes, () => {
        const current = currentUser();
        return mounted.current && current.watchlist === user.watchlist &&
          current.preferences.backgroundRefreshEnabled === backgroundRefreshEnabled &&
          current.preferences.watchlistIntervalMinutes === watchlistIntervalMinutes;
      })
        .catch(() => "Could not enable closed-browser alerts. Try again.");
      if (error) setPushStatus(error);
      else {
        setSubscribed(true);
        updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, backgroundRefreshEnabled: true, notificationsEnabled: true } }));
        setPushStatus("Closed-browser alerts are on.");
      }
    } else {
      updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, backgroundRefreshEnabled: false } }));
      setPushStatus("Turning off closed-browser alerts…");
      const error = await disableClosedAlerts().catch(() => "Could not confirm removal.");
      if (error) {
        setPushStatus("");
        setRemovalError(error);
      } else {
        setRemovalError("");
        setSubscribed(false);
        setPushStatus("Closed-browser alerts are off.");
      }
    }
    setPushBusy(false);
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
        <Button type="button" onClick={() => void refreshWatchlist()} disabled={!user.watchlist.length || watchCheck?.state === "loading"}>
          Check now
        </Button>
      </header>
      {watchCheck && user.watchlist.length > 0 && (watchCheck.state === "done" ? (
        <p role="status" aria-label="Seat check" className="text-sm text-muted">{watchCheck.message}</p>
      ) : (
        <RequestNotice message={watchCheck.message} pending={watchCheck.state === "loading"} retry={refreshWatchlist} label="Retry seat check" statusLabel="Seat check" />
      ))}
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
          disabled={pushBusy || (pushReady !== true && !subscribed)}
          onChange={(event) => void changeClosedAlerts(event.target.checked)}
        />
        Also alert when this browser is closed
      </label>
      {alertSync ? (
        <RequestNotice
          pending={alertSync === "retrying"}
          message={alertSync === "retrying"
            ? "Updating closed-browser alerts..."
            : "Could not update closed-browser alerts. The server may still have an older watchlist, seat counts or check interval."}
          label="Retry alert sync"
          retry={retryAlertSync}
        />
      ) : null}
      {pushStatus ? <p role="status" className="text-sm text-muted">{pushStatus}</p> : null}
      {removalError || (subscribed && !pushBusy && !user.preferences.backgroundRefreshEnabled) ? (
        <div role="alert" className="text-sm text-warn">
          <p>{removalError || "This browser still has a subscription."} Watchlist sync is paused.</p>
          <Button type="button" variant="ghost" disabled={pushBusy} onClick={() => void changeClosedAlerts(false)}>Retry removal</Button>
        </div>
      ) : null}
      {user.watchlist.length > PUSH_WATCH_LIMIT ? (
        <p className="text-sm text-warn" role="status" aria-label="Closed-browser alert coverage">
          Closed-browser alerts cover only the first {PUSH_WATCH_LIMIT} of your {user.watchlist.length} watched sections across all terms.
        </p>
      ) : null}
      {typeof pushReady === "string" ? (
        <RequestNotice
          pending={pushReady === "loading"}
          background
          message={pushReady === "loading" ? "Checking closed-browser alert settings..." : "Could not load closed-browser alert settings."}
          label="Retry alert settings"
          retry={() => setAttempt((value) => value + 1)}
        />
      ) : !pushReady ? (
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
              {!covered.has(item) ? <p className="text-sm text-warn">Outside the closed-browser alert limit</p> : null}
              <div className="text-sm text-muted">
                {item.sectionLabel} · {item.courseTitle}
              </div>
              <div className="text-sm">
                <WatchedSeats item={item} />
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

function WatchedSeats({ item }: { item: WatchItem }) {
  const status = watchlistStatus(item, item.isMissing === true);
  if (status === "missing") return watchlistDetail(status, item);
  return (
    <>
      <SeatText remaining={item.lastSeatsRemaining} capacity={item.seatCapacity} />
      {item.notifyOnWaitlist ? ` · waitlist spots last seen ${item.lastWaitlistRemaining}` : ""}
    </>
  );
}
