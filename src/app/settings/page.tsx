"use client";

/**
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Button, Modal, Select, TextInput } from "@/components/ui";
import { useApp, type ThemeChoice } from "@/lib/app-state";
import { SOURCE_URL, UNOFFICIAL_NOTICE } from "@/lib/legal";
import { emptyUserData, exportUserData, importUserData } from "@/lib/user";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

export default function SettingsPage() {
  const { user, updateUser, replaceUser, replacementPending, theme, setTheme, termCode, catalogStatus, rebuildTerm } = useApp();
  const [notice, setNotice] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [eraseOpen, setEraseOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const eraseButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLButtonElement>(null);
  const prefs = user.preferences;

  // Wait for React to remove inert and re-enable the fieldset after the write.
  useEffect(() => {
    if (replacementPending) return;
    returnFocus.current?.focus();
    returnFocus.current = null;
  }, [replacementPending, notice]);

  function download() {
    try {
      const blob = new Blob([exportUserData(user)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = "term-organize-data.json";
        link.click();
        setNotice("Started downloading your JSON backup.");
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch {
      setNotice("Could not export this data. Keep this tab open.");
    }
  }

  async function importBackup(file: File) {
    if (reading || replacementPending) return;
    setReading(true);
    let json: string;
    try {
      json = await file.text();
    } catch {
      setNotice("Could not read this file. Try again or choose another file. Your data is unchanged.");
      return;
    } finally {
      setReading(false);
    }
    let parsed;
    try {
      parsed = importUserData(json);
    } catch {
      setNotice("Invalid or unsupported Term Organize backup. Your data is unchanged.");
      return;
    }
    if (!window.confirm("Replace all local data with this backup? Export first to keep a copy.")) {
      setNotice("Import canceled. Your data is unchanged.");
      return;
    }
    returnFocus.current = importButton.current;
    const saved = await replaceUser(parsed);
    setNotice(saved ? "Imported your data." : "Could not save this backup. Your data is unchanged.");
  }

  return (
    <div className="grid max-w-2xl gap-4">
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">Settings</h1>
        <p className="text-muted">{UNOFFICIAL_NOTICE}</p>
      </header>
      <fieldset disabled={replacementPending} className="card grid gap-3 p-5">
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
        <p className="text-sm text-muted">Current term code {termCode}. Change it from the header. Fall 2026 and Spring 2027 ship with the site. Any other term is downloaded from Banner the first time you open it, including that term’s own course descriptions, then kept in this browser.</p>
        <Button variant="ghost" type="button" onClick={() => void rebuildTerm()} disabled={catalogStatus === "building"}>
          {catalogStatus === "building" ? "Downloading this term…" : "Rebuild this term from Banner"}
        </Button>
      </fieldset>
      <fieldset disabled={reading || replacementPending} className="card grid gap-3 p-5">
        <h2 className="font-semibold">Your data</h2>
        <p className="text-sm text-muted">Schedules, degree plans, and saved courses live in this browser. Export a JSON file to move them. If you turn on closed-browser seat alerts, this server also keeps that push subscription and the sections you watch. iCloud sync is part of the iOS and Mac apps.</p>
        <p id="backup-privacy" className="text-sm text-warn">
          Keep your backup private. It includes search history, notes, and watched sections.
          Student name and ID fields and source filenames are omitted regardless of the View Plan export checkbox.
          Import replaces this browser’s data.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={download} aria-describedby="backup-privacy">
            Export JSON
          </Button>
          <Button ref={importButton} variant="ghost" type="button" onClick={() => fileInput.current?.click()}>
            Import JSON
          </Button>
          <input
            ref={fileInput}
            hidden
            type="file"
            accept="application/json,.json"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void importBackup(file);
            }}
          />
          <Button ref={eraseButton} variant="ghost" type="button" onClick={() => setEraseOpen(true)}>
            Erase local data
          </Button>
          <Modal open={eraseOpen} onOpenChange={setEraseOpen} title="Erase local data?">
            <p className="text-sm text-muted">This removes schedules, degree plans, saved courses, and seat alerts stored in this browser. An export file on your computer is left as it is.</p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Button variant="ghost" type="button" onClick={() => setEraseOpen(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                onClick={async () => {
                  setEraseOpen(false);
                  returnFocus.current = eraseButton.current;
                  const saved = await replaceUser(emptyUserData());
                  setNotice(saved ? "Cleared local data." : "Could not clear local data.");
                }}
              >
                Erase
              </Button>
            </div>
          </Modal>
        </div>
        <p role="status" className="text-sm">{notice}</p>
      </fieldset>
      <section className="card grid gap-2 p-5 text-sm">
        <h2 className="font-semibold">About</h2>
        <p>{UNOFFICIAL_NOTICE}</p>
        <Link className="underline" href="/legal">
          Acknowledgements, privacy, and the AGPL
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

function clampHour(value: string, min: number, max: number): number {
  const number = Number(value);
  if (Number.isNaN(number)) return min;
  return Math.min(max, Math.max(min, Math.round(number)));
}
