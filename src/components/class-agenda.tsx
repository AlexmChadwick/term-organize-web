"use client";

/**
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { sectionHref } from "@/components/bits";
import { fetchCatalog, useApp } from "@/lib/app-state";
import { idbGetCatalog, idbSetCatalog } from "@/lib/idb";
import { catalogIsNewer, courseColorAt, offeringTermLabel, timeLabel, type TermCatalog } from "@/lib/models";
import { agendaDayLabel, classAgenda, nextAgendaRefresh } from "@/lib/upcoming";
import { activePrimaryPlan, buildWidgetSchedule, type WidgetOccurrence } from "@/lib/widget-schedule";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

/** Reuse the open catalog. For another term, read a snapshot without changing the term picker. */
function useAgendaCatalog(code?: string): TermCatalog | null | undefined {
  const { index, termCode, catalogStatus } = useApp();
  const otherTerm = code !== termCode ? code : undefined;
  const [other, setOther] = useState<{ code: string; catalog: TermCatalog | null } | null>(null);

  useEffect(() => {
    if (!otherTerm) {
      setOther(null);
      return;
    }
    let cancelled = false;
    async function load(term: string) {
      const stored = await idbGetCatalog(term);
      if (cancelled) return;
      const cached = stored?.term?.code === term ? stored : null;
      if (cached) setOther({ code: term, catalog: cached });

      const remote = await fetchCatalog(term).catch(() => null);
      if (cancelled) return;
      if (remote?.term?.code === term && (!cached || catalogIsNewer(remote, cached))) {
        setOther({ code: term, catalog: remote });
        void idbSetCatalog(term, remote);
      } else if (!cached) {
        setOther({ code: term, catalog: null });
      }
    }
    void load(otherTerm);
    return () => { cancelled = true; };
  }, [otherTerm]);

  if (!code) return null;
  if (otherTerm) return other?.code === otherTerm ? other.catalog : undefined;
  if (index?.catalog.term.code === code) return index.catalog;
  return catalogStatus === "error" ? null : undefined;
}

function AgendaRow({ item, term, now, next, showDay }: {
  item: WidgetOccurrence;
  term: string;
  now: Date;
  next: boolean;
  showDay: boolean;
}) {
  const { meeting, start, end } = item;
  const past = end <= now;
  const current = !past && start <= now;
  const status = past ? "Ended" : current ? "In class" : next ? "Up next" : null;
  return (
    <li>
      <Link href={sectionHref(term, meeting.crn)} title={meeting.title} className="block rounded-lg py-1 pl-3 hover:bg-surface-2"
        style={{ borderLeft: `4px solid ${courseColorAt(meeting.colorIndex).stroke}` }}>
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <span className={past ? "font-semibold text-muted" : "font-semibold"}>{meeting.courseCode}</span>
          {status && <span className={`text-xs font-semibold ${current ? "text-good" : "text-muted"}`}>{status}</span>}
        </div>
        <div className="text-sm text-muted">{meeting.classType} · {meeting.location}</div>
        {showDay && <div className="text-sm font-medium">{agendaDayLabel(start, now)}</div>}
        <div className="text-sm tabular-nums text-muted">{timeLabel(meeting.start)} to {timeLabel(meeting.end)}</div>
      </Link>
    </li>
  );
}

export function ClassAgenda() {
  const { user, terms, termCode, setTermCode, retryCatalog } = useApp();
  const router = useRouter();
  const [now, setNow] = useState(() => new Date());
  const [upNext, setUpNext] = useState(false);
  const plan = useMemo(() => activePrimaryPlan(user.plans, now.getTime()), [user.plans, now]);
  const catalog = useAgendaCatalog(plan?.termCode);
  const data = useMemo(() => plan && catalog ? buildWidgetSchedule(plan, catalog, new Date()) : null, [plan, catalog]);
  const agenda = useMemo(() => data && classAgenda(data, now), [data, now]);
  const refreshAt = nextAgendaRefresh(agenda?.items ?? [], now);

  useEffect(() => {
    const refresh = () => setNow(new Date());
    const resume = () => { if (!document.hidden) refresh(); };
    const timer = window.setTimeout(refresh, Math.max(0, refreshAt - Date.now()));
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("pageshow", refresh);
    };
  }, [now, refreshAt]);

  const next = agenda?.upcoming[0];
  const day = next && agendaDayLabel(next.start, now);
  const term = data?.termName || terms.find((option) => option.code === plan?.termCode)?.name
    || (plan && offeringTermLabel(plan.termCode));
  const selectedTermFailed = plan?.termCode === termCode && catalog === null;
  return (
    <section aria-labelledby="agenda-heading" className="card p-5 [overflow-wrap:anywhere]">
      <h2 className="font-semibold" id="agenda-heading">Class agenda</h2>
      {!plan ? (
        <p className="mt-2 text-sm text-muted">
          Choose sections on your <Link className="underline" href="/schedule">primary schedule</Link> to see the next class day.
        </p>
      ) : (
        <>
          <p className="mt-1 text-sm text-muted">{plan.name} · {term}</p>
          {agenda && next ? (
            <>
              <div role="group" aria-label="Agenda view" className="mt-3 flex flex-wrap gap-1">
                <button type="button" className={`btn tiny ${upNext ? "ghost" : ""}`} aria-pressed={!upNext} onClick={() => setUpNext(false)}>Full day</button>
                <button type="button" className={`btn tiny ${upNext ? "" : "ghost"}`} aria-pressed={upNext} onClick={() => setUpNext(true)}>Up next</button>
              </div>
              <p role="status" className="mt-3 text-sm font-medium">
                {!upNext && `${day} · `}Eastern time
                <span className="sr-only">
                  . {upNext && `${day} · `}{next.meeting.courseCode} · {next.start <= now ? `In class until ${timeLabel(next.meeting.end)}` : `Up next at ${timeLabel(next.meeting.start)}`} · {next.meeting.location}
                </span>
              </p>
              <ul className="mt-2 grid gap-3">
                {(upNext ? agenda.upcoming : agenda.items).map((item) => (
                  <AgendaRow key={`${item.meeting.id}-${item.start.getTime()}`} item={item} term={plan.termCode}
                    now={now} next={item.meeting.id === next.meeting.id && item.start.getTime() === next.start.getTime()} showDay={upNext} />
                ))}
              </ul>
            </>
          ) : (
            <p role="status" className="mt-2 text-sm text-muted">
              {catalog === undefined ? "Loading class agenda…"
                : selectedTermFailed ? "Could not load this term."
                : !data ? "Could not load this term. Open the schedule to load its catalog."
                : !data.meetings.length ? "No classes with fixed times."
                : agenda?.ended ? "Term complete." : "No classes coming up."}
            </p>
          )}
          <button type="button" className="mt-3 cursor-pointer text-sm underline" onClick={selectedTermFailed ? retryCatalog : () => {
            setTermCode(plan.termCode);
            router.push("/schedule");
          }}>
            {selectedTermFailed ? "Retry catalog" : `Open ${term} schedule`}
          </button>
        </>
      )}
    </section>
  );
}
