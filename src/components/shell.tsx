"use client";

/**
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { useApp } from "@/lib/app-state";
import { SOURCE_URL, UNOFFICIAL_NOTICE } from "@/lib/legal";
import { Bell, CalendarDays, DoorOpen, GraduationCap, Moon, Search, Settings, Sun, Users } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

const LINKS = [
  { href: "/search", label: "Search", icon: Search },
  { href: "/schedule", label: "Schedule", icon: CalendarDays },
  { href: "/degree", label: "Degree", icon: GraduationCap },
  { href: "/rooms", label: "Rooms", icon: DoorOpen },
  { href: "/professors", label: "Professors", icon: Users },
  { href: "/watchlist", label: "Alerts", icon: Bell },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { storageStatus, replacementPending, terms, termCode, setTermCode, theme, setTheme, index } = useApp();
  const active = (href: string) => pathname === href || pathname.startsWith(`${href}/`);

  const shell = (
    <div className="app-shell" inert={replacementPending}>
      <header className="topbar">
        <Link href="/" className="wordmark">
          <span className="mark">T</span>
          <span>Term Organize</span>
        </Link>
        <nav className="nav-links" aria-label="Primary">
          {LINKS.map((link) => (
            <Link key={link.href} href={link.href} data-active={active(link.href)}>
              {link.label}
            </Link>
          ))}
        </nav>
        <div className="topbar-tools">
          <label className="sr-only" htmlFor="term-select">
            Term
          </label>
          <select id="term-select" disabled={replacementPending} className="select term-select py-2 text-sm" value={termCode} onChange={(event) => setTermCode(event.target.value)}>
            {terms.map((term) => (
              <option key={term.code} value={term.code}>
                {term.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn ghost tiny"
            aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          >
            {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </div>
      </header>
      <main className="main">
        {(storageStatus === "failed" || storageStatus === "changed") && (
          <p role="alert" className="card p-3">
            {storageStatus === "changed"
              ? "Data changed in another tab. Reload to use the latest save."
              : "Browser storage is unavailable, full, damaged, or from a newer version."}{" "}
            Changes are only in this tab. Automatic seat checks and push updates are paused.{" "}
            Export your work in <Link href="/settings" className="underline">Settings</Link> before reloading or closing this tab.
          </p>
        )}
        {children}
      </main>
      <p className="footer-note">
        {UNOFFICIAL_NOTICE} Course data from Northeastern University’s public registration system
        {index ? ` · ${index.courses.length.toLocaleString()} courses in this snapshot` : ""}.{" "}
        <Link href="/legal" className="underline">
          About and license
        </Link>
        {" · "}
        <a className="underline" href={SOURCE_URL}>
          Source code
        </a>
      </p>
      <nav className="bottom-nav" aria-label="Mobile">
        {LINKS.slice(0, 4).map((link) => (
          <Link key={link.href} href={link.href} data-active={active(link.href)}>
            <link.icon size={16} className="mx-auto mb-0.5" />
            {link.label}
          </Link>
        ))}
        <Link href="/settings" data-active={active("/settings") || active("/watchlist") || active("/professors")}>
          <Settings size={16} className="mx-auto mb-0.5" />
          More
        </Link>
      </nav>
    </div>
  );
  return (
    <>
      {shell}
      <div aria-live="polite" aria-atomic="true">
        {replacementPending && (
          <div className="fixed inset-0 z-[80] grid place-items-center bg-black/30">
            <p className="card p-4">Saving your data. Editing is paused.</p>
          </div>
        )}
      </div>
    </>
  );
}
