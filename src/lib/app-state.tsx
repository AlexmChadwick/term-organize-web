"use client";

import { bundledTermCodes, bundledTermOptions, initialTermCode, mergeTermOptions, newestBundledTermCode, type TermOption } from "@/lib/bundled-terms";
import { refreshCreditsFromCatalog } from "@/lib/credit-sync";
import { normalizeBundledCatalog } from "@/lib/catalog-normalize";
import { CatalogIndex } from "@/lib/catalog-index";
import { idbGetCatalog, idbSetCatalog } from "@/lib/idb";
import type { Course, CourseKey, CourseSection, Term, TermCatalog } from "@/lib/models";
import { catalogIsNewer, keyId, sameKey, termName } from "@/lib/models";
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
  STORAGE_KEY,
  watchId,
  type SchedulePlan,
  type UserData,
} from "@/lib/user";
import { canPlacePlanCourse, mergeRefreshedSections } from "@/lib/schedule/pins";
import {
  disableClosedAlerts, nextRevision, pendingRemoval, readPushState, removalKey, retryUntilConfirmed, syncClosedAlerts,
} from "@/lib/push-client";
import { foregroundClaimMs } from "@/lib/push-logic";
import { compareCurrentWatches, fetchWatchlist, sameWatchBaseline } from "@/lib/watch-refresh";
import { newWatchItem, withWatchCheck } from "@/lib/watchlist";
import { deliverOpenings, type ForegroundAlert } from "./watch-foreground";
import { flushSync } from "react-dom";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

/** True when a catalog still needs the details fill pass: missing course details or unknown section restrictions (bundled terms ship with restrictions unloaded). */
export function missingDetails(catalog: TermCatalog): boolean {
  return catalog.courses.some((course) => !course.detailsLoaded) || catalog.sections.some((section) => section.restrictions == null);
}

/* eslint-disable react-hooks/exhaustive-deps -- setUser is a stable wrapper around useState. */

