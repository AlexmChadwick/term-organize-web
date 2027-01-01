/** SPDX-License-Identifier: AGPL-3.0-only */

import { PRIVACY_NOTICE } from "@/lib/legal";
import { PUSH_WATCH_LIMIT } from "@/lib/watch-data";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Privacy",
  description: "How Term Organize stores plans, looks up courses and handles optional seat alerts.",
};

export default function PrivacyPage() {
  return (
    <article className="card grid max-w-3xl gap-4 p-6 text-[15px] leading-relaxed md:p-8">
      <h1 className="text-3xl font-semibold tracking-tight">Privacy</h1>
      <p className="font-semibold">{PRIVACY_NOTICE}</p>

      <h2 className="text-xl font-semibold">What stays in this browser</h2>
      <p>
        Your browser reads the PDF, text or JSON locally. The file, your name and your student ID are not uploaded.
        The planner discards student headers and source filenames. It saves schedules, degree plans, preferences and
        saved courses in localStorage and caches course catalogs in IndexedDB. It reads schedule requests locally.
        To recognize course codes in recent searches, localStorage also keeps up to 256 additional subject codes from catalogs you opened.
      </p>
      <p>
        Keep personal details out of names, labels, titles and notes. The filter can miss personal details.
        Check downloads before you share them. Anyone with access to this browser profile can see saved plans.
      </p>

      <h2 className="text-xl font-semibold">Course and seat lookups</h2>
      <p>
        Opening or importing a plan can trigger lookups for completed and planned courses, declared equivalents,
        possible course renumberings and outstanding requirements. This server receives course subjects and numbers
        and flags indicating whether to look up attributes and prerequisite evidence. Your browser compares
        course titles and applies your declared equivalences locally. The lookup sends no pairings or notes.
        Seat checks use term and course codes.
        The server requests public information from Northeastern’s Banner and academic catalog sites.
        These requests omit plan names, titles, grades, notes and semester assignments.
        The server caches these public lookup results by course code, with no user identifier.
      </p>
      <p>
        When you load catalog years, programs or requirements, your browser sends the catalog page URL to this server
        in a query parameter. The URL can include the selected program path and the catalog edition for an archived year.
        This server requests the public page from Northeastern’s academic catalog and caches it in memory by URL.
        It reuses a cached page for up to one week.
      </p>
      <p>
        Links can contain a term, course code, section number, instructor or search shorthand.
        Keep personal information out of URLs. The host receives the original address when you open a link.
      </p>

      <h2 className="text-xl font-semibold">Optional alerts and removal</h2>
      <p>
        If you enable closed-browser alerts, this server stores your push subscription, check interval,
        last check time and a revision ID to prevent outdated updates. For the first {PUSH_WATCH_LIMIT} watched sections across all terms, it stores
        the term, CRN, course subject and number, last seat and waitlist counts and waitlist alert choice.
        Watch titles, labels and browser activity times stay local. The server sends alerts through your browser’s push service.
      </p>
      <p>
        New watches go first. Imported lists keep their order. Sections beyond the limit stay on the local list.
        Removing a covered section moves the next one into range when the list syncs.
        See which sections are within the limit in Seat alerts.
      </p>
      <p>
        Turn off “Also alert when this browser is closed” in{" "}
        <Link className="underline" href="/watchlist">Seat alerts</Link> while online. Your browser saves your choice to pause
        watchlist sync, waits for the server to confirm removal and then unsubscribes. If any step fails, choose “Retry removal”
        before clearing browser data.
      </p>
      <p>
        Use <Link className="underline" href="/settings">Settings</Link> to export a JSON backup or choose
        “Erase local data” to clear saved plans and watches. Erasing plans leaves any push subscription in place.
        If sync was paused, it stays paused. Clear site data in your browser to remove cached
        catalogs and the subject list as well. Delete downloaded files separately.
      </p>
    </article>
  );
}
