"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { bundledTermCodes, bundledTermOptions, mergeTermOptions } from "./bundled-terms";
import { CatalogIndex } from "./catalog-index";
import { normalizeBundledCatalog } from "./catalog-normalize";
import { idbGetCatalog, idbSetCatalog } from "./idb";
import { catalogIsNewer, type TermCatalog } from "./models";

type CatalogStatus = "loading" | "building" | "details" | "ready" | "empty" | "error";

export function missingDetails(catalog: TermCatalog): boolean {
  return catalog.courses.some((course) => !course.detailsLoaded) || catalog.sections.some((section) => section.restrictions == null);
}

export async function fetchCatalog(term: string, signal?: AbortSignal): Promise<TermCatalog | null> {
  const res = await fetch(`/api/catalog/${term}`, { signal, cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("Catalog unavailable");
  return normalizeBundledCatalog(await res.json());
}

class EmptyCatalog extends Error {}

function checkCatalog(catalog: TermCatalog, term: string) {
  if (!Array.isArray(catalog.courses) || !Array.isArray(catalog.sections)) throw new Error("Incomplete catalog");
  if (!catalog.courses.length || !catalog.sections.length) throw new EmptyCatalog();
  if (catalog.term.code !== term) throw new Error("Unexpected term");
}

async function cachedIndex(term: string) {
  try {
    const saved = await idbGetCatalog(term);
    if (!saved) return null;
    checkCatalog(saved, term);
    return CatalogIndex.build(saved);
  } catch {
    // A damaged browser snapshot must not prevent a fresh download.
    return null;
  }
}

export function useCatalog(ready: boolean, termCode: string) {
  const [snapshot, setIndex] = useState<CatalogIndex | null>(null);
  const index = snapshot?.catalog.term.code === termCode ? snapshot : null;
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus>("loading");
  const [details, setDetails] = useState<{ retrying: boolean; remaining?: number } | null>(null);
  const [catalogError, setCatalogError] = useState("");
  const [terms, setTerms] = useState(bundledTermOptions);
  const [termsStatus, setTermsStatus] = useState<"loading" | "ready" | "error">("loading");
  const [offline, setOffline] = useState(false);
  const [termAttempt, setTermAttempt] = useState(0);
  const current = useRef<AbortController | null>(null);
  const rebuild = useRef(false);

  const retryTerms = useCallback(() => setTermAttempt((attempt) => attempt + 1), []);
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    setTermsStatus("loading");
    async function readTerms() {
      const res = await fetch("/api/banner/terms", { signal, cache: "no-store" });
      const body = await res.json() as { terms?: { code: string; name: string }[]; bundled?: string[]; error?: string };
      // The proxy returns bundled codes and HTTP 200 even when Banner failed.
      if (!res.ok || body.error || !body.terms?.length) throw new Error("Terms unavailable");
      if (signal.aborted) return;
      setTerms(mergeTermOptions(body.terms, body.bundled?.length ? body.bundled : bundledTermCodes()));
      setTermsStatus("ready");
    }
    void readTerms().catch(() => {
      if (!signal.aborted) setTermsStatus("error");
    });
    return () => controller.abort();
  }, [ready, termAttempt]);

  const load = useCallback(async (existing: CatalogIndex | null, forceBuild: boolean, retrying = false) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    rebuild.current = forceBuild;
    setDetails(null);
    setCatalogStatus(forceBuild ? "building" : "loading");
    let failure = "Could not load the course catalog. Check your connection and retry.";

    function install(catalog: TermCatalog) {
      checkCatalog(catalog, termCode);
      setIndex(CatalogIndex.build(catalog));
      void idbSetCatalog(termCode, catalog);
    }

    try {
      let shown = existing?.catalog;
      if (!existing) {
        const cached = await cachedIndex(termCode);
        if (signal.aborted) return;
        setIndex(cached);
        shown = cached?.catalog;
      }
      const remote = forceBuild ? null : await fetchCatalog(termCode, signal);
      if (signal.aborted) return;
      if (remote) checkCatalog(remote, termCode);
      // Details are built on the server snapshot. Keep a better local copy
      // until the server catches up or the user explicitly rebuilds the term.
      if (!forceBuild && shown && (!remote || catalogIsNewer(shown, remote))) {
        setCatalogStatus("ready");
        return;
      }
      if (remote) {
        if (!shown || catalogIsNewer(remote, shown)) {
          install(remote);
          shown = remote;
        }
      } else {
        setCatalogStatus("building");
        failure = "Banner couldn't download this term. Retry or choose another term.";
        const res = await fetch(`/api/catalog/${termCode}`, {
          method: "POST",
          signal,
          ...(forceBuild && {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ refreshDetails: true }),
          }),
        });
        if (!res.ok) throw new Error("Build failed");
        shown = normalizeBundledCatalog(await res.json());
        if (signal.aborted) return;
        install(shown);
      }
      rebuild.current = false;
      if (shown && missingDetails(shown)) {
        setDetails({ retrying });
        setCatalogStatus("details");
        failure = "Banner couldn't finish loading course descriptions and restrictions.";
        let previous = Infinity;
        for (let batch = 0; batch < 400; batch++) {
          const res = await fetch(`/api/catalog/${termCode}/details`, { method: "POST", signal });
          if (!res.ok) throw new Error("Details unavailable");
          const body = await res.json() as { catalog: TermCatalog; remaining: number };
          if (signal.aborted) return;
          const updated = normalizeBundledCatalog(body.catalog);
          checkCatalog(updated, termCode);
          if (catalogIsNewer(shown, updated)) break;
          shown = updated;
          install(updated);
          if (body.remaining === 0) break;
          if (!(body.remaining < previous) || batch === 399) throw new Error("Details stalled");
          previous = body.remaining;
          setDetails({ retrying, remaining: body.remaining });
        }
      }
      setDetails(null);
      setCatalogStatus("ready");
    } catch (error) {
      if (signal.aborted) return;
      setDetails(null);
      setCatalogStatus(error instanceof EmptyCatalog ? "empty" : "error");
      setCatalogError(failure);
    }
  }, [termCode]);

  useEffect(() => {
    if (!ready) return;
    void load(null, false);
    return () => current.current?.abort();
  }, [ready, load]);

  useEffect(() => {
    function updateConnection() {
      setOffline(!navigator.onLine);
    }
    updateConnection();
    window.addEventListener("offline", updateConnection);
    window.addEventListener("online", updateConnection);
    return () => {
      window.removeEventListener("offline", updateConnection);
      window.removeEventListener("online", updateConnection);
    };
  }, []);

  function retryCatalog() {
    void load(index, rebuild.current, true);
  }

  return {
    index, setIndex, catalogStatus, catalogError, details, retryCatalog,
    rebuildTerm: () => load(index, true),
    terms, termsStatus, retryTerms, offline,
  };
}