export type ThemeChoice = "light" | "dark" | "system";
type RemovalStatus = "removed" | "replaced" | "absent" | "pending" | "unavailable";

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
  refreshWatchlist: () => Promise<boolean>;
  watchCheckStatus: string;
  checkingWatches: boolean;
  retryRemoval: boolean;
  removeClosedAlerts: () => Promise<RemovalStatus>;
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
  const [user, setUserState] = useState<UserData>(emptyUserData());
  const [retryRemoval, setRetryRemoval] = useState(false);
  // Use the shared snapshot at the point of the edit. React may replay state
  // updaters, so keep storage and revision allocation outside those callbacks.
  const setUser = useCallback((updater: UserData | ((prev: UserData) => UserData), source: "edit" | "check" = "edit") => {
    const prev = loadUserData();
    const next = typeof updater === "function" ? updater(prev) : updater;
    if (next === prev) return;
    if (source === "edit" && (prev.watchlist !== next.watchlist ||
        prev.preferences.watchlistIntervalMinutes !== next.preferences.watchlistIntervalMinutes)) {
      next.watchRevision = nextRevision();
      next.watchSyncPending = next.preferences.backgroundRefreshEnabled || undefined;
    }
    saveUserData(next);
    setUserState(next);
  }, []);
  const [theme, setThemeState] = useState<ThemeChoice>("system");
  const [index, setIndex] = useState<CatalogIndex | null>(null);
  const [catalogStatus, setCatalogStatus] = useState<AppContextValue["catalogStatus"]>("loading");
  const [catalogDetail, setCatalogDetail] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [terms, setTerms] = useState<TermOption[]>(bundledTermOptions());

  const termCode = initialTermCode(user.preferences.selectedTermCode);

  useEffect(() => {
    const stored = loadUserData();
    if (!stored.preferences.selectedTermCode) stored.preferences.selectedTermCode = newestBundledTermCode();
    setUserState(stored);
    setRetryRemoval(!!pendingRemoval());
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY || event.key === null) setUserState(loadUserData());
      if (event.key === removalKey || event.key === null) setRetryRemoval(!!pendingRemoval());
    };
    window.addEventListener("storage", onStorage);
    const savedTheme = (localStorage.getItem(THEME_KEY) as ThemeChoice | null) ?? "system";
    setThemeState(savedTheme);
    applyTheme(savedTheme);
    setReady(true);
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    }
    return () => window.removeEventListener("storage", onStorage);
  }, []);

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

  const userRef = useRef(user);
  userRef.current = user;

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

  const removing = useRef<Promise<RemovalStatus> | null>(null);
  const removeClosedAlerts = useCallback(() => {
    if (removing.current) return removing.current;
    removing.current = disableClosedAlerts().then<RemovalStatus>(({ browserRemoved, serverRemoved, replaced, absent }) => {
      const pending = !!pendingRemoval();
      setRetryRemoval(pending);
      if (pending) return "pending";
      if (replaced) return "replaced";
      if (!absent && (!browserRemoved || !serverRemoved)) return "unavailable";
      setUser(prev => ({ ...prev, watchSyncPending: undefined, preferences: { ...prev.preferences, backgroundRefreshEnabled: false } }));
      return absent ? "absent" : "removed";
    }).finally(() => { removing.current = null; });
    return removing.current;
  }, [setUser]);

  useEffect(() => {
    if (!retryRemoval) return;
    return retryUntilConfirmed(async () => {
      if (!pendingRemoval()) return true;
      return (await removeClosedAlerts()) !== "pending";
    }, false);
  }, [retryRemoval, removeClosedAlerts]);

  const [watchCheckStatus, setWatchCheckStatus] = useState("");
  const [checkingWatches, setCheckingWatches] = useState(false);
  const [retryCheck, setRetryCheck] = useState<"server" | "delivery" | null>(null);
  const pendingCheck = useRef<Promise<boolean> | null>(null);
  const refreshWatchlist = useCallback(() => {
    if (pendingCheck.current) return pendingCheck.current;
    const { watchlist: start, preferences } = loadUserData();
    const check = async () => {
      const defer = () => {
        setWatchCheckStatus("Could not confirm seat checks with the server. This tab will retry automatically.");
        setRetryCheck("server");
        return false;
      };
      const push = start.length && (preferences.backgroundRefreshEnabled || pendingRemoval()) ? await readPushState() : null;
      if (push?.status === "unavailable") return defer();
      const snapshot = push?.status === "shared" ? push.snapshot : null;
      const { live, failedTerms } = await fetchWatchlist(start, async (term, courses) => {
        const res = await fetch("/api/banner/watch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ term, courses }),
        });
        const body = (await res.json()) as { sections?: CourseSection[] };
        if (!res.ok || !Array.isArray(body.sections)) throw new Error("Seat check failed.");
        return body.sections;
      });
      const outcome = compareCurrentWatches(start, loadUserData().watchlist, live, snapshot?.watchlist);
      const submitted = snapshot?.watchlist.flatMap(item => {
        const change = outcome.changes.get(watchId(item));
        return change?.addedAt === item.addedAt ? [change] : [];
      }) ?? [];
      const commit = submitted.length ? await readPushState(submitted) : null;
      if (commit && commit.status !== "shared") return defer();
      const saved = commit?.status === "shared" ? commit.snapshot : null;
      const shared = new Set(submitted.map(watchId));
      const initial = new Map(start.map(item => [watchId(item), item]));
      const confirmed = new Map(saved?.watchlist.map(item => [watchId(item), item]));
      const local = new Set<string>();
      if (outcome.changes.size) {
        setUser(prev => {
          const items = prev.watchlist.map(item => {
            const id = watchId(item);
            const change = outcome.changes.get(id);
            if (!change || !sameWatchBaseline(initial.get(id), item)) return item;
            if (shared.has(id)) {
              const server = confirmed.get(id);
              return server?.addedAt === item.addedAt ? withWatchCheck(item, server) : item;
            }
            local.add(id);
            return change;
          });
          return { ...prev, watchlist: items };
        }, "check");
      }

      // Another tab can save our accepted snapshot before our response arrives.
      // Ownership follows the token and confirmed creation, independently of who wrote storage.
      const current = new Map(loadUserData().watchlist.map(item => [watchId(item), item]));
      // Another tab may own the claim, or our winning response may have been lost.
      const awaitingDelivery = submitted.some(item => {
        const id = watchId(item);
        const check = confirmed.get(id);
        return check?.pendingDelivery && !check.missing && !saved?.tokens?.[id] && sameWatchBaseline(current.get(id), check);
      });
      const openings: ForegroundAlert[] = [];
      for (const alert of outcome.alerts) {
        const id = watchId(alert);
        const token = saved?.tokens?.[id];
        const check = local.has(id) ? outcome.changes.get(id) : confirmed.get(id);
        if (!check || check.pendingDelivery !== alert.kind || !sameWatchBaseline(current.get(id), check)) continue;
        if (!local.has(id) && !(token && saved?.accepted.includes(id))) continue;
        openings.push({ alert, check, token });
      }
      const announce = (count: number) => {
        const messages = [];
        if (count) messages.push(`${count} seat alert${count === 1 ? "" : "s"}.`);
        if (awaitingDelivery) messages.push("Seat alert delivery is pending. This tab will check again automatically.");
        if (failedTerms.length) messages.push(`Could not check ${failedTerms.join(", ")}. Try again later.`);
        const message = messages.join(" ") || "Checked. No new openings.";
        if (!count || document.hidden || !document.querySelector("[data-watch-status]")) {
          setWatchCheckStatus(message);
          return false;
        }
        flushSync(() => setWatchCheckStatus(message));
        const status = document.querySelector("[data-watch-status]");
        const rect = status?.getBoundingClientRect();
        return status?.textContent === message && !!rect && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
      };
      if (openings.length) {
        const applyDelivery = await deliverOpenings(openings, announce);
        setUser(prev => ({ ...prev, watchlist: applyDelivery(prev.watchlist) }), "check");
      } else {
        announce(0);
      }
      setRetryCheck(awaitingDelivery ? "delivery" : null);
      return true;
    };
    setCheckingWatches(true);
    pendingCheck.current = check().finally(() => {
      pendingCheck.current = null;
      setCheckingWatches(false);
    });
    return pendingCheck.current;
  }, [setUser]);

  useEffect(() => {
    if (retryCheck === "server" && user.watchlist.length) return retryUntilConfirmed(refreshWatchlist, false);
  }, [retryCheck, user.watchlist.length, refreshWatchlist]);

  useEffect(() => {
    if (retryCheck !== "delivery" || checkingWatches || !user.watchlist.length) return;
    const id = window.setTimeout(() => void refreshWatchlist(), foregroundClaimMs);
    return () => window.clearTimeout(id);
  }, [retryCheck, checkingWatches, user.watchlist.length, refreshWatchlist]);

  useEffect(() => {
    if (!ready || !user.preferences.autoRefreshSeats || !user.watchlist.length) return;
    const minutes = Math.max(1, user.preferences.watchlistIntervalMinutes || 15);
    const id = window.setInterval(() => {
      void refreshWatchlist();
    }, minutes * 60_000);
    return () => window.clearInterval(id);
  }, [ready, user.preferences.autoRefreshSeats, user.preferences.watchlistIntervalMinutes, user.watchlist.length, refreshWatchlist]);

  useEffect(() => {
    const revision = user.watchRevision;
    if (!ready || !user.preferences.backgroundRefreshEnabled || !revision) return;
    return retryUntilConfirmed(async () => {
      const current = loadUserData();
      if (current.watchRevision !== revision || !current.preferences.backgroundRefreshEnabled) return true;
      const saved = await syncClosedAlerts(revision);
      if (saved === null) return false;
      const before = new Map(current.watchlist.map(item => [watchId(item), item]));
      const baseline = new Map((saved === "inactive" ? [] : saved).map(item => [watchId(item), item]));
      setUser(prev => {
        if (prev.watchRevision !== revision || !prev.preferences.backgroundRefreshEnabled) return prev;
        const watchlist = prev.watchlist.map(item => {
          const id = watchId(item);
          const check = baseline.get(id);
          return check?.addedAt === item.addedAt && sameWatchBaseline(before.get(id), item)
            ? withWatchCheck(item, check) : item;
        });
        return { ...prev, watchSyncPending: undefined, watchlist };
      }, "check");
      return true;
    });
  }, [ready, user.preferences.backgroundRefreshEnabled, user.watchRevision]);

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
    refreshWatchlist,
    watchCheckStatus,
    checkingWatches,
    retryRemoval,
    removeClosedAlerts,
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
