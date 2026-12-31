"use client";

import { courseHref } from "@/components/bits";
import { useApp } from "@/lib/app-state";
import { UNOFFICIAL_NOTICE } from "@/lib/legal";
import { keyId, timeLabel } from "@/lib/models";
import { popularSubjects } from "@/lib/catalog-index";
import { upcomingClasses } from "@/lib/upcoming";
import { DEFAULT_SCHEDULE_PLAN_NAME, visiblePlanName } from "@/lib/requirements";
import { catalogQuery } from "@/lib/search";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";

export default function HomePage() {
  const { index, catalogStatus, catalogDetail, catalogError, user, updateUser, plan, termCode, ready, freeTextSearch } = useApp();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const subjects = index ? popularSubjects(index, 8) : [];
  const sections = useMemo(() => {
    if (!index || !plan) return [];
    return plan.selectedCRNs.flatMap((crn) => {
      const section = index.sectionByCRN(crn);
      return section ? [section] : [];
    });
  }, [index, plan]);
  const upcoming = upcomingClasses(sections, new Date(), 3);

  return (
    <div className="grid gap-4 md:gap-6">
      <section className="card p-5 sm:p-6 md:p-8">
        <p className="text-sm font-semibold uppercase tracking-[0.14em] text-accent">Northeastern course search</p>
        <h1 className="mt-2 max-w-2xl text-[1.75rem] font-semibold leading-[1.12] tracking-tight sm:text-4xl md:text-5xl">Build the term before Banner does it for you.</h1>
        <p className="mt-3 max-w-2xl text-muted">
          Search the catalog, compare open seats, generate a conflict-free week, and check it against your degree plan. {UNOFFICIAL_NOTICE}
        </p>
        <form role="search" aria-label="Course catalog" className="mt-6 flex flex-col gap-2 sm:flex-row" action="/search" onSubmit={(event) => {
          event.preventDefault();
          const shared = catalogQuery(query, index);
          freeTextSearch.current = shared ? "" : query;
          router.push(shared ? `/search?q=${encodeURIComponent(shared)}` : "/search");
        }}>
          <label className="sr-only" htmlFor="home-q">
            Search courses
          </label>
          <input ref={search} id="home-q" autoComplete="off" className="field" placeholder="CS 3000, fundies, linear algebra, a CRN" value={query} onChange={(event) => setQuery(event.target.value)} />
          <button className="btn" type="submit">
            Search
          </button>
        </form>
        {catalogStatus === "ready" && catalogDetail ? <p className="mt-3 text-sm text-muted">{catalogDetail}</p> : null}
      </section>

      {ready && !user.preferences.hasCompletedOnboarding ? (
        <section className="card p-4 sm:p-5">
          <h2 className="text-lg font-semibold">Before you register</h2>
          <ul className="mt-2 grid gap-1 text-sm leading-snug text-muted">
            <li>Unofficial tool. It reads public Banner and catalog pages. It cannot enroll you.</li>
            <li>Schedules and plans stay in this browser. Course lookups send course codes to the server. Closed-browser alerts also store a push subscription and watch data there.</li>
            <li>Fall 2026 and Spring 2027 are already downloaded. Any other term Banner lists is fetched the first time you open it, including that term’s own course descriptions.</li>
          </ul>
          <button className="btn mt-3" type="button" onClick={() => {
            updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, hasCompletedOnboarding: true } }));
            search.current?.focus();
          }}>
            Got it
          </button>
        </section>
      ) : null}

      {!index && catalogStatus === "error" ? <p role="alert" className="state text-bad">{catalogError ?? "The catalog did not load. Refresh the page."}</p> : null}
      {!index && catalogStatus !== "error" ? (
        <p role="status" className="state text-muted">{catalogStatus === "building" ? (catalogDetail ?? "Downloading every section of this term from Banner…") : "Loading the catalog…"}</p>
      ) : null}

      {index ? (
      <div className="grid gap-4 md:grid-cols-3">
        <section className="card p-5">
          <h2 className="font-semibold">Up next</h2>
          {upcoming.length === 0 ? (
            <p className="mt-2 text-sm text-muted">Pick sections on a schedule and the next meeting shows up here. Widgets and Live Activities stay on the iOS app.</p>
          ) : (
            <ul className="mt-3 grid gap-3">
              {upcoming.map((item) => (
                <li key={`${item.crn}-${item.dayOffset}-${item.start}`}>
                  <Link href={`/section/${termCode}/${item.crn}`} className="block">
                    <div className="font-semibold">
                      {item.code} {item.happening ? "· now" : item.dayOffset === 0 ? "· today" : item.dayOffset === 1 ? "· tomorrow" : ""}
                    </div>
                    <div className="text-sm text-muted">
                      {timeLabel(item.start)} to {timeLabel(item.end)} · {item.location}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="card p-5">
          <h2 className="font-semibold">Your schedule</h2>
          {plan && plan.courses.length ? (
            <div className="mt-2 text-sm">
              <p className="font-semibold">{visiblePlanName(plan.name, DEFAULT_SCHEDULE_PLAN_NAME)}</p>
              <p className="text-muted">{plan.courses.map((course) => keyId(course.key)).join(", ")}</p>
              <Link className="mt-3 inline-block underline" href="/schedule">
                Open the week
              </Link>
            </div>
          ) : (
            <p className="mt-2 text-sm text-muted">No courses in the primary plan for this term yet.</p>
          )}
          <p className="mt-3 text-sm text-muted">{user.watchlist.length ? `${user.watchlist.length} section${user.watchlist.length === 1 ? "" : "s"} on the seat watch.` : "Seat alerts can refresh while this tab is open, or by Web Push after you close it."}</p>
        </section>
        <section className="card p-5">
          <h2 className="font-semibold">Saved</h2>
          {user.saved.filter((item) => item.termCode === termCode).length === 0 ? (
            <p className="mt-2 text-sm text-muted">Save a course from its page and it stays here for this term.</p>
          ) : (
            <ul className="mt-2 grid gap-1 text-sm">
              {user.saved
                .filter((item) => item.termCode === termCode)
                .slice(0, 8)
                .map((item) => (
                  <li key={keyId(item.key)}>
                    <Link className="underline" href={courseHref(termCode, item.key)}>
                      {keyId(item.key)}
                    </Link>
                  </li>
                ))}
            </ul>
          )}
          <h2 className="mt-4 font-semibold">Recent</h2>
          {user.recents.filter((item) => item.termCode === termCode).length === 0 ? (
            <p className="mt-2 text-sm text-muted">Courses you open land here.</p>
          ) : (
            <ul className="mt-2 grid gap-1 text-sm">
              {user.recents
                .filter((item) => item.termCode === termCode)
                .slice(0, 6)
                .map((item) => (
                  <li key={keyId(item.key)}>
                    <Link className="underline" href={courseHref(termCode, item.key)}>
                      {keyId(item.key)}
                    </Link>
                  </li>
                ))}
            </ul>
          )}
        </section>
      </div>
      ) : null}

      {subjects.length ? (
        <section>
          <h2 className="mb-2 font-semibold">Busy subjects</h2>
          <div className="flex flex-wrap gap-2">
            {subjects.map((subject) => (
              <Link key={subject.code} className="chip" href={`/search?q=${encodeURIComponent(subject.code)}`}>
                {subject.code}
                <span className="text-muted">{subject.name}</span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
