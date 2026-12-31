"use client";

/**
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Button, Modal, Select, TextInput } from "@/components/ui";
import { useApp, type ThemeChoice } from "@/lib/app-state";
import { decodeBackup, type DecodedBackup } from "@/lib/backup-import";
import { SOURCE_URL } from "@/lib/legal";
import { emptyUserData, serializeUserData, type UserData } from "@/lib/user";
import { PUSH_WATCH_LIMIT } from "@/lib/watch-data";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

const MAX_BACKUP_MIB = 16;

export default function SettingsPage() {
  const { user, currentUser, updateUser, replaceUser, theme, setTheme, termCode, catalogStatus, rebuildTerm, ready } = useApp();
  const [notice, setNotice] = useState<string | null>(null);
  const [eraseOpen, setEraseOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const fileRead = useRef(0);
  useEffect(() => () => { fileRead.current++; }, []);
  const [backup, setBackup] = useState<DecodedBackup | null>(null);
  const prefs = user.preferences;

  function download() {
    const blob = new Blob([serializeUserData(user, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "term-organize-data.json";
    link.click();
    URL.revokeObjectURL(url);
  }

  function cancelImport() {
    fileRead.current++;
    setBackup(null);
    setNotice("Import canceled. Your data is unchanged.");
  }

  function importData({ data, removed }: DecodedBackup, useBackupWatches: boolean) {
    const current = currentUser();
    const watchlist = useBackupWatches ? data.watchlist : current.watchlist;
    // Alert permissions, polling and push enrollment belong to this browser.
    const saved = replaceUser({
      ...data,
      watchlist,
      preferences: {
        ...data.preferences,
        autoRefreshSeats: current.preferences.autoRefreshSeats,
        watchlistIntervalMinutes: current.preferences.watchlistIntervalMinutes,
        notificationsEnabled: current.preferences.notificationsEnabled,
        backgroundRefreshEnabled: current.preferences.backgroundRefreshEnabled,
      },
    }, removed);
    setBackup(null);
    if (!saved) {
      setNotice("Could not save this backup in this browser. Check available storage and try again. Your data is unchanged.");
      return;
    }
    setNotice(["Imported your data.", pushWarning(watchlist, "your watchlist")].filter(Boolean).join(" "));
  }

  return (
    <div className="grid max-w-2xl gap-4">
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">Settings</h1>
      </header>
      <nav aria-label="More pages" className="more-pages gap-2">
        <Link href="/watchlist" className="btn ghost">Seat alerts</Link>
        <Link href="/professors" className="btn ghost">Professors</Link>
      </nav>
      <section className="card grid gap-3 p-5">
        <label className="label">
          Appearance
          <Select value={theme} onChange={(event) => setTheme(event.target.value as ThemeChoice)}>
            <option value="system">Match the system</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </Select>
        </label>
        <label className="label flex-row items-center gap-2">
          <input type="checkbox" checked={prefs.showWeekends} onChange={(event) => updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, showWeekends: event.target.checked } }))} />
          Show Saturday and Sunday on calendars
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="label">
            Calendar starts
            <TextInput type="number" min={6} max={12} value={prefs.calendarStartHour} onChange={(event) => updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, calendarStartHour: clampHour(event.target.value, 6, 12) } }))} />
          </label>
          <label className="label">
            Calendar ends
            <TextInput type="number" min={16} max={23} value={prefs.calendarEndHour} onChange={(event) => updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, calendarEndHour: clampHour(event.target.value, 16, 23) } }))} />
          </label>
        </div>
        <label className="label flex-row items-center gap-2">
          <input type="checkbox" checked={prefs.autoRefreshSeats} onChange={(event) => updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, autoRefreshSeats: event.target.checked } }))} />
          Refresh the watchlist while this tab is open
        </label>
        <label className="label">
          Minutes between seat checks
          <TextInput
            type="number"
            min={1}
            max={120}
            value={prefs.watchlistIntervalMinutes}
            onChange={(event) => updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, watchlistIntervalMinutes: Math.min(120, Math.max(1, Number(event.target.value) || 15)) } }))}
          />
        </label>
        <p className="text-sm text-muted">Current term code {termCode}. Change it from the header. Fall 2026 and Spring 2027 ship with the site. Any other term is downloaded from Banner the first time you open it, then cached in this browser. Course details load in batches.</p>
        <Button variant="ghost" type="button" onClick={() => void rebuildTerm()} disabled={catalogStatus === "building"}>
          {catalogStatus === "building" ? "Downloading this term…" : "Rebuild this term from Banner"}
        </Button>
      </section>
      <section className="card grid gap-3 p-5">
        <h2 className="font-semibold">Your data</h2>
        <p className="text-sm text-muted">Schedules, degree plans, and saved courses live in this browser. Export a JSON file to move them. If you turn on closed-browser seat alerts, this server also keeps that push subscription and alert data for up to {PUSH_WATCH_LIMIT} watched sections. iCloud sync is part of the iOS and Mac apps.</p>
        <p id="backup-privacy" className="text-sm text-warn">
          Export JSON omits student headers and source filenames. Review custom labels and notes before sharing.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={!ready} onClick={download} aria-describedby="backup-privacy">
            Export JSON
          </Button>
          <label className="btn ghost cursor-pointer focus-within:outline-2 focus-within:outline-accent focus-within:outline-offset-2">
            Import JSON
            <input
              ref={fileInput}
              className="sr-only"
              type="file"
              disabled={!ready}
              accept="application/json,.json"
              onClick={(event) => event.currentTarget.focus()}
              onChange={async (event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                fileInput.current?.focus();
                if (!file) return;
                const read = ++fileRead.current;
                setBackup(null);
                setNotice(null);
                if (file.size > MAX_BACKUP_MIB * 1024 * 1024) {
                  setNotice(`Choose a JSON backup of ${MAX_BACKUP_MIB} MiB or less. Your data is unchanged.`);
                  return;
                }
                try {
                  const text = await file.text();
                  if (read !== fileRead.current) return;
                  const parsed = decodeBackup(JSON.parse(text));
                  if (!parsed) throw new Error("Invalid backup");
                  if (parsed.data.watchlist.length || currentUser().watchlist.length) setBackup(parsed);
                  else importData(parsed, false);
                } catch {
                  if (read !== fileRead.current) return;
                  setNotice("That file is not a valid Term Organize backup. Your data is unchanged.");
                }
              }}
            />
          </label>
          {backup ? (
            <Modal
              open
              title="Which watchlist should you keep?"
              onOpenChange={(open) => { if (!open) cancelImport(); }}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                fileInput.current?.focus();
              }}
            >
              <p className="text-sm text-muted">
                Watched sections in this browser ({user.watchlist.length}) and the backup ({backup.data.watchlist.length}) may differ.
                Both choices replace the other data and keep this browser’s alert settings.
              </p>
              <p className="mt-2 text-sm text-muted">
                Automatic seat checks send course codes to this server. If closed-browser alerts are on,
                this server also receives alert data for the first {PUSH_WATCH_LIMIT} sections on your chosen list, across all terms.
              </p>
              <p className="mt-2 text-sm text-warn empty:hidden">{pushWarning(user.watchlist, "the current watchlist")}</p>
              <p className="mt-2 text-sm text-warn empty:hidden">{pushWarning(backup.data.watchlist, "the backup watchlist")}</p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Button type="button" onClick={() => importData(backup, false)}>Keep current watchlist</Button>
                <Button type="button" variant="ghost" onClick={() => importData(backup, true)}>Use backup watchlist</Button>
                <Button type="button" variant="ghost" onClick={cancelImport}>Cancel import</Button>
              </div>
            </Modal>
          ) : null}
          <Button variant="ghost" type="button" disabled={!ready} onClick={() => setEraseOpen(true)}>
            Erase local data
          </Button>
          <Modal open={eraseOpen} onOpenChange={setEraseOpen} title="Erase local data?">
            <p className="text-sm text-muted">This clears schedules, degree plans, saved courses and watched sections from this browser. It keeps your push subscription and sync setting. To stop closed-browser alerts, turn them off in Seat alerts. Exported files are unchanged.</p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Button variant="ghost" type="button" onClick={() => setEraseOpen(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                onClick={() => {
                  fileRead.current++;
                  const cleared = emptyUserData();
                  // Erasing plans must not resume uploads during a pending or failed unsubscribe.
                  cleared.preferences.backgroundRefreshEnabled = currentUser().preferences.backgroundRefreshEnabled;
                  setNotice(replaceUser(cleared) ? "Cleared local data." : "Could not erase local data. Your data is unchanged.");
                  setEraseOpen(false);
                }}
              >
                Erase
              </Button>
            </div>
          </Modal>
        </div>
        <p role="status" className="text-sm empty:sr-only">{notice}</p>
      </section>
      <section className="card grid gap-2 p-5 text-sm">
        <h2 className="font-semibold">About</h2>
        <Link className="underline" href="/privacy">
          Privacy and data controls
        </Link>
        <Link className="underline" href="/legal">
          Acknowledgements and the AGPL
        </Link>
        <Link className="underline" href="/license">
          Read the license
        </Link>
        <a className="underline" href={SOURCE_URL}>
          Source code
        </a>
      </section>
    </div>
  );
}

function pushWarning(watchlist: UserData["watchlist"], label: string) {
  const first = watchlist[PUSH_WATCH_LIMIT];
  if (!first) return null;
  return `Closed-browser alerts cover only the first ${PUSH_WATCH_LIMIT} sections on ${label}. Sections starting with CRN ${first.crn} (term ${first.termCode}) stay on the list without push coverage.`;
}

function clampHour(value: string, min: number, max: number): number {
  const number = Number(value);
  if (Number.isNaN(number)) return min;
  return Math.min(max, Math.max(min, number));
}
