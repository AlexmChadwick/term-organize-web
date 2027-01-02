"use client";

import { usePathname } from "next/navigation";
import { isInformationPage } from "@/lib/legal";
import { bundledTermCodes, bundledTermOptions, initialTermCode, mergeTermOptions, newestBundledTermCode, type TermOption } from "@/lib/bundled-terms";
import { refreshCreditsFromCatalog } from "@/lib/credit-sync";
import { normalizeBundledCatalog } from "@/lib/catalog-normalize";
import { CatalogIndex } from "@/lib/catalog-index";
import { idbGetCatalog, idbSetCatalog } from "@/lib/idb";
import type { Course, CourseKey, CourseSection, Term, TermCatalog } from "@/lib/models";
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
  rememberCatalogSubjects,
  saveUserData,
  STORAGE_KEY,
  type SchedulePlan,
  type UserData,
} from "@/lib/user";
import { canPlacePlanCourse, mergeRefreshedSections } from "@/lib/schedule/pins";
import { decodeDismissed, DISMISSED_EQUIVALENCE_KEY } from "./degree/suggestions";
import { catalogQuery } from "./search";
import { watchBatches } from "@/lib/watch-data";
import { syncClosedAlerts } from "@/lib/push-client";
import { compareWatchlist, newWatchItem } from "@/lib/watchlist";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

/** True when a catalog still needs the details fill pass: missing course details or unknown section restrictions (bundled terms ship with restrictions unloaded). */
export function missingDetails(catalog: TermCatalog): boolean {
  return catalog.courses.some((course) => !course.detailsLoaded) || catalog.sections.some((section) => section.restrictions == null);
}

export type ThemeChoice = "light" | "dark" | "system";

export type { TermOption };

declare global {
  interface Window {
    __termOrganizeQuery?: string;
  }
}

interface AppContextValue {
  ready: boolean;
  user: UserData;
  currentUser: () => UserData;
  updateUser: (fn: (user: UserData) => UserData) => string[];
  replaceUser: (data: UserData, removed?: Set<string>) => boolean;
  removedFields: string;
  dismissRemoval: () => void;
  unsavedFields: string;
  theme: ThemeChoice;
  setTheme: (theme: ThemeChoice) => void;
  termCode: string;
  setTermCode: (code: string) => void;
  terms: TermOption[];
  index: CatalogIndex | null;
  catalogStatus: "loading" | "building" | "ready" | "missing" | "error";
  catalogDetail: string | null;
  catalogError: string | null;
  rebuildTerm: () => Promise<void>;
  plan: SchedulePlan | null;
  ensurePlan: () => SchedulePlan;
  updatePlan: (id: string, fn: (plan: SchedulePlan) => SchedulePlan) => string[];
  addCourseToPlan: (key: CourseKey, planId?: string) => void;
  toggleSaved: (key: CourseKey) => void;
  isSaved: (key: CourseKey) => boolean;
  rememberCourse: (key: CourseKey) => void;
  rememberSearch: (query: string) => void;
  freeTextSearch: RefObject<string>;
  watchSection: (section: CourseSection) => void;
  unwatch: (crn: string) => void;
  isWatched: (crn: string) => boolean;
  applyLive: (key: CourseKey, patch: Partial<Course>, sections: CourseSection[]) => void;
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
  const pathname = usePathname();
  const informationOnly = isInformationPage(pathname);
  // Keep only the current free-text search across in-app navigation, outside UserData.
  const freeTextSearch = useRef(typeof window === "undefined" ? "" : window.__termOrganizeQuery ?? "");
  const [ready, setReady] = useState(false);
  const [removedFields, setRemovedFields] = useState("");
  const [unsavedFields, setUnsavedFields] = useState("");
  const readyRef = useRef(false);
  const [user, setUserState] = useState<UserData>(emptyUserData);
  // Keep a synchronous source of truth for continuations that resume before React renders.
  const userRef = useRef(user);
  const currentUser = useCallback(() => userRef.current, []);
  const setUser = useCallback((updater: UserData | ((prev: UserData) => UserData)) => {
    const next = typeof updater === "function" ? updater(userRef.current) : updater;
    if (next === userRef.current) return [];
    const removed = new Set<string>();
    const saved = readyRef.current ? saveUserData(next, removed) : mergeUserData(next, removed);
    setUnsavedFields([...removed].join(", "));
    // Unrelated edits must not invalidate a pending seat check or trigger another push upload.
    if (typeof updater === "function" && next.watchlist === userRef.current.watchlist) {
      saved.watchlist = userRef.current.watchlist;
    }
    userRef.current = saved;
    setUserState(saved);
    return [...removed];
  }, []);
  const [theme, setThemeState] = useState<ThemeChoice>("system");
  const [index, setIndex] = useState<CatalogIndex | null>(null);
  const [catalogStatus, setCatalogStatus] = useState<AppContextValue["catalogStatus"]>("loading");
  const [detailsTerm, setDetailsTerm] = useState<string | null>(null);
  const [catalogDetail, setCatalogDetail] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [terms, setTerms] = useState<TermOption[]>(bundledTermOptions());

