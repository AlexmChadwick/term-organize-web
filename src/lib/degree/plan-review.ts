"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchCatalog, useApp } from "../app-state";
import { idbGetCatalog } from "../idb";
import { keyId, parseCourseKey, termApproximateWindow, weeklyMeetings, type Course, type CourseKey, type TermCatalog } from "../models";
import { withTimeout, type CourseFactsSnapshot } from "../plan-course-info";
import { termSortKey, type DegreePlan, type ProgramRequirements } from "../requirements";
import { fetchOfferingHistory } from "../semester-moves";
import { gatherCandidates } from "./alternatives";
import { findMilestone } from "./audit";
import { assessPlan, bannerCode, finishWarning, hasEnded, isCoop, nextTermBoundary, type Catalogs, type SectionTime } from "./feasibility";
import type { DegreeCourseAttributes } from "./nupath";
import { OfferingHistory } from "./reordering";
import type { ReorganizationInput } from "./reorganization";

function validSnapshot(catalog: TermCatalog | null, code: string): catalog is TermCatalog {
  return catalog?.term?.code === code && Array.isArray(catalog.courses) && catalog.courses.length > 0
    && Array.isArray(catalog.sections) && catalog.sections.length > 0
    && catalog.sections.every((s) => s?.subject && s.number && s.crn && Array.isArray(s.meetings));
}

// Read stored catalogs only. Never trigger a Banner rebuild or change the term picker.
async function storedCatalog(code: string) {
  const cached = await withTimeout(idbGetCatalog(code), 3000, null);
  if (validSnapshot(cached, code)) return cached;
  const snapshot = await withTimeout(fetchCatalog(code), 10_000, null);
  return validSnapshot(snapshot, code) ? snapshot : null;
}

function useSnapshots(plan: DegreePlan, now: number) {
  const { index, terms, termCode, catalogStatus } = useApp();
  const active = index?.catalog.term.code === termCode ? index.catalog : null;
  const [loaded, setLoaded] = useState<{ signature: string; catalogs: TermCatalog[] } | null>(null);
  const upcoming = plan.terms.filter((t) => !hasEnded(t, now));
  const codes = new Set(upcoming.map(bannerCode));
  if (upcoming.length) {
    for (const term of terms) {
      if (/^\d{5}0$/.test(term.code) && (termApproximateWindow(term.code)?.end ?? 0) >= now) codes.add(term.code);
    }
  }
  codes.delete(termCode);
  const signature = [...codes].filter((code) => /^\d{6}$/.test(code)).sort().join("|");
  useEffect(() => {
    if (!signature) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const snapshots = await Promise.all(signature.split("|").map(storedCatalog));
      if (!cancelled) setLoaded({ signature, catalogs: snapshots.filter((snapshot) => snapshot != null) });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [signature]);
  const others = loaded?.signature === signature ? loaded.catalogs : null;
  const waiting = catalogStatus === "loading" || catalogStatus === "building" || (!!signature && !others);
  const snapshots = useMemo(() => {
    const list = [...(others ?? [])];
    if (active && /^\d{5}0$/.test(active.term.code) && validSnapshot(active, active.term.code)) list.push(active);
    return list.sort((a, b) => b.term.code.localeCompare(a.term.code));
  }, [active, others]);
  return { snapshots, waiting };
}

function compactCatalogs(snapshots: TermCatalog[], codes: Set<string>) {
  const catalogs: Catalogs = new Map();
  for (const catalog of snapshots) {
    const sections = new Map<string, SectionTime[]>();
    for (const section of catalog.sections) {
      const id = keyId(section);
      if (!codes.has(id)) continue;
      const group = sections.get(id) ?? [];
      group.push({ crn: section.crn, weekly: weeklyMeetings(section) });
      sections.set(id, group);
    }
    catalogs.set(catalog.term.code, sections);
  }
  return catalogs;
}

function useHistory(signature: string) {
  const [answer, setAnswer] = useState<{ signature: string; history: OfferingHistory } | null>(null);
  useEffect(() => {
    if (!signature) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const keys = signature.split("|").map(parseCourseKey).filter((k): k is CourseKey => !!k);
      const history = await withTimeout(fetchOfferingHistory(keys), 30_000, OfferingHistory.empty());
      if (!cancelled) setAnswer({ signature, history });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [signature]);
  return useMemo(() => answer?.signature === signature ? answer.history : null, [signature, answer]);
}

// Timers can be suspended in a background tab or capped at a signed 32-bit delay.
export function useReviewExpiry(deadline: number, refresh: () => void) {
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    let timer: number;
    function check() {
      window.clearTimeout(timer);
      const remaining = deadline - Date.now();
      if (remaining <= 0) refresh();
      else timer = window.setTimeout(check, Math.min(remaining, 2_147_483_647));
    }
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    window.addEventListener("focus", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("focus", check);
    };
  }, [deadline, refresh]);
}

