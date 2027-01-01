"use client";

import { bundledTermCodes, bundledTermOptions, initialTermCode, mergeTermOptions, newestBundledTermCode, type TermOption } from "@/lib/bundled-terms";
import type { LiveCourse } from "@/lib/banner-server";
import { refreshCreditsFromCatalog } from "@/lib/credit-sync";
import { normalizeBundledCatalog } from "@/lib/catalog-normalize";
import type { CatalogIndex } from "@/lib/catalog-index";
import { idbGetCatalog, idbSetCatalog } from "@/lib/idb";
import { catalogReducer, type CourseUpdates } from "@/lib/live-catalog";
import type { CourseKey, CourseSection, Term, TermCatalog } from "@/lib/models";
import { catalogIsNewer, courseKeyOf, keyId, sameKey, termName } from "@/lib/models";
import { emptyPreferences } from "@/lib/preferences";
import {
  emptyPlanFilters,
  emptyUserData,
  keepOnePrimaryDegree,
  keepOnePrimaryPlan,
  loadUserData,
  mergeUserData,
  newId,
  nextColorIndex,
  saveUserData,
  type SchedulePlan,
  type UserData,
} from "@/lib/user";
import { canPlacePlanCourse } from "@/lib/schedule/pins";
import { syncClosedAlerts } from "@/lib/push-client";
import { compareWatchlist, newWatchItem } from "@/lib/watchlist";
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";

/** True when a catalog still needs the details fill pass: missing course details or unknown section restrictions (bundled terms ship with restrictions unloaded). */
export function missingDetails(catalog: TermCatalog): boolean {
  return catalog.courses.some((course) => !course.detailsLoaded || !!course.pendingRequisites) || catalog.sections.some((section) => section.restrictions == null);
}

async function readBuiltCatalog(response: Response, term: string): Promise<TermCatalog> {
  const body = (await response.json().catch(() => null)) as (TermCatalog & { error?: string }) | null;
  // A download can break after the server has sent a successful status.
  if (!response.ok || body?.term?.code !== term || !Number.isFinite(body.sectionsUpdatedAt)
    || ![body.courses, body.sections, body.subjects, body.attributes, body.campuses].every(Array.isArray)) {
    throw new Error(body?.error ?? "Couldn't download that term.");
  }
  return body;
}

/* eslint-disable react-hooks/exhaustive-deps -- setUser is a stable wrapper around useState. */

export type ThemeChoice = "light" | "dark" | "system";

export type { TermOption };

interface AppContextValue {
  ready: boolean;
  user: UserData;
  updateUser: (fn: (user: UserData) => UserData) => void;
  replaceUser: (user: UserData) => void;
  theme: ThemeChoice;
  setTheme: (theme: ThemeChoice) => void;
  termCode: string;
  setTermCode: (code: string) => void;
  terms: TermOption[];
  index: CatalogIndex | null;
  catalogStatus: "loading" | "building" | "ready" | "missing" | "error";
  catalogDetail: string | null;
  catalogError: string | null;
  rebuildError: string | null;
  rebuildTerm: () => Promise<void>;
  plan: SchedulePlan | null;
  ensurePlan: () => SchedulePlan;
  updatePlan: (id: string, fn: (plan: SchedulePlan) => SchedulePlan) => void;
  addCourseToPlan: (key: CourseKey, planId?: string) => void;
  toggleSaved: (key: CourseKey) => void;
  isSaved: (key: CourseKey) => boolean;
  rememberCourse: (key: CourseKey) => void;
  rememberSearch: (query: string) => void;
  watchSection: (section: CourseSection) => void;
  unwatch: (crn: string) => void;
  isWatched: (crn: string) => boolean;
  liveCourse: (term: string, key: CourseKey) => LiveCourse | undefined;
  applyLive: (term: string, key: CourseKey, live: LiveCourse) => void;
  refreshWatchlist: () => Promise<string | null>;
}

const AppContext = createContext<AppContextValue | null>(null);

const THEME_KEY = "term-organize.theme";

