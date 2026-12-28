"use client";

import { courseHref, sectionHref, SeatText } from "@/components/bits";
import { Button } from "@/components/ui";
import { useApp } from "@/lib/app-state";
import { keyId } from "@/lib/models";
import { disableClosedAlerts, enableClosedAlerts, pushConfigured } from "@/lib/push-client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

export default function WatchlistPage() {
  const { user, updateUser, unwatch, refreshWatchlist, termCode } = useApp();
  const checkButton = useRef<HTMLButtonElement>(null);
  const sectionLinks = useRef<(HTMLAnchorElement | null)[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [pushReady, setPushReady] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  useEffect(() => {
    void pushConfigured().then(setPushReady).catch(() => setPushReady(false));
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
          ref={checkButton}
          type="button"
          onClick={() => {
            setStatus("Checking Banner…");
            void refreshWatchlist()
              .then((message) => setStatus(message ?? "Checked. No new openings."))
              .catch(() => setStatus("Could not finish the seat check."));
          }}
        >
          Check now
        </Button>
      </header>
      <p role="status" className="text-sm text-muted empty:sr-only">{status}</p>
      <label className="label flex-row items-center gap-2">
        <input
          type="checkbox"
          checked={user.preferences.notificationsEnabled}
          onChange={(event) => {
            const enabled = event.target.checked;
            if (enabled && typeof Notification === "undefined") {
              setStatus("This browser cannot show notifications.");
              return;
            }
            if (enabled && Notification.permission !== "granted") {
              void Notification.requestPermission().then((permission) => {
                updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, notificationsEnabled: permission === "granted" } }));
                setStatus(permission === "granted" ? "Browser notifications are on." : "Notification permission was not granted.");
              }).catch(() => setStatus("Could not request notification permission."));
              return;
            }
            updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, notificationsEnabled: enabled } }));
            setStatus(enabled ? "Browser notifications are on." : "Browser notifications are off.");
          }}
        />
        Browser notifications
      </label>
      <label className="label flex-row items-center gap-2">
        <input
          type="checkbox"
          checked={subscribed}
          disabled={!pushReady}
          aria-describedby={!pushReady ? "push-requirements" : undefined}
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
            }).catch(() => setStatus("Could not enable closed-browser alerts."));
          }}
        />
        Also alert when this browser is closed
      </label>
      {!pushReady ? (
        <p id="push-requirements" className="text-sm text-muted">
          Closed-browser alerts need VAPID keys on the server. Generate a pair with <code>npx web-push generate-vapid-keys</code> and set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT. See the README.
        </p>
      ) : null}
      {!items.length && !others.length ? <p className="state text-muted">Open a section and choose Watch seats. Full sections are the useful ones.</p> : null}
      <ul className="grid gap-2">
        {items.map((item, index) => (
          <li key={item.crn} className="card flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="min-w-0">
              <Link
                ref={(link) => { sectionLinks.current[index] = link; }}
                className="font-semibold underline"
                href={sectionHref(item.termCode, item.crn)}
              >
                {keyId(item.courseKey)} · CRN {item.crn}
              </Link>
              <div className="text-sm text-muted">
                {item.sectionLabel} · {item.courseTitle}
              </div>
              <div className="text-sm">
                <SeatText remaining={item.lastSeatsRemaining} capacity={item.seatCapacity} />
                {item.notifyOnWaitlist ? ` · waitlist spots last seen ${item.lastWaitlistRemaining}` : ""}
              </div>
              <Link className="text-sm underline" href={courseHref(item.termCode, item.courseKey)}>
                Course page<span className="sr-only"> for {keyId(item.courseKey)}, CRN {item.crn}</span>
              </Link>
            </div>
            <Button
              variant="ghost"
              type="button"
              aria-label={`Remove ${keyId(item.courseKey)}, CRN ${item.crn} from seat alerts`}
              onClick={() => {
                const next = sectionLinks.current[index + 1] ?? sectionLinks.current[index - 1] ?? checkButton.current;
                next?.focus();
                unwatch(item.crn);
                setStatus(`Removed ${keyId(item.courseKey)}, CRN ${item.crn} from seat alerts.`);
              }}
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
      {others.length ? <p className="text-sm text-muted">{others.length} watched sections belong to other terms. Switch the term in the header to see them.</p> : null}
    </div>
  );
}
