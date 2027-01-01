"use client";

import { bundledTermCodes, bundledTermOptions, initialTermCode, mergeTermOptions, newestBundledTermCode, TERM_CODE_PATTERN, type TermOption } from "@/lib/bundled-terms";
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
  readRecentCourseUpdate,
  readUserStorage,
  newId,
  nextColorIndex,
  saveUserData,
  storageIsCurrent,
  USER_STORAGE_KEY,
  type SchedulePlan,
  type UserData,
  type UserStorage,
} from "@/lib/user";
import { canPlacePlanCourse, mergeRefreshedSections } from "@/lib/schedule/pins";
import { syncClosedAlerts } from "@/lib/push-client";
import { compareWatchlist, newWatchItem } from "@/lib/watchlist";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

/** True when a catalog still needs the details fill pass: missing course details or unknown section restrictions (bundled terms ship with restrictions unloaded). */
export function missingDetails(catalog: TermCatalog): boolean {
  return catalog.courses.some((course) => !course.detailsLoaded) || catalog.sections.some((section) => section.restrictions == null);
}

export type ThemeChoice = "light" | "dark" | "system";

export type { TermOption };

interface AppContextValue {
  ready: boolean;
  user: UserData;
  updateUser: (fn: (user: UserData) => UserData) => void;
  storageStatus: "loading" | "saved" | "failed" | "changed";
  replacementPending: boolean;
  replaceUser: (user: UserData) => Promise<boolean>;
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
  updatePlan: (id: string, fn: (plan: SchedulePlan) => SchedulePlan) => void;
  addCourseToPlan: (key: CourseKey, planId?: string) => void;
  toggleSaved: (key: CourseKey) => void;
  isSaved: (key: CourseKey) => boolean;
  rememberCourse: (key: CourseKey) => void;
  rememberSearch: (query: string) => void;
  watchSection: (section: CourseSection) => void;
  unwatch: (crn: string) => void;
  isWatched: (crn: string) => boolean;
  applyLive: (key: CourseKey, patch: Partial<Course>, sections: CourseSection[]) => void;
  canSyncWatchlist: () => boolean;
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
  const storage = useRef<UserStorage | null>(null);
  const writes = useRef(Promise.resolve(false));
  const replacing = useRef(false);
  const [replacementPending, setReplacementPending] = useState(false);
  const [lastSave, setLastSave] = useState<UserData | "loading" | "failed" | "changed">("loading");
  const [user, setUser] = useState<UserData>(emptyUserData());
  const userRef = useRef(user);
  userRef.current = user;
  const storageStatus = typeof lastSave === "string" ? lastSave : lastSave === user ? "saved" : "loading";
  const [theme, setThemeState] = useState<ThemeChoice>("system");
  const [index, setIndex] = useState<CatalogIndex | null>(null);
  const [catalogStatus, setCatalogStatus] = useState<AppContextValue["catalogStatus"]>("loading");
  const [catalogDetail, setCatalogDetail] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [terms, setTerms] = useState<TermOption[]>(bundledTermOptions());

  const termCode = initialTermCode(user.preferences.selectedTermCode);