export function usePlanReview(
  plan: DegreePlan, facts: CourseFactsSnapshot, requirements: ProgramRequirements | null, attributes: DegreeCourseAttributes,
) {
  const [now, setNow] = useState(Date.now);
  const refresh = useCallback(() => setNow(Date.now()), []);
  useReviewExpiry(nextTermBoundary(plan.terms, now), refresh);
  const { snapshots, waiting } = useSnapshots(plan, now);
  const planned = plan.terms.filter((t) => !hasEnded(t, now))
    .flatMap((t) => t.courses.flatMap((r) => r.key && !isCoop(r) ? [keyId(r.key)] : []));
  const signature = [...new Set(planned)].sort().join("|");
  const history = useHistory(signature);
  const plannedCodes = useMemo(() => new Set(signature ? signature.split("|") : []), [signature]);
  const catalogs = useMemo(() => compactCatalogs(snapshots, plannedCodes), [snapshots, plannedCodes]);
  // Give a term's own snapshot a chance to load before displaying a prediction.
  const reports = useMemo(() => assessPlan(plan, catalogs, !waiting && history ? history : OfferingHistory.empty(), now),
    [plan, catalogs, history, waiting, now]);
  const milestone = useMemo(() => requirements && findMilestone(
    { ...plan, terms: [...plan.terms].sort((a, b) => termSortKey(a) - termSortKey(b)) },
    requirements, facts.equivalences, attributes,
  ), [plan, requirements, facts, attributes]);
  const pending = waiting || (!!signature && !history);
  const warning = finishWarning(reports, plan, milestone);

  // Only build the larger set of possible replacements on request.
  const search = useCallback(async (): Promise<ReorganizationInput> => {
    const courses = new Map<string, Course>();
    for (const snapshot of snapshots) {
      for (const course of snapshot.courses) {
        const id = keyId(course);
        if (!courses.has(id) || (!courses.get(id)?.detailsLoaded && course.detailsLoaded)) courses.set(id, course);
      }
    }
    const candidates = gatherCandidates(plan, requirements, attributes, courses, facts.info);
    const codes = new Set([...plannedCodes, ...candidates.keys()]);
    const keys = [...codes].map(parseCourseKey).filter((k): k is CourseKey => !!k);
    const requisites: ReorganizationInput["requisites"] = new Map();
    for (const snapshot of snapshots) {
      for (const course of snapshot.courses) {
        const id = keyId(course);
        if (!codes.has(id) || !course.detailsLoaded) continue;
        const record = { prereqs: course.prereqs ?? null, coreqs: course.coreqs ?? null };
        // Newest first, so the first detailed record is also the fallback.
        const byTerm = requisites.get(id)?.byTerm;
        if (byTerm) byTerm.set(snapshot.term.code, record);
        else requisites.set(id, { ...record, byTerm: new Map([[snapshot.term.code, record]]) });
      }
    }
    for (const key of keys) {
      const id = keyId(key);
      if (requisites.has(id)) continue;
      const info = facts.info(key);
      if (info) requisites.set(id, { prereqs: info.prerequisites, coreqs: info.corequisites });
    }
    const base = history ?? OfferingHistory.empty();
    const extended = candidates.size ? await withTimeout(fetchOfferingHistory(keys), 30_000, base) : base;
    // A failed lookup for alternatives must not discard known seasonal constraints.
    const best = base.checkedTerms.every((code) => extended.checkedTerms.includes(code)) ? extended : base;
    return {
      plan, now: Date.now(), requirements, attributes, candidates, requisites, history: best.toJSON(),
      catalogs: candidates.size ? compactCatalogs(snapshots, codes) : catalogs,
      equivalences: facts.equivalences.groups,
    };
  }, [plan, snapshots, requirements, attributes, plannedCodes, facts, history, catalogs]);

  return { now, refresh, reports, pending, warning, milestone, search, hasRequirements: !!requirements };
}
