"use client";

/**
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { RequestNotice } from "@/components/request-notice";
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
  const { terms, termCode, setTermCode, theme, setTheme, index } = useApp();
  const active = (href: string) => pathname === href || pathname.startsWith(`${href}/`);

  return (
    <div className="app-shell">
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
          <select id="term-select" className="select term-select py-2 text-sm" value={termCode} onChange={(event) => setTermCode(event.target.value)}>
            {!terms.some((term) => term.code === termCode) ? <option value={termCode}>{termCode}</option> : null}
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
        <div className="grid gap-3 empty:hidden mb-4">
          <CatalogNotices showDetails={["/", "/search", "/settings"].includes(pathname)} />
        </div>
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
}

function CatalogNotices({ showDetails }: { showDetails: boolean }) {
  const { catalogStatus, catalogError, details, index, offline, retryCatalog, retryTerms, termsStatus } = useApp();
  const snapshot = index ? " Showing the last available snapshot. Seats may be out of date." : "";
  if (offline) {
    return (
      <RequestNotice
        message={`You're offline. Reconnect to update the catalog and live seats.${snapshot}`}
        label="Retry connection"
        retry={() => { retryTerms(); retryCatalog(); }}
      />
    );
  }

  const failed = catalogStatus === "empty" || catalogStatus === "error";
  const message = {
    empty: "The catalog is empty for this term. Retry or choose another term.",
    error: catalogError,
    loading: index ? "Checking for catalog updates..." : "Loading the course catalog...",
    building: "Downloading this term's sections from Banner...",
    details: "Loading course descriptions and restrictions from Banner..."
      + (details?.remaining == null ? "" : ` ${details.remaining.toLocaleString()} left.`),
    ready: "",
  }[catalogStatus];

  return (
    <>
      {message && (showDetails || catalogStatus !== "details" || details?.retrying) ? (
        <RequestNotice
          message={message + (failed ? snapshot : "")}
          pending={!failed}
          background={!!index && catalogStatus === "loading"}
          label="Retry catalog"
          retry={retryCatalog}
        />
      ) : null}
      {termsStatus !== "ready" ? (
        <RequestNotice
          pending={termsStatus === "loading"}
          background
          message={termsStatus === "error"
            ? "Banner is unavailable. The term list may be incomplete. You can still choose a bundled term."
            : "Checking Banner for more terms..."}
          label="Retry term list"
          retry={retryTerms}
        />
      ) : null}
    </>
  );
}