function makePlan(termCode: string, name = "My schedule"): SchedulePlan {
  const now = Date.now();
  return {
    id: newId(),
    name,
    termCode,
    courses: [],
    selectedCRNs: [],
    filters: emptyPlanFilters(),
    preferences: emptyPreferences(),
    favoriteCombinations: [],
    isPrimary: true,
    createdAt: now,
    updatedAt: now,
    manualPinsMigrated: true,
  };
}

function applyTheme(theme: ThemeChoice) {
  const dark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const readyRef = useRef(false);
  const [user, setUserState] = useState<UserData>(emptyUserData());
  const userRef = useRef(user);
  userRef.current = user;
  const setUser = useCallback((updater: UserData | ((prev: UserData) => UserData)) => {
    setUserState((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      if (readyRef.current) saveUserData(next);
      return next;
    });
  }, []);
  const [theme, setThemeState] = useState<ThemeChoice>("system");
  const [{ index, liveByTerm }, dispatchCatalog] = useReducer(catalogReducer, { index: null, liveByTerm: new Map() });
  const installCatalog = useCallback((catalog: TermCatalog, beforeRebuild?: CourseUpdates) => {
    dispatchCatalog({ type: "snapshot", catalog, plans: userRef.current.plans, beforeRebuild });
  }, []);
  const catalogLoad = useRef(0);
  const [rebuilding, setRebuilding] = useState(false);
  const [rebuildError, setRebuildError] = useState<string | null>(null);
  const [catalogStatus, setCatalogStatus] = useState<AppContextValue["catalogStatus"]>("loading");
  const [catalogDetail, setCatalogDetail] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [terms, setTerms] = useState<TermOption[]>(bundledTermOptions());

  const termCode = initialTermCode(user.preferences.selectedTermCode);

  useEffect(() => {
    const stored = loadUserData();
    if (!stored.preferences.selectedTermCode) stored.preferences.selectedTermCode = newestBundledTermCode();
    readyRef.current = true;
    setUser(stored);
    const savedTheme = (localStorage.getItem(THEME_KEY) as ThemeChoice | null) ?? "system";
    setThemeState(savedTheme);
    applyTheme(savedTheme);
    setReady(true);
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    if (!ready) return;
    saveUserData(user);
  }, [user, ready]);

  async function fillDescriptions(code: string, isCancelled: () => boolean) {
    let idleBatches = 0;
    let previous = Number.POSITIVE_INFINITY;
    for (let guard = 0; guard < 400; guard += 1) {
      if (isCancelled()) return;
      const res = await fetch(`/api/catalog/${code}/details`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { error?: string; remaining?: number; untried?: number; progressed?: number; catalog?: TermCatalog };
      if (isCancelled()) return;
      if (!res.ok || !body.catalog) {
        setCatalogDetail(body.error ?? "Could not load this term's course descriptions.");
        return;
      }
      await idbSetCatalog(code, body.catalog);
      if (isCancelled()) return;
      installCatalog(body.catalog);
      const remaining = body.remaining ?? 0;
      if (remaining <= 0) {
        setCatalogDetail(null);
        return;
      }
      // Two batches with no readable result mean Banner is refusing the reads. With no
      // untried course left, retries continue only while they lower `remaining`.
      idleBatches = (body.progressed ?? 0) > 0 ? 0 : idleBatches + 1;
      if (idleBatches >= 2 || ((body.untried ?? 0) <= 0 && remaining >= previous)) {
        setCatalogDetail("Some course details could not be read from Banner.");
        return;
      }
      previous = remaining;
      setCatalogDetail(`Loading this term's course descriptions from Banner… ${remaining} left`);
    }
  }

  useEffect(() => {
    if (!ready) return;
    const load = ++catalogLoad.current;
    const cancelledCheck = () => load !== catalogLoad.current;
    setRebuilding(false);
    setRebuildError(null);
    setCatalogStatus("loading");
    setCatalogDetail(null);
    setCatalogError(null);
    dispatchCatalog({ type: "loading" });
    (async () => {
      try {
        const cached = await idbGetCatalog(termCode);
        if (cancelledCheck()) return;
        if (cached) {
          installCatalog(cached);
          setCatalogStatus("ready");
        }
        let remote: TermCatalog | null = null;
        try {
          remote = await fetchCatalog(termCode);
        } catch (error) {
          if (!cached) throw error;
        }
        if (cancelledCheck()) return;
        if (remote && (!cached || catalogIsNewer(remote, cached))) {
          installCatalog(remote);
          setCatalogStatus("ready");
          void idbSetCatalog(termCode, remote);
          if (missingDetails(remote)) void fillDescriptions(termCode, cancelledCheck);
          return;
        }
        const shown = remote ?? cached;
        if (shown) {
          if (missingDetails(shown)) void fillDescriptions(termCode, cancelledCheck);
          return;
        }
        await installBuiltCatalog(termCode, cancelledCheck);
      } catch (error) {
        if (cancelledCheck()) return;
        setCatalogStatus("error");
        setCatalogError(error instanceof Error ? error.message : "Couldn't load the catalog.");
      }

      async function installBuiltCatalog(code: string, isCancelled: () => boolean) {
        setCatalogStatus("building");
        setCatalogDetail("Downloading every section of this term from Banner…");
        const res = await fetch(`/api/catalog/${code}`, { method: "POST" });
        const body = await readBuiltCatalog(res, code);
        if (isCancelled()) return;
        await idbSetCatalog(code, body);
        if (isCancelled()) return;
        installCatalog(body);
        setCatalogStatus("ready");
        setCatalogDetail(null);
        if (missingDetails(body)) void fillDescriptions(code, isCancelled);
      }
    })();
    return () => {
      catalogLoad.current++;
    };
  }, [termCode, ready]);

  useEffect(() => {
    if (!ready || !index || index.catalog.term.code !== termCode) return;
    setUser((prev) => {
      const next = refreshCreditsFromCatalog(prev, termCode, (key) => index.course(key));
      return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
    });
  }, [ready, index, termCode, setUser]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/banner/terms")
      .then((res) => res.json())
      .then((body: { terms?: { code: string; name: string }[]; bundled?: string[] }) => {
        if (cancelled || !body.terms?.length) return;
        setTerms(mergeTermOptions(body.terms, body.bundled?.length ? body.bundled : bundledTermCodes()));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const updateUser = useCallback((fn: (user: UserData) => UserData) => {
    setUser((prev) => fn(prev));
  }, []);

  const replaceUser = useCallback((next: UserData) => {
    setUser(mergeUserData(next));
  }, []);

  const setTheme = useCallback((next: ThemeChoice) => {
    setThemeState(next);
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  }, []);

  const setTermCode = useCallback((code: string) => {
    setUser((prev) => ({ ...prev, preferences: { ...prev.preferences, selectedTermCode: code } }));
  }, []);

  const rebuildTerm = useCallback(async () => {
    let load = catalogLoad.current;
    const isCancelled = () => load !== catalogLoad.current;
    const beforeRebuild = liveByTerm.get(termCode);
    setRebuilding(true);
    setRebuildError(null);
    try {
      const res = await fetch(`/api/catalog/${termCode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshDetails: true }),
      });
      const body = await readBuiltCatalog(res, termCode);
      if (isCancelled()) return;
      // Keep the current load and detail fill alive until a replacement is available.
      load = ++catalogLoad.current;
      await idbSetCatalog(termCode, body);
      if (isCancelled()) return;
      installCatalog(body, beforeRebuild);
      setCatalogStatus("ready");
      setCatalogError(null);
      setCatalogDetail(null);
      if (missingDetails(body)) void fillDescriptions(termCode, isCancelled);
    } catch (error) {
      if (isCancelled()) return;
      setRebuildError(error instanceof Error ? error.message : "Couldn't download that term.");
    } finally {
      if (!isCancelled()) setRebuilding(false);
    }
  }, [termCode, liveByTerm, installCatalog]);

  const plan = useMemo(
    () => user.plans.find((item) => item.termCode === termCode && item.isPrimary) ?? user.plans.find((item) => item.termCode === termCode) ?? null,
    [user.plans, termCode],
  );

  const ensurePlan = useCallback(() => {
    let created: SchedulePlan | null = null;
    setUser((prev) => {
      const existing = prev.plans.find((item) => item.termCode === termCode && item.isPrimary) ?? prev.plans.find((item) => item.termCode === termCode);
      if (existing) {
        created = existing;
        return prev;
      }
      const fresh = makePlan(termCode);
      created = fresh;
      return { ...prev, plans: keepOnePrimaryPlan([...prev.plans, fresh], termCode, fresh.id) };
    });
    return created ?? makePlan(termCode);
  }, [termCode]);

  const updatePlan = useCallback((id: string, fn: (plan: SchedulePlan) => SchedulePlan) => {
    setUser((prev) => ({
      ...prev,
      plans: prev.plans.map((item) => (item.id === id ? { ...fn(item), updatedAt: Date.now() } : item)),
    }));
  }, []);

  const addCourseToPlan = useCallback(
    (key: CourseKey, planId?: string) => {
      setUser((prev) => {
        let plans = prev.plans;
        let target = planId ? plans.find((item) => item.id === planId) : plans.find((item) => item.termCode === termCode && item.isPrimary) ?? plans.find((item) => item.termCode === termCode);
        if (!target) {
          target = makePlan(termCode);
          plans = keepOnePrimaryPlan([...plans, target], termCode, target.id);
        }
        if (!canPlacePlanCourse(target.courses, key, null)) return { ...prev, plans };
        const next: SchedulePlan = {
          ...target,
          updatedAt: Date.now(),
          courses: [...target.courses, { key, isRequired: true, excludedCRNs: [], colorIndex: nextColorIndex(target) }],
        };
        return { ...prev, plans: plans.map((item) => (item.id === target!.id ? next : item)) };
      });
    },
    [termCode],
  );

  const toggleSaved = useCallback(
    (key: CourseKey) => {
      setUser((prev) => {
        const id = `${termCode}|${keyId(key)}`;
        const exists = prev.saved.some((item) => `${item.termCode}|${keyId(item.key)}` === id);
        return {
          ...prev,
          saved: exists ? prev.saved.filter((item) => `${item.termCode}|${keyId(item.key)}` !== id) : [{ termCode, key, savedAt: Date.now() }, ...prev.saved],
        };
      });
    },
    [termCode],
  );

  const isSaved = useCallback(
    (key: CourseKey) => user.saved.some((item) => item.termCode === termCode && sameKey(item.key, key)),
    [user.saved, termCode],
  );

  const rememberCourse = useCallback(
    (key: CourseKey) => {
      setUser((prev) => {
        const rest = prev.recents.filter((item) => !(item.termCode === termCode && sameKey(item.key, key)));
        return { ...prev, recents: [{ termCode, key, viewedAt: Date.now() }, ...rest].slice(0, 24) };
      });
    },
    [termCode],
  );

  const rememberSearch = useCallback((query: string) => {
    const text = query.trim();
    if (text.length < 2) return;
    setUser((prev) => ({ ...prev, searchHistory: [text, ...prev.searchHistory.filter((item) => item.toLowerCase() !== text.toLowerCase())].slice(0, 12) }));
  }, []);

  const watchSection = useCallback((section: CourseSection) => {
    const item = newWatchItem(section, termCode, Date.now());
    setUser((prev) => {
      const rest = prev.watchlist.filter((watched) => !(watched.termCode === termCode && watched.crn === section.crn));
      return { ...prev, watchlist: [item, ...rest] };
    });
  }, [termCode]);

  const unwatch = useCallback(
    (crn: string) => {
      setUser((prev) => ({ ...prev, watchlist: prev.watchlist.filter((item) => !(item.termCode === termCode && item.crn === crn)) }));
    },
    [termCode],
  );

  const isWatched = useCallback(
    (crn: string) => user.watchlist.some((item) => item.termCode === termCode && item.crn === crn),
    [user.watchlist, termCode],
  );

  const applyLive = useCallback((term: string, key: CourseKey, live: LiveCourse) => {
    dispatchCatalog({ type: "live", term, key, live, plans: userRef.current.plans });
  }, []);

  const refreshWatchlist = useCallback(async () => {
    const groups = new Map<string, { subject: string; number: string }[]>();
    for (const item of user.watchlist) {
      const list = groups.get(item.termCode) ?? [];
      if (!list.some((course) => course.subject === item.courseKey.subject && course.number === item.courseKey.number)) {
        list.push({ subject: item.courseKey.subject, number: item.courseKey.number });
      }
      groups.set(item.termCode, list);
    }
    if (!groups.size) return null;
    const live: Record<string, Record<string, CourseSection[]>> = {};
    try {
      for (const [term, courses] of groups) {
        const res = await fetch("/api/banner/watch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ term, courses }),
        });
        const body = (await res.json()) as { sections?: CourseSection[]; error?: string };
        if (!res.ok) throw new Error(body.error || "Seat check failed.");
        const byCourse: Record<string, CourseSection[]> = {};
        for (const section of body.sections ?? []) {
          const id = keyId(courseKeyOf(section));
          byCourse[id] = [...(byCourse[id] ?? []), section];
        }
        live[term] = byCourse;
      }
    } catch (error) {
      return error instanceof Error ? error.message : "Seat check failed.";
    }
    const outcome = compareWatchlist(user.watchlist, live);
    setUser((prev) => ({ ...prev, watchlist: outcome.items }));
    if (outcome.alerts.length && user.preferences.notificationsEnabled && typeof Notification !== "undefined" && Notification.permission === "granted") {
      const registration = await navigator.serviceWorker?.ready.catch(() => null);
      for (const alert of outcome.alerts) {
        if (registration) await registration.showNotification(alert.title, { body: alert.body, data: { url: alert.url } });
        else new Notification(alert.title, { body: alert.body });
      }
    }
    return outcome.alerts.length ? `${outcome.alerts.length} seat alert${outcome.alerts.length === 1 ? "" : "s"}.` : null;
  }, [user.watchlist, user.preferences.notificationsEnabled]);

  useEffect(() => {
    if (!ready || !user.preferences.autoRefreshSeats || !user.watchlist.length) return;
    const minutes = Math.max(1, user.preferences.watchlistIntervalMinutes || 15);
    const id = window.setInterval(() => {
      void refreshWatchlist();
    }, minutes * 60_000);
    return () => window.clearInterval(id);
  }, [ready, user.preferences.autoRefreshSeats, user.preferences.watchlistIntervalMinutes, user.watchlist.length, refreshWatchlist]);

  useEffect(() => {
    if (!ready || !user.preferences.backgroundRefreshEnabled) return;
    void syncClosedAlerts(user.watchlist, user.preferences.watchlistIntervalMinutes);
  }, [ready, user.preferences.backgroundRefreshEnabled, user.preferences.watchlistIntervalMinutes, user.watchlist]);

  const value: AppContextValue = {
    ready,
    user,
    updateUser,
    replaceUser,
    theme,
    setTheme,
    termCode,
    setTermCode,
    terms,
    index,
    catalogStatus: rebuilding ? "building" : catalogStatus,
    catalogDetail: rebuilding ? "Downloading every section of this term from Banner…" : catalogDetail,
    catalogError,
    rebuildError,
    rebuildTerm,
    plan,
    ensurePlan,
    updatePlan,
    addCourseToPlan,
    toggleSaved,
    isSaved,
    rememberCourse,
    rememberSearch,
    watchSection,
    unwatch,
    isWatched,
    liveCourse: (term, key) => liveByTerm.get(term)?.get(keyId(key)),
    applyLive,
    refreshWatchlist,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export async function fetchCatalog(term: string): Promise<TermCatalog | null> {
  const res = await fetch(`/api/catalog/${term}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("The catalog did not load. Refresh the page.");
  // Filter before the catalog is indexed or written to the cache.
  return normalizeBundledCatalog((await res.json()) as TermCatalog);
}

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("useApp must be used inside AppProvider");
  return value;
}

export function termLabel(terms: TermOption[], code: string, catalogTerm?: Term | null): string {
  return terms.find((term) => term.code === code)?.name ?? (catalogTerm ? termName(catalogTerm) : code);
}

export { keepOnePrimaryDegree, keepOnePrimaryPlan, makePlan };
