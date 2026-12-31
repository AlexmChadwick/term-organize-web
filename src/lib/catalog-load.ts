import { CATALOG_BUILD_ERROR, CATALOG_DETAILS_ERROR, catalogErrorMessage } from "./catalog-errors";
import { normalizeBundledCatalog } from "./catalog-normalize";
import { idbGetCatalog, idbSetCatalog } from "./idb";
import { catalogIsNewer, needsCourseDetails, needsRestrictions, type TermCatalog } from "./models";

export function missingDetails(catalog: TermCatalog): boolean {
  return catalog.courses.some(needsCourseDetails) || catalog.sections.some((section) => needsRestrictions(section) || section.pendingDetails?.length);
}

export async function fetchCatalog(term: string, signal?: AbortSignal): Promise<TermCatalog | null> {
  const res = await fetch("/api/catalog/" + term, { signal });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("The catalog did not load. Refresh the page.");
  return normalizeBundledCatalog(await res.json(), term);
}

interface CatalogLoad {
  signal: AbortSignal;
  rebuild: boolean;
  onBuilding: () => void;
  onCatalog: (catalog: TermCatalog) => void;
  onDetail: (message: string | null) => void;
}

/** One lifetime for the cache read, optional rebuild and every background detail pass. */
export async function loadCatalogForTerm(term: string, { signal, rebuild, onBuilding, onCatalog, onDetail }: CatalogLoad) {
  const url = "/api/catalog/" + term;
  let shown: TermCatalog | null = null;
  if (!rebuild) {
    shown = await idbGetCatalog(term);
    if (signal.aborted) return;
    if (shown) {
      try {
        onCatalog(shown);
      } catch {
        // A malformed nested record can still fail index construction. Let
        // the GET replace the bad cache entry regardless of its timestamp.
        shown = null;
      }
    }
    // A cached GET can predate detail passes already saved in IndexedDB.
    // Resume from the best available snapshot even if the GET fails.
    let remote: TermCatalog | null = null;
    try {
      remote = await fetchCatalog(term, signal);
    } catch (error) {
      if (signal.aborted) return;
      if (!shown) throw error;
    }
    if (signal.aborted) return;
    if (remote && (!shown || catalogIsNewer(remote, shown))) {
      shown = remote;
      onCatalog(shown);
      await idbSetCatalog(term, shown);
    }
  }

  if (!shown) {
    onBuilding();
    const response = await fetch(url, {
      method: "POST", signal,
      ...(rebuild && { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refreshDetails: true }) }),
    });
    const body = await response.json().catch(() => ({}));
    if (signal.aborted) return;
    if (!response.ok) throw new Error(catalogErrorMessage(response.status, body?.error, CATALOG_BUILD_ERROR));
    shown = normalizeBundledCatalog(body, term);
    onCatalog(shown);
    await idbSetCatalog(term, shown);
  }
  if (!missingDetails(shown)) return;

  let previous = Number.POSITIVE_INFINITY;
  for (let pass = 0; pass < 400 && !signal.aborted; pass += 1) {
    try {
      const response = await fetch(url + "/details", { method: "POST", signal });
      const body = await response.json() as { error?: string; filled?: number; remaining?: number; catalog?: TermCatalog };
      if (signal.aborted) return;
      if (!response.ok || !body.catalog) {
        onDetail(catalogErrorMessage(response.status, body?.error, CATALOG_DETAILS_ERROR));
        return;
      }
      const catalog = normalizeBundledCatalog(body.catalog, term);
      if (catalogIsNewer(shown, catalog)) break;
      shown = catalog;
      onCatalog(catalog);
      await idbSetCatalog(term, catalog);
      if (signal.aborted) return;
      const remaining = body.remaining ?? 0;
      if (remaining <= 0) break;
      // One course can take several batches of 12 restriction reads. The
      // pending course count stays flat until its last section is complete.
      if (remaining >= previous && (body.filled ?? 0) <= 0) {
        onDetail("Some course descriptions could not be read from Banner.");
        return;
      }
      previous = remaining;
      onDetail("Loading this term's course descriptions from Banner… " + remaining + " left");
    } catch {
      if (!signal.aborted) onDetail("Could not load this term's course descriptions.");
      return;
    }
  }
  if (!signal.aborted) onDetail(null);
}
