"use client";

/**
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { useApp } from "@/lib/app-state";
import { isInformationPage, SOURCE_URL, UNOFFICIAL_NOTICE } from "@/lib/legal";
import { Bell, CalendarDays, DoorOpen, GraduationCap, Moon, Search, Settings, Sun, Users } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useLayoutEffect, useRef, type ReactNode } from "react";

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
  const { terms, termCode, setTermCode, theme, setTheme, index, removedFields, dismissRemoval, unsavedFields } = useApp();
  const active = (href: string) => pathname === href || pathname.startsWith(`${href}/`);

  return (
    <>
      <div className="app-shell">
        <a className="skip-link" href="#main">Skip to content</a>
        <header className="topbar">
          <Link href="/" className="wordmark" aria-label="Term Organize home">
            <span className="mark" aria-hidden="true" />
            <span>Term Organize</span>
          </Link>
          <nav className="nav-links" aria-label="Primary">
            {LINKS.map((link) => (
              <Link key={link.href} href={link.href} data-active={active(link.href)} aria-current={active(link.href) ? "page" : undefined}>
                {link.label}
              </Link>
            ))}
          </nav>
          <div className="topbar-tools">
            {!isInformationPage(pathname) && (
              <>
                <label className="sr-only" htmlFor="term-select">
                  Term
                </label>
                <select id="term-select" className="select term-select py-2 text-sm" value={termCode} onChange={(event) => setTermCode(event.target.value)}>
                  {terms.map((term) => (
                    <option key={term.code} value={term.code}>
                      {term.name}
                    </option>
                  ))}
                </select>
              </>
            )}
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
        <nav className="bottom-nav" aria-label="Mobile">
          {LINKS.slice(0, 4).map((link) => (
            <Link key={link.href} href={link.href} data-active={active(link.href)} aria-current={active(link.href) ? "page" : undefined}>
              <link.icon size={16} className="mx-auto mb-0.5" />
              {link.label}
            </Link>
          ))}
          <Link href="/settings" aria-current={active("/settings") ? "page" : undefined} data-active={active("/settings") || active("/watchlist") || active("/professors")}>
            <Settings size={16} className="mx-auto mb-0.5" />
            Settings
          </Link>
        </nav>
        <main id="main" tabIndex={-1} className="main">
          {removedFields ? (
            <div className="card mb-4 flex items-center justify-between gap-3 p-3 text-sm" role="alert">
              <p>We removed text that looked personal from your saved data. Check these fields ({removedFields}).</p>
              <button className="btn ghost tiny" type="button" onClick={dismissRemoval}>Dismiss</button>
            </div>
          ) : null}
          {children}
        </main>
        <footer className="footer-note">
          {UNOFFICIAL_NOTICE} Course data from Northeastern University’s public registration system
          {index ? ` · ${index.courses.length.toLocaleString()} courses in this snapshot` : ""}.{" "}
          <Link href="/privacy" className="underline">
            Privacy
          </Link>
          {" · "}
          <Link href="/legal" className="underline">
            About and license
          </Link>
          {" · "}
          <a className="underline" href={SOURCE_URL}>
            Source code
          </a>
        </footer>
      </div>
      <UnsavedNotice fields={unsavedFields} />
    </>
  );
}

/**
 * Sits below the page so it covers no controls. Its height never shrinks, because a shorter
 * page could scroll and move the control being clicked when a correction saves on blur.
 */
function UnsavedNotice({ fields }: { fields: string }) {
  const region = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = region.current;
    if (node) node.style.minHeight = `${node.offsetHeight}px`;
  }, [fields]);
  return (
    <div ref={region} className="unsaved-notice" role="alert">
      {fields ? (
        <p className="card p-3 text-sm">
          Text that looked personal was excluded from saves and exports ({fields}).
        </p>
      ) : null}
    </div>
  );
}