  useEffect(() => {
    storage.current = readUserStorage();
    const stored = storage.current.data;
    if (!stored.preferences.selectedTermCode) stored.preferences.selectedTermCode = newestBundledTermCode();
    setUser(stored);
    let savedTheme: ThemeChoice = "system";
    try {
      const value = localStorage.getItem(THEME_KEY);
      if (value === "light" || value === "dark") savedTheme = value;
    } catch {
      // Storage can be disabled by browser privacy settings.
    }
    setThemeState(savedTheme);
    applyTheme(savedTheme);
    setReady(true);
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
    function onStorage(event: StorageEvent) {
      if (event.key !== USER_STORAGE_KEY && event.key !== null) return;
      const previous = storage.current;
      if (!previous || storageIsCurrent(previous)) return;
      if (!replacing.current && previous.data === userRef.current) {
        const updated = readRecentCourseUpdate(previous);
        if (updated) {
          storage.current = updated;
          userRef.current = updated.data;
          setUser(updated.data);
          setLastSave(updated.data);
          return;
        }
      }
      storage.current = null;
      setLastSave("changed");
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const persist = useCallback((next: UserData, replace = false) => {
    // Use the revision from the preceding save in this tab. Skip autosaves
    // superseded by a newer edit while waiting.
    writes.current = writes.current.then(async () => {
      const previous = storage.current;
      if (!previous || (!replace && next !== userRef.current)) return false;
      const saved = await saveUserData(next, previous, replace);
      if (storage.current !== previous) return false;
      if (!saved) {
        if (!replace) setLastSave("failed");
        return false;
      }
      storage.current = saved;
      if (replace) {
        userRef.current = next;
        setUser(next);
      }
      if (next === userRef.current) setLastSave(next);
      return true;
    });
    return writes.current;
  }, []);

  useEffect(() => {
    if (ready) void persist(user);
  }, [user, ready, persist]);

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

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    setCatalogStatus("loading");
    setCatalogDetail(null);
    setCatalogError(null);
    setIndex(null);
    (async () => {
      try {
        let cached = await idbGetCatalog(termCode);
        if (cancelled) return;
        if (cached) {
          try {
            setIndex(CatalogIndex.build(cached));
            setCatalogStatus("ready");
          } catch {
            // A malformed nested prerequisite can still fail during indexing.
            cached = null;
          }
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
        if (missingDetails(body)) void fillDescriptions(code, isCancelled);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [termCode, ready]);

  // Guard callbacks immediately, including background work and a second
  // confirmation before React has rendered the pending state.
  const updateUser = useCallback((fn: (user: UserData) => UserData) => {
    if (!replacing.current) setUser(fn);
  }, []);

  const replaceUser = useCallback(async (next: UserData) => {
    if (replacing.current) return false;
    replacing.current = true;
    setReplacementPending(true);
    try {
      return await persist(next, true);
    } finally {
      replacing.current = false;
      setReplacementPending(false);
    }
  }, [persist]);

  useEffect(() => {
    if (!ready || !index || index.catalog.term.code !== termCode) return;
    updateUser((prev) => {
      const next = refreshCreditsFromCatalog(prev, termCode, (key) => index.course(key));
      return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
    });
  }, [ready, index, termCode, updateUser]);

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

  const setTheme = useCallback((next: ThemeChoice) => {
    setThemeState(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Still apply the theme for this session.
    }
    applyTheme(next);
  }, []);

  const setTermCode = useCallback((code: string) => {
    if (!TERM_CODE_PATTERN.test(code)) return;
    updateUser((prev) => ({ ...prev, preferences: { ...prev.preferences, selectedTermCode: code } }));
  }, [updateUser]);

  const rebuildTerm = useCallback(async () => {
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
      if (missingDetails(body)) void fillDescriptions(termCode, () => false);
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
    updateUser((prev) => {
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
  }, [updateUser, termCode]);

  const updatePlan = useCallback((id: string, fn: (plan: SchedulePlan) => SchedulePlan) => {
    updateUser((prev) => ({
      ...prev,
      plans: prev.plans.map((item) => (item.id === id ? { ...fn(item), updatedAt: Date.now() } : item)),
    }));
  }, [updateUser]);

  const addCourseToPlan = useCallback(
    (key: CourseKey, planId?: string) => {
      updateUser((prev) => {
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
    [updateUser, termCode],
  );

  const toggleSaved = useCallback(
    (key: CourseKey) => {
      updateUser((prev) => {
        const id = `${termCode}|${keyId(key)}`;
        const exists = prev.saved.some((item) => `${item.termCode}|${keyId(item.key)}` === id);
        return {
          ...prev,
          saved: exists ? prev.saved.filter((item) => `${item.termCode}|${keyId(item.key)}` !== id) : [{ termCode, key, savedAt: Date.now() }, ...prev.saved],
        };
      });
    },
    [updateUser, termCode],
  );

  const isSaved = useCallback(
    (key: CourseKey) => user.saved.some((item) => item.termCode === termCode && sameKey(item.key, key)),
    [user.saved, termCode],
  );

  const rememberCourse = useCallback(
    (key: CourseKey) => {
      updateUser((prev) => {
        const rest = prev.recents.filter((item) => !(item.termCode === termCode && sameKey(item.key, key)));
        return { ...prev, recents: [{ termCode, key, viewedAt: Date.now() }, ...rest].slice(0, 24) };
      });
    },
    [updateUser, termCode],
  );

  const rememberSearch = useCallback((query: string) => {
    const text = query.trim();
    if (text.length < 2) return;
    updateUser((prev) => ({ ...prev, searchHistory: [text, ...prev.searchHistory.filter((item) => item.toLowerCase() !== text.toLowerCase())].slice(0, 12) }));
  }, [updateUser]);

  const watchSection = useCallback((section: CourseSection) => {
    const item = newWatchItem(section, termCode, Date.now());
    updateUser((prev) => {
      const rest = prev.watchlist.filter((watched) => !(watched.termCode === termCode && watched.crn === section.crn));
      return { ...prev, watchlist: [item, ...rest] };
    });
  }, [updateUser, termCode]);

  const unwatch = useCallback(
    (crn: string) => {
      updateUser((prev) => ({ ...prev, watchlist: prev.watchlist.filter((item) => !(item.termCode === termCode && item.crn === crn)) }));
    },
    [updateUser, termCode],
  );

  const isWatched = useCallback(
    (crn: string) => user.watchlist.some((item) => item.termCode === termCode && item.crn === crn),
    [user.watchlist, termCode],
  );

  // Restart automatic work when the relevant changes commit. Recheck the
  // exact profile after asynchronous subscription lookups and before each tick.
  const committed = typeof lastSave === "string" ? null : lastSave;
  const savedWatchlist = committed?.watchlist;
  const savedInterval = committed?.preferences.watchlistIntervalMinutes;
  const canSyncWatchlist = useCallback(() => {
    const saved = storage.current;
    return !replacing.current && saved?.data === userRef.current && saved.data.watchlist === savedWatchlist &&
      saved.data.preferences.watchlistIntervalMinutes === savedInterval &&
      storageIsCurrent(saved);
  }, [savedWatchlist, savedInterval]);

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
    // A response for an old watchlist must not undo an import or erase.
    if (replacing.current || userRef.current.watchlist !== user.watchlist) return null;
    updateUser((prev) => prev.watchlist === user.watchlist ? { ...prev, watchlist: outcome.items } : prev);
    if (outcome.alerts.length && user.preferences.notificationsEnabled && typeof Notification !== "undefined" && Notification.permission === "granted") {
      const registration = await navigator.serviceWorker?.ready.catch(() => null);
      for (const alert of outcome.alerts) {
        if (registration) await registration.showNotification(alert.title, { body: alert.body, data: { url: alert.url } });
        else new Notification(alert.title, { body: alert.body });
      }
    }
    return outcome.alerts.length ? `${outcome.alerts.length} seat alert${outcome.alerts.length === 1 ? "" : "s"}.` : null;
  }, [updateUser, user.watchlist, user.preferences.notificationsEnabled]);

  useEffect(() => {
    if (!committed?.preferences.autoRefreshSeats || !savedWatchlist?.length) return;
    const minutes = Math.max(1, savedInterval || 15);
    const id = window.setInterval(() => {
      if (canSyncWatchlist()) void refreshWatchlist();
    }, minutes * 60_000);
    return () => window.clearInterval(id);
  }, [canSyncWatchlist, committed?.preferences.autoRefreshSeats, savedInterval, savedWatchlist, refreshWatchlist]);

  const alertRevision = useMemo(() => {
    if (!committed?.preferences.backgroundRefreshEnabled || !savedWatchlist || !savedInterval) return null;
    return { watchlist: savedWatchlist, interval: savedInterval };
  }, [committed?.preferences.backgroundRefreshEnabled, savedInterval, savedWatchlist]);
  const uploadedAlerts = useRef<typeof alertRevision>(null);
  const alertWrites = useRef(Promise.resolve());
  useEffect(() => {
    // Retry on every commit until the server accepts this revision, even if
    // the last watch was removed and there is no refresh timer left.
    if (!alertRevision || replacementPending || uploadedAlerts.current === alertRevision) return;
    let cancelled = false;
    const canUpload = () => !cancelled && canSyncWatchlist();
    // Keep a slow older POST from finishing after a newer removal.
    alertWrites.current = alertWrites.current.then(async () => {
      if (uploadedAlerts.current === alertRevision || !canUpload()) return;
      const sent = await syncClosedAlerts(alertRevision.watchlist, alertRevision.interval, canUpload);
      if (sent) uploadedAlerts.current = alertRevision;
    });
    return () => { cancelled = true; };
  }, [alertRevision, canSyncWatchlist, committed, replacementPending]);

  const value: AppContextValue = {
    ready,
    user,
    updateUser,
    storageStatus,
    replacementPending,
    replaceUser,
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
    watchSection,
    unwatch,
    isWatched,
    applyLive,
    canSyncWatchlist,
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
