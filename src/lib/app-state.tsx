"use client";

import { initialTermCode, newestBundledTermCode, type TermOption } from "@/lib/bundled-terms";
import { refreshCreditsFromCatalog } from "@/lib/credit-sync";
import { useCatalog } from "@/lib/use-catalog";
import type { Course, CourseKey, CourseSection, Term } from "@/lib/models";
import { courseKeyOf, keyId, sameKey, termName } from "@/lib/models";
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
import { watchBatches } from "@/lib/watch-data";
import { syncClosedAlerts } from "@/lib/push-client";
import { compareWatchlist, newWatchItem } from "@/lib/watchlist";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

export { fetchCatalog, missingDetails } from "./use-catalog";

/* eslint-disable react-hooks/exhaustive-deps -- setUser is a stable wrapper around useState. */

export type ThemeChoice = "light" | "dark" | "system";

export type { TermOption };

interface AppContextValue extends Omit<ReturnType<typeof useCatalog>, "setIndex"> {
  ready: boolean;
  user: UserData;
  currentUser: () => UserData;
  updateUser: (fn: (user: UserData) => UserData) => string[];
  replaceUser: (user: UserData) => void;
  theme: ThemeChoice;
  setTheme: (theme: ThemeChoice) => void;
  termCode: string;
  setTermCode: (code: string) => void;
  plan: SchedulePlan | null;
  ensurePlan: () => SchedulePlan;
  updatePlan: (id: string, fn: (plan: SchedulePlan) => SchedulePlan) => string[];
  addCourseToPlan: (key: CourseKey, planId?: string) => void;
  toggleSaved: (key: CourseKey) => void;
  isSaved: (key: CourseKey) => boolean;
  rememberCourse: (key: CourseKey) => void;
  freeTextSearch: RefObject<string>;
  rememberSearch: (query: string) => void;
  watchSection: (section: CourseSection) => void;
  unwatch: (crn: string) => void;
  isWatched: (crn: string) => boolean;
  applyLive: (key: CourseKey, patch: Partial<Course>, sections: CourseSection[]) => void;
  refreshWatchlist: () => Promise<void>;
  alertSync: "error" | "retrying" | null;
  retryAlertSync: () => void;
  watchCheck: { state: "loading" | "error" | "done"; message: string } | null;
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
  // Keep a synchronous source of truth for continuations that resume before React renders.
  const userRef = useRef(user);
  const freeTextSearch = useRef("");
  const currentUser = useCallback(() => userRef.current, []);
  const setUser = useCallback((updater: UserData | ((prev: UserData) => UserData)) => {
    const next = typeof updater === "function" ? updater(userRef.current) : updater;
    if (next === userRef.current) return [];
    const removed = new Set<string>();
    const saved = readyRef.current ? saveUserData(next, removed) : mergeUserData(next, removed);
    // Preserve unchanged watches across edits so a pending check can recognize them and
    // unrelated edits do not trigger another push upload. Imports and newly added
    // sections always use the filtered copies.
    if (typeof updater === "function") {
      const previous = userRef.current.watchlist;
      if (next.watchlist === previous) {
        saved.watchlist = previous;
      } else if (next.watchlist.length === saved.watchlist.length) {
        const existing = new Set(previous);
        saved.watchlist = saved.watchlist.map((watch, i) => existing.has(next.watchlist[i]) ? next.watchlist[i] : watch);
      }
    }
    userRef.current = saved;
    setUserState(saved);
    return [...removed];
  }, []);
  const [theme, setThemeState] = useState<ThemeChoice>("system");
  const termCode = initialTermCode(user.preferences.selectedTermCode);
  const { setIndex, ...catalog } = useCatalog(ready, termCode);
  const { index } = catalog;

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
    function onStorage(event: StorageEvent) {
      if (event.key !== null && event.key !== STORAGE_KEY) return;
      userRef.current = loadUserData();
      setUserState(userRef.current);
    }
    window.addEventListener("storage", onStorage);
    return () => {
      readyRef.current = false;
      window.removeEventListener("storage", onStorage);
    };
  }, []);


  useEffect(() => {
    if (!ready || !index || index.catalog.term.code !== termCode) return;
    rememberCatalogSubjects(index.courseCountBySubject.keys());
    setUser((prev) => {
      const next = refreshCreditsFromCatalog(prev, termCode, (key) => index.course(key));
      return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
    });
  }, [ready, index, termCode, setUser]);

  const replaceUser = useCallback((next: UserData) => {
    freeTextSearch.current = "";
    setUser(next);
  }, []);

  const setTheme = useCallback((next: ThemeChoice) => {
    setThemeState(next);
    localStorage.setItem(THEME_KEY, next);
    applyTheme(next);
  }, []);

  const setTermCode = useCallback((code: string) => {
    setUser((prev) => ({ ...prev, preferences: { ...prev.preferences, selectedTermCode: code } }));
  }, []);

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
    return setUser((prev) => ({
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

  const [watchCheck, setWatchCheck] = useState<AppContextValue["watchCheck"]>(null);
  const checkRequest = useRef<AbortController | null>(null);
  const refreshWatchlist = useCallback(async (automatic = false) => {
    const watches = userRef.current.watchlist;
    if (!watches.length || (automatic && checkRequest.current)) return;
    checkRequest.current?.abort();
    const controller = new AbortController();
    checkRequest.current = controller;
    const { signal } = controller;
    const cancelled = () => signal.aborted || !readyRef.current ||
      (automatic && !userRef.current.preferences.autoRefreshSeats);
    setWatchCheck({ state: "loading", message: "Checking watched seats with Banner..." });
    try {
      const live: Record<string, Record<string, CourseSection[]>> = {};
      // Edits retain unchanged watch objects. An import or a remove and re-add creates new ones.
      const dispatched = new Set(watches);
      for (const batch of watchBatches(watches)) {
        if (cancelled()) break;
        const remaining = new Set(userRef.current.watchlist
          .filter((item) => dispatched.has(item) && item.termCode === batch.term)
          .map((item) => keyId(item.courseKey)));
        const courses = batch.courses.filter((key) => remaining.has(keyId(key)));
        if (!courses.length) continue;
        try {
          const res = await fetch("/api/banner/watch", {
            signal,
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ term: batch.term, courses }),
          });
          if (!res.ok) continue;
          const { sections } = (await res.json()) as { sections: CourseSection[] };
          if (!Array.isArray(sections)) continue;
          const checked = Object.fromEntries(courses.map((key) => [keyId(key), [] as CourseSection[]]));
          for (const section of sections) checked[keyId(courseKeyOf(section))]?.push(section);
          Object.assign(live[batch.term] ??= {}, checked);
        } catch {
          // Leave this batch unchecked and continue with the other courses.
        }
      }
      if (signal.aborted || !readyRef.current) return;
      const current = userRef.current.watchlist;
      const surviving = current.filter((item) => dispatched.has(item));
      if (cancelled() || !surviving.length) {
        setWatchCheck(null);
        return;
      }
      const checked = surviving.filter((item) => live[item.termCode]?.[keyId(item.courseKey)]);
      if (!checked.length) {
        setWatchCheck({ state: "error", message: "Banner couldn't check seats. Showing the last known counts." });
        return;
      }
      const outcome = compareWatchlist(checked, live);
      const updates = new Map(checked.map((item, i) => [item, outcome.items[i]]));
      const watchlist = current.map((item) => updates.get(item) ?? item);
      setUser((prev) => ({ ...prev, watchlist }));
      const savedWatches = userRef.current.watchlist;
      const changed = () => signal.aborted || !readyRef.current || userRef.current.watchlist !== savedWatches;
      const count = outcome.alerts.length;
      const missing = outcome.missingIDs.length;
      const failed = checked.length < surviving.length;
      const summary = count ? `${count} seat alert${count === 1 ? "" : "s"}.` : "Checked. No new openings.";
      const unavailable = missing ? ` ${missing} watched section${missing === 1 ? " is" : "s are"} no longer listed.` : "";
      const message = summary + unavailable + (failed ? " Some sections could not be checked." : "");
      const state = failed ? "error" : "done";
      setWatchCheck({ state, message });
      if (count && userRef.current.preferences.notificationsEnabled && typeof Notification !== "undefined" && Notification.permission === "granted") {
        try {
          const registration = await navigator.serviceWorker?.getRegistration();
          for (const alert of outcome.alerts) {
            if (changed() || !userRef.current.preferences.notificationsEnabled || Notification.permission !== "granted") break;
            if (registration) await registration.showNotification(alert.title, { body: alert.body, data: { url: alert.url } });
            else new Notification(alert.title, { body: alert.body });
          }
        } catch {
          if (!changed()) setWatchCheck({ state, message: `${message} The browser couldn't show a notification.` });
        }
      }
    } finally {
      if (checkRequest.current === controller) checkRequest.current = null;
    }
  }, []);

  useEffect(() => () => checkRequest.current?.abort(), []);

  useEffect(() => {
    if (!ready || !user.preferences.autoRefreshSeats || !user.watchlist.length) return;
    const minutes = Math.max(1, user.preferences.watchlistIntervalMinutes || 15);
    const id = window.setInterval(() => {
      void refreshWatchlist(true);
    }, minutes * 60_000);
    return () => window.clearInterval(id);
  }, [ready, user.preferences.autoRefreshSeats, user.preferences.watchlistIntervalMinutes, user.watchlist.length, refreshWatchlist]);

  const [alertSync, setAlertSync] = useState<AppContextValue["alertSync"]>(null);
  const [syncAttempt, setSyncAttempt] = useState(0);
  useEffect(() => {
    if (!ready || !user.preferences.backgroundRefreshEnabled) {
      setAlertSync(null);
      return;
    }
    let active = true;
    const { watchlistIntervalMinutes } = user.preferences;
    const currentList = () => {
      const current = currentUser();
      return active && readyRef.current && current.preferences.backgroundRefreshEnabled &&
        current.preferences.watchlistIntervalMinutes === watchlistIntervalMinutes && current.watchlist === user.watchlist;
    };
    setAlertSync((previous) => previous && "retrying");
    void syncClosedAlerts(user.watchlist, watchlistIntervalMinutes, currentList).then(
      () => { if (currentList()) setAlertSync(null); },
      () => { if (currentList()) setAlertSync("error"); },
    );
    return () => { active = false; };
  }, [ready, user.preferences.backgroundRefreshEnabled, user.preferences.watchlistIntervalMinutes, user.watchlist, syncAttempt]);

  const value: AppContextValue = {
    ready,
    user,
    currentUser,
    updateUser: setUser,
    replaceUser,
    theme,
    setTheme,
    termCode,
    setTermCode,
    ...catalog,
    plan,
    ensurePlan,
    updatePlan,
    addCourseToPlan,
    toggleSaved,
    isSaved,
    rememberCourse,
    freeTextSearch,
    rememberSearch,
    watchSection,
    unwatch,
    isWatched,
    applyLive,
    refreshWatchlist,
    watchCheck,
    alertSync,
    retryAlertSync: () => setSyncAttempt((value) => value + 1),
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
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
