/** SPDX-License-Identifier: AGPL-3.0-only */

import { PRIVACY_NOTICE, UNOFFICIAL_NOTICE } from "@/lib/legal";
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
      </p>
      <p>
        Keep personal details out of names, labels, titles and notes. The filter can miss personal details.
        Check downloads before you share them. Anyone with access to this browser profile can see saved plans.
      </p>

      <h2 className="text-xl font-semibold">Course and seat lookups</h2>
      <p>
        Opening or importing a plan can trigger lookups. This server receives course codes for completed and planned
        courses and flags indicating whether to look up attributes and prerequisite evidence. Your browser compares
        course titles and applies your declared equivalences locally. Seat checks use term and course codes.
        The server requests public information from Northeastern’s Banner and academic catalog sites.
        These requests omit plan names, titles, grades, notes and semester assignments.
        The server caches these public lookup results by course code, with no user identifier.
      </p>
      <p>
        Links can contain a term, course code, section number, instructor or search shorthand.
        Keep personal information out of URLs. The host receives the original address when you open a link.
      </p>

      <h2 className="text-xl font-semibold">Optional alerts and removal</h2>
      <p>
        If you enable closed-browser alerts, this server stores your browser’s push subscription,
        watched sections and check interval. It sends alerts through your browser’s push service.
        Turn off “Also alert when this browser is closed” in{" "}
        <Link className="underline" href="/watchlist">Seat alerts</Link> while online to request removal.
      </p>
      <p>
        Use <Link className="underline" href="/settings">Settings</Link> to export a JSON backup or choose
        “Erase local data” to clear saved plans and watches. Clear site data in your browser to remove cached
        catalogs as well. Delete downloaded files separately.
      </p>
      <p className="text-sm text-muted">{UNOFFICIAL_NOTICE}</p>
    </article>
  );
}
