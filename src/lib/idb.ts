/**
 * IndexedDB cache for the term catalog JSON.
 *
 * Copyright (C) 2026 Term Organize contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { normalizeBundledCatalog } from "./catalog-normalize";
import type { TermCatalog } from "./models";

const DB_NAME = "term-organize";
const STORE = "catalogs";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function idbGetCatalog(term: string): Promise<TermCatalog | null> {
  if (typeof indexedDB === "undefined") return null;
  try {
    const db = await openDb();
    const cached = await new Promise<TermCatalog | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(term);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    // Normalize inside the try block so corrupt records count as cache misses.
    return cached ? normalizeBundledCatalog(cached, term) : null;
  } catch {
    return null;
  }
}

export async function idbSetCatalog(term: string, catalog: TermCatalog): Promise<void> {
  if (typeof indexedDB === "undefined" || catalog.term?.code !== term) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(normalizeBundledCatalog(catalog, term), term);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* a full cache is a convenience, not a requirement */
  }
}