  const termCode = initialTermCode(user.preferences.selectedTermCode);

  useEffect(() => {
    delete window.__termOrganizeQuery;
    const themeValue = localStorage.getItem(THEME_KEY);
    const savedTheme = themeValue === "dark" || themeValue === "light" ? themeValue : "system";
    if (themeValue && themeValue !== savedTheme) localStorage.removeItem(THEME_KEY);
    setThemeState(savedTheme);
    applyTheme(savedTheme);
  }, []);

  // A direct visit to the notices should not load or rewrite a saved plan.
  // Keep an existing session alive when its owner follows a footer link.
  useEffect(() => {
    if (informationOnly || ready) return;
    const removed = new Set<string>();
    const stored = loadUserData(removed);
    if (!stored.preferences.selectedTermCode) stored.preferences.selectedTermCode = newestBundledTermCode();
    setRemovedFields([...removed].join(", "));
    userRef.current = stored;
    setUserState(stored);
    const dismissed = localStorage.getItem(DISMISSED_EQUIVALENCE_KEY);
    if (dismissed) {
      const pairs = [...decodeDismissed(dismissed)].join("\n");
      if (pairs !== dismissed) localStorage.setItem(DISMISSED_EQUIVALENCE_KEY, pairs);
    }
    setReady(true);
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
  }, [informationOnly, ready]);

  useEffect(() => {
    if (!ready) return;
    function onStorage(event: StorageEvent) {
      if (event.key !== null && event.key !== STORAGE_KEY) return;
      const stored = loadUserData();
      // Decoding another tab's edit rebuilds even unchanged watches.
      const watches = userRef.current.watchlist;
      if (JSON.stringify(stored.watchlist) === JSON.stringify(watches)) stored.watchlist = watches;
      userRef.current = stored;
      setUserState(stored);
    }
    window.addEventListener("storage", onStorage);
    // Show omissions before the first write of a migrated browser session.
    readyRef.current = true;
    saveUserData(userRef.current);
    return () => {
      readyRef.current = false;
      window.removeEventListener("storage", onStorage);
    };
  }, [ready]);

  async function fillDescriptions(code: string, isCancelled: () => boolean) {
    let previous = Number.POSITIVE_INFINITY;
    for (let guard = 0; guard < 400; guard += 1) {
      if (isCancelled()) return;
      const res = await fetch(`/api/catalog/${code}/details`, { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { error?: string; remaining?: number; catalog?: TermCatalog };
      if (isCancelled()) return;
      if (!res.ok || !body.catalog) {
        setCatalogDetail(body.error ?? "Could not load this term's course descriptions.");
        return;
      }
      await idbSetCatalog(code, body.catalog);
      if (isCancelled()) return;
      setIndex(CatalogIndex.build(body.catalog));
      const remaining = body.remaining ?? 0;
      if (remaining <= 0) {
        setCatalogDetail(null);
        return;
      }
      if (remaining >= previous) {
        setCatalogDetail("Some course descriptions could not be read from Banner.");
        return;
      }
      previous = remaining;
      setCatalogDetail(`Loading this term's course descriptions from Banner… ${remaining} left`);
    }
  }

  // Home uses the snapshot. Each batch of descriptions returns a full catalog,
  // so wait until a planner page needs those details before requesting one.
  const showDetails = !informationOnly && pathname !== "/";
  useEffect(() => {
    if (!showDetails || detailsTerm !== termCode) return;
    let cancelled = false;
    void fillDescriptions(termCode, () => cancelled)
      .catch(() => {
        if (!cancelled) setCatalogDetail("Could not load this term's course descriptions.");
      })
      .finally(() => {
        if (!cancelled) setDetailsTerm(null);
      });
    return () => {
      cancelled = true;
    };
  }, [showDetails, detailsTerm, termCode]);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    setDetailsTerm(null);
    setCatalogStatus("loading");
    setCatalogDetail(null);
    setCatalogError(null);
    setIndex(null);
    (async () => {
      try {
        const cached = await idbGetCatalog(termCode);
        if (cancelled) return;
        if (cached) {
          setIndex(CatalogIndex.build(cached));
          setCatalogStatus("ready");
        }
        let remote: TermCatalog | null = null;
        try {
          remote = await fetchCatalog(termCode);
        } catch (error) {
          if (!cached) throw error;
        }
        if (cancelled) return;
        if (remote && (!cached || catalogIsNewer(remote, cached))) {
          setIndex(CatalogIndex.build(remote));
          setCatalogStatus("ready");
          void idbSetCatalog(termCode, remote);
          if (missingDetails(remote)) setDetailsTerm(termCode);
          return;
        }
        const shown = remote ?? cached;
        if (shown) {
          if (missingDetails(shown)) setDetailsTerm(termCode);
          return;
        }
        await installBuiltCatalog(termCode, cancelledCheck);
      } catch (error) {
        if (cancelled) return;
        setCatalogStatus("error");
        setCatalogError(error instanceof Error ? error.message : "Couldn't load the catalog.");
      }

      function cancelledCheck() {
        return cancelled;
      }

      async function installBuiltCatalog(code: string, isCancelled: () => boolean) {
        setCatalogStatus("building");
        setCatalogDetail("Downloading every section of this term from Banner…");
        const res = await fetch(`/api/catalog/${code}`, { method: "POST" });
        const body = (await res.json().catch(() => ({}))) as TermCatalog & { error?: string };
        if (isCancelled()) return;
        if (!res.ok) throw new Error(body.error ?? "Couldn't download that term.");
        await idbSetCatalog(code, body);
        if (isCancelled()) return;
        setIndex(CatalogIndex.build(body));
        setCatalogStatus("ready");
        setCatalogDetail(null);
        if (missingDetails(body)) setDetailsTerm(code);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [termCode, ready]);

  useEffect(() => {
    if (!ready || !index || index.catalog.term.code !== termCode) return;
    rememberCatalogSubjects(index.courseCountBySubject.keys());
    setUser((prev) => {
      const next = refreshCreditsFromCatalog(prev, termCode, (key) => index.course(key));
      return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
    });
  }, [ready, index, termCode, setUser]);

  useEffect(() => {
    if (!ready) return;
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
  }, [ready]);

  const replaceUser = useCallback((data: UserData, removed = new Set<string>()) => {
    if (!readyRef.current) return false;
    // setUser writes synchronously before publishing to React or the seat checker.
    try {
      setUser(data);
    } catch {
      return false;
    }
    freeTextSearch.current = "";
    setRemovedFields([...removed].join(", "));
    return true;
  }, [setUser]);

  const setTheme = useCallback((next: ThemeChoice) => {
    setThemeState(next);
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  }, []);

  const setTermCode = useCallback((code: string) => {
    setUser((prev) => ({ ...prev, preferences: { ...prev.preferences, selectedTermCode: code } }));
  }, [setUser]);

  const rebuildTerm = useCallback(async () => {
    setDetailsTerm(null);
    setCatalogStatus("building");
    setCatalogDetail("Downloading every section of this term from Banner…");
    setCatalogError(null);
    try {
      const res = await fetch(`/api/catalog/${termCode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshDetails: true }),
      });
      const body = (await res.json().catch(() => ({}))) as TermCatalog & { error?: string };
      if (!res.ok) throw new Error(body.error ?? "Couldn't download that term.");
      await idbSetCatalog(termCode, body);
      setIndex(CatalogIndex.build(body));
      setCatalogStatus("ready");
      setCatalogDetail(null);
      if (missingDetails(body)) setDetailsTerm(termCode);
    } catch (error) {
      setCatalogStatus("error");
      setCatalogError(error instanceof Error ? error.message : "Couldn't download that term.");
    }
  }, [termCode]);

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
  }, [termCode, setUser]);

  const updatePlan = useCallback((id: string, fn: (plan: SchedulePlan) => SchedulePlan) => {
    return setUser((prev) => ({
      ...prev,
      plans: prev.plans.map((item) => (item.id === id ? { ...fn(item), updatedAt: Date.now() } : item)),
    }));
  }, [setUser]);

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
    [termCode, setUser],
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
    [termCode, setUser],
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
    [termCode, setUser],
  );

  const rememberSearch = useCallback((query: string) => {
    const text = catalogQuery(query, index, "history");
    if (text.length < 2) return;
    setUser((prev) => ({ ...prev, searchHistory: [text, ...prev.searchHistory.filter((item) => item.toLowerCase() !== text.toLowerCase())].slice(0, 12) }));
  }, [index, setUser]);

  const watchSection = useCallback((section: CourseSection) => {
    const item = newWatchItem(section, termCode, Date.now());
    setUser((prev) => {
      const rest = prev.watchlist.filter((watched) => !(watched.termCode === termCode && watched.crn === section.crn));
      return { ...prev, watchlist: [item, ...rest] };
    });
  }, [termCode, setUser]);

  const unwatch = useCallback(
    (crn: string) => {
      setUser((prev) => ({ ...prev, watchlist: prev.watchlist.filter((item) => !(item.termCode === termCode && item.crn === crn)) }));
    },
    [termCode, setUser],
  );

  const isWatched = useCallback(
    (crn: string) => user.watchlist.some((item) => item.termCode === termCode && item.crn === crn),
    [user.watchlist, termCode],
  );

  const applyLive = useCallback((key: CourseKey, patch: Partial<Course>, sections: CourseSection[]) => {
    setIndex((prev) => {
      if (!prev) return prev;
      const pins = userRef.current.plans.flatMap((plan) => {
        if (plan.termCode !== prev.catalog.term.code) return [];
        const pinned = plan.courses.flatMap((course) => (course.pinnedCRN && sameKey(course.key, key) ? [course.pinnedCRN] : []));
        const selected = plan.selectedCRNs.filter((crn) => {
          const section = prev.sectionByCRN(crn);
          return section != null && sameKey({ subject: section.subject, number: section.number }, key);
        });
        return [...pinned, ...selected];
      });
      const merged = mergeRefreshedSections(prev.sectionsOf(key), sections, pins);
      const existing = prev.course(key);
      const course = existing ? { ...existing, ...patch, postreqs: patch.postreqs ?? existing.postreqs } : null;
      return prev.replaceCourse(key, course, merged);
    });
  }, []);

  const refreshWatchlist = useCallback(async (automatic = false) => {
    const watches = userRef.current.watchlist;
    if (!watches.length) return null;
    // A watchlist is immutable. Its identity changes on every edit, import or successful check.
    const stale = () => !readyRef.current || userRef.current.watchlist !== watches ||
      (automatic && !userRef.current.preferences.autoRefreshSeats);
    const cancelled = "Watchlist changed. Check again for current seats.";
    const live: Record<string, Record<string, CourseSection[]>> = {};
    let failed = false;
    for (const batch of watchBatches(watches)) {
      if (stale()) return cancelled;
      try {
        const res = await fetch("/api/banner/watch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(batch),
        });
        if (!res.ok) throw new Error("Seat check failed.");
        const { sections } = (await res.json()) as { sections: CourseSection[] };
        const byCourse = live[batch.term] ??= {};
        for (const section of sections) {
          (byCourse[keyId(courseKeyOf(section))] ??= []).push(section);
        }
      } catch {
        failed = true;
      }
    }
    if (stale()) return cancelled;
    const outcome = compareWatchlist(watches, live);
    let unsaved = "";
    try {
      setUser((prev) => ({ ...prev, watchlist: outcome.items }));
    } catch {
      // Storage is full or blocked. The alerts from this check still need to be shown.
      unsaved = "These results could not be saved.";
    }
    const checked = userRef.current.watchlist;
    const changed = () => !readyRef.current || userRef.current.watchlist !== checked;
    if (outcome.alerts.length && userRef.current.preferences.notificationsEnabled && typeof Notification !== "undefined" && Notification.permission === "granted") {
      const registration = await navigator.serviceWorker?.ready.catch(() => null);
      for (const alert of outcome.alerts) {
        if (changed() || !userRef.current.preferences.notificationsEnabled || Notification.permission !== "granted") break;
        if (registration) await registration.showNotification(alert.title, { body: alert.body, data: { url: alert.url } });
        else new Notification(alert.title, { body: alert.body });
      }
    }
    if (changed()) return cancelled;
    const count = outcome.alerts.length;
    const alerts = count ? `${count} seat alert${count === 1 ? "" : "s"}.` : "";
    const incomplete = failed || outcome.missingIDs.length ? "Some sections could not be checked. Try again." : "";
    return [alerts, incomplete, unsaved].filter(Boolean).join(" ") || null;
  }, [setUser]);

  useEffect(() => {
    if (!ready || !user.preferences.autoRefreshSeats || !user.watchlist.length) return;
    const minutes = Math.max(1, user.preferences.watchlistIntervalMinutes || 15);
    const id = window.setInterval(() => {
      void refreshWatchlist(true);
    }, minutes * 60_000);
    return () => window.clearInterval(id);
  }, [ready, user.preferences.autoRefreshSeats, user.preferences.watchlistIntervalMinutes, user.watchlist.length, refreshWatchlist]);

  useEffect(() => {
    if (!ready || !user.preferences.backgroundRefreshEnabled) return;
    const watchlistIntervalMinutes = user.preferences.watchlistIntervalMinutes;
    void syncClosedAlerts(user.watchlist, watchlistIntervalMinutes, () => {
      const current = currentUser();
      return readyRef.current && current.preferences.backgroundRefreshEnabled &&
        current.preferences.watchlistIntervalMinutes === watchlistIntervalMinutes && current.watchlist === user.watchlist;
    });
  }, [currentUser, ready, user.preferences.backgroundRefreshEnabled, user.preferences.watchlistIntervalMinutes, user.watchlist]);

  const value: AppContextValue = {
    ready,
    user,
    currentUser,
    updateUser: setUser,
    replaceUser,
    removedFields,
    dismissRemoval: () => setRemovedFields(""),
    unsavedFields,
    theme,
    setTheme,
    termCode,
    setTermCode,
    terms,
    index,
    catalogStatus,
    catalogDetail,
    catalogError,
    rebuildTerm,
    plan,
    ensurePlan,
    updatePlan,
    addCourseToPlan,
    toggleSaved,
    isSaved,
    rememberCourse,
    rememberSearch,
    freeTextSearch,
    watchSection,
    unwatch,
    isWatched,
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
