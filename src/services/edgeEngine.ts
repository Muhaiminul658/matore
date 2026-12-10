import {
  collection,
  getDocs,
  limit,
  query,
  where,
  type Timestamp,
} from 'firebase/firestore';
import { db } from './firebase';
import { handleFirestoreError, OperationType } from './firestoreErrors';
import { STARTER_SITES, type IndexedSiteRecord } from '../data/starterSites';

const DB_NAME = 'matore_edge_db';
const DB_VERSION = 2;
const SITES_STORE = 'sites';
const QUERY_CACHE_STORE = 'queryCache';
const DEVICE_BUNDLES_STORE = 'deviceBundles';
const HISTORY_STORAGE_KEY = 'matore_search_history';
const LAST_SYNC_STORAGE_KEY = 'matore_last_sync_ts';
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

export type SearchFilterTab = 'all' | 'images' | 'web' | 'con';

export interface CachedSearchPayload<T> {
  cacheKey: string;
  timestamp: number;
  items: T[];
}

class LocalEdgeEngine {
  private memorySites: Map<string, IndexedSiteRecord> = new Map();
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private swRegistered = false;

  constructor() {
    for (const site of STARTER_SITES) {
      this.memorySites.set(site.normalizedDomain, site);
    }
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      this.registerServiceWorker();
      await this.hydrateFromIndexedDB();
      this.initialized = true;
    })();

    return this.initPromise;
  }

  private registerServiceWorker(): void {
    if (this.swRegistered || typeof window === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }
    this.swRegistered = true;
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Service worker registration is non-fatal in restricted environments
    });
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      return Promise.resolve(null);
    }

    return new Promise((resolve) => {
      try {
        const request = window.indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = () => {
          const idb = request.result;
          if (!idb.objectStoreNames.contains(SITES_STORE)) {
            idb.createObjectStore(SITES_STORE, { keyPath: 'normalizedDomain' });
          }
          if (!idb.objectStoreNames.contains(QUERY_CACHE_STORE)) {
            idb.createObjectStore(QUERY_CACHE_STORE, { keyPath: 'cacheKey' });
          }
          if (!idb.objectStoreNames.contains(DEVICE_BUNDLES_STORE)) {
            idb.createObjectStore(DEVICE_BUNDLES_STORE, { keyPath: 'domain' });
          }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  private async hydrateFromIndexedDB(): Promise<void> {
    const idb = await this.openDb();
    if (!idb) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = idb.transaction(SITES_STORE, 'readonly');
        const store = tx.objectStore(SITES_STORE);
        const req = store.getAll();

        req.onsuccess = () => {
          const rows = (req.result || []) as IndexedSiteRecord[];
          if (rows.length > 0) {
            for (const row of rows) {
              if (row && row.normalizedDomain) {
                this.memorySites.set(row.normalizedDomain, row);
              }
            }
          } else {
            // Seed IndexedDB with starter records locally (zero Firestore cost)
            void this.persistSitesToIndexedDB(Array.from(this.memorySites.values()));
          }
          resolve();
        };

        req.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  private async persistSitesToIndexedDB(sites: IndexedSiteRecord[]): Promise<void> {
    const idb = await this.openDb();
    if (!idb) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = idb.transaction(SITES_STORE, 'readwrite');
        const store = tx.objectStore(SITES_STORE);
        for (const site of sites) {
          store.put(site);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async syncFromFirestore(): Promise<number> {
    await this.init();
    const path = 'sites';

    try {
      const q = query(
        collection(db, path),
        where('visibility', '==', 'public'),
        limit(100)
      );
      const snapshot = await getDocs(q);

      const nextMap = new Map<string, IndexedSiteRecord>();
      for (const starter of STARTER_SITES) {
        nextMap.set(starter.normalizedDomain, starter);
      }

      const firestoreRecords: IndexedSiteRecord[] = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data();
        const updatedAt = data.updatedAt as Timestamp | undefined;
        const record: IndexedSiteRecord = {
          id: docSnap.id,
          ownerId: String(data.ownerId || ''),
          url: String(data.url || ''),
          normalizedDomain: String(data.normalizedDomain || '').toLowerCase(),
          isConDomain: Boolean(data.isConDomain),
          isSubdomain: Boolean(data.isSubdomain),
          displayName: String(data.displayName || ''),
          description: String(data.description || ''),
          keywords: Array.isArray(data.keywords)
            ? data.keywords.map((k) => String(k))
            : [],
          targetUrl: String(data.targetUrl || ''),
          visibility: data.visibility === 'private' ? 'private' : 'public',
          updatedAtMs: updatedAt?.toMillis ? updatedAt.toMillis() : Date.now(),
          isStarter: false,
        };
        if (record.normalizedDomain) {
          nextMap.set(record.normalizedDomain, record);
          firestoreRecords.push(record);
        }
      });

      try {
        const res = await fetch('/api/custom-sites');
        if (res.ok) {
          const data = (await res.json()) as { sites?: IndexedSiteRecord[] };
          for (const srvSite of data.sites || []) {
            if (srvSite && srvSite.normalizedDomain && srvSite.visibility === 'public') {
              nextMap.set(srvSite.normalizedDomain.toLowerCase(), {
                ...srvSite,
                normalizedDomain: srvSite.normalizedDomain.toLowerCase(),
                isStarter: false,
              });
            }
          }
        }
      } catch {
        // Ignore if local API unavailable
      }

      this.memorySites = nextMap;

      // Replace IndexedDB sites store with synced snapshot + starter sites
      const idb = await this.openDb();
      if (idb) {
        await new Promise<void>((resolve) => {
          try {
            const tx = idb.transaction(SITES_STORE, 'readwrite');
            const store = tx.objectStore(SITES_STORE);
            store.clear();
            for (const site of nextMap.values()) {
              store.put(site);
            }
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
          } catch {
            resolve();
          }
        });
      }

      try {
        localStorage.setItem(LAST_SYNC_STORAGE_KEY, String(Date.now()));
      } catch {
        // Ignore storage errors
      }

      return firestoreRecords.length;
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  }

  async upsertLocalSite(site: IndexedSiteRecord): Promise<void> {
    await this.init();
    if (site.visibility === 'public') {
      this.memorySites.set(site.normalizedDomain, site);
      await this.persistSitesToIndexedDB([site]);
    } else {
      await this.removeLocalSite(site.normalizedDomain);
    }
    await this.clearQueryCache();
  }

  async removeLocalSite(normalizedDomain: string): Promise<void> {
    await this.init();
    const normalized = normalizedDomain.toLowerCase();
    // Restore starter fallback if a starter domain was shadowed, otherwise delete
    const starterFallback = STARTER_SITES.find((s) => s.normalizedDomain === normalized);
    if (starterFallback) {
      this.memorySites.set(normalized, starterFallback);
    } else {
      this.memorySites.delete(normalized);
    }

    const idb = await this.openDb();
    if (idb) {
      await new Promise<void>((resolve) => {
        try {
          const tx = idb.transaction(SITES_STORE, 'readwrite');
          const store = tx.objectStore(SITES_STORE);
          if (starterFallback) {
            store.put(starterFallback);
          } else {
            store.delete(normalized);
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
    }
    await this.clearQueryCache();
  }

  getAllIndexedSites(): IndexedSiteRecord[] {
    return Array.from(this.memorySites.values()).sort((a, b) =>
      a.normalizedDomain.localeCompare(b.normalizedDomain)
    );
  }

  getSiteByDomain(rawDomain: string): IndexedSiteRecord | null {
    const clean = rawDomain.trim().toLowerCase();
    if (!clean) return null;
    const direct = this.memorySites.get(clean);
    if (direct && direct.visibility === 'public') return direct;
    const withoutWww = clean.replace(/^www\./, '');
    const alt = this.memorySites.get(withoutWww);
    return alt && alt.visibility === 'public' ? alt : null;
  }

  getLastSyncTimestamp(): number | null {
    try {
      const val = localStorage.getItem(LAST_SYNC_STORAGE_KEY);
      return val ? Number(val) : null;
    } catch {
      return null;
    }
  }

  /**
   * Instant, zero-latency client-side ranking against the local IndexedDB/memory index.
   */
  searchLocal(
    rawQuery: string,
    filter: SearchFilterTab = 'all'
  ): Array<{ site: IndexedSiteRecord; score: number }> {
    const cleaned = rawQuery.trim().toLowerCase();
    const cleanedHost = cleaned
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .split('/')[0];

    const tokens = cleaned
      .replace(/https?:\/\//g, ' ')
      .split(/[\s/+]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2);

    const results: Array<{ site: IndexedSiteRecord; score: number }> = [];

    for (const site of this.memorySites.values()) {
      if (site.visibility !== 'public') continue;
      if (filter === 'con' && !site.isConDomain) continue;
      if (filter === 'web' && site.isConDomain) continue;

      // When user clicks ".con Sites" tab with an empty query, show all .con domains cleanly
      if (!cleaned && filter === 'con') {
        results.push({ site, score: site.isStarter ? 50 : 100 });
        continue;
      }

      if (!cleaned) continue;

      let score = 0;
      const domain = site.normalizedDomain;
      const title = site.displayName.toLowerCase();
      const desc = site.description.toLowerCase();
      const keywords = site.keywords.map((k) => k.toLowerCase());

      // Exact domain match (e.g. "aurora.con" or "https://aurora.con" or "blog.aurora.con")
      if (domain === cleanedHost || domain === cleaned) {
        score += 1200;
      } else if (
        cleanedHost.length >= 3 &&
        (domain.startsWith(cleanedHost) || domain.includes(cleanedHost))
      ) {
        score += 650;
      } else if (
        cleaned.endsWith('.con') &&
        domain.includes(cleaned.replace(/\.con$/, ''))
      ) {
        score += 480;
      }

      // Display Name matching
      if (title === cleaned) {
        score += 500;
      } else if (title.includes(cleaned)) {
        score += 320;
      }

      // Keyword exact / partial matching
      for (const kw of keywords) {
        if (kw === cleaned) {
          score += 280;
        } else if (kw.includes(cleaned) || cleaned.includes(kw)) {
          score += 140;
        }
      }

      // Token-based scoring across domain, title, keywords, and snippet
      let matchedTokens = 0;
      for (const token of tokens) {
        let tokenHit = false;
        if (domain.includes(token)) {
          score += 140;
          tokenHit = true;
        }
        if (title.includes(token)) {
          score += 110;
          tokenHit = true;
        }
        if (keywords.some((kw) => kw.includes(token))) {
          score += 95;
          tokenHit = true;
        }
        if (desc.includes(token)) {
          score += 45;
          tokenHit = true;
        }
        if (tokenHit) matchedTokens += 1;
      }

      if (tokens.length > 1 && matchedTokens === tokens.length) {
        score += 160;
      }

      // Boost registered Firebase sites slightly over starter samples on tie
      if (score > 0 && !site.isStarter) {
        score += 25;
      }

      if (score > 0) {
        results.push({ site, score });
      }
    }

    return results.sort((a, b) => b.score - a.score);
  }

  /**
   * Instant autocomplete combining local search history + indexed .con/custom sites.
   */
  getAutocompleteSuggestions(rawInput: string): Array<{
    text: string;
    subtitle?: string;
    type: 'history' | 'site';
  }> {
    const q = rawInput.trim().toLowerCase();
    const suggestions: Array<{
      text: string;
      subtitle?: string;
      type: 'history' | 'site';
    }> = [];
    const seen = new Set<string>();

    // 1. Matching local indexed sites
    if (q.length > 0) {
      const matches = this.searchLocal(q, 'all').slice(0, 5);
      for (const { site } of matches) {
        const key = site.normalizedDomain;
        if (!seen.has(key)) {
          seen.add(key);
          suggestions.push({
            text: site.normalizedDomain,
            subtitle: site.displayName,
            type: 'site',
          });
        }
      }
    }

    // 2. Recent search history from LocalStorage
    const history = this.getSearchHistory();
    for (const item of history) {
      const normalized = item.toLowerCase();
      if (seen.has(normalized)) continue;
      if (!q || normalized.includes(q)) {
        seen.add(normalized);
        suggestions.push({
          text: item,
          type: 'history',
        });
      }
      if (suggestions.length >= 7) break;
    }

    return suggestions.slice(0, 7);
  }

  getSearchHistory(): string[] {
    try {
      const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map((x) => String(x)).slice(0, 15) : [];
    } catch {
      return [];
    }
  }

  recordSearchHistory(queryText: string): void {
    const trimmed = queryText.trim();
    if (!trimmed) return;
    try {
      const existing = this.getSearchHistory().filter(
        (item) => item.toLowerCase() !== trimmed.toLowerCase()
      );
      const next = [trimmed, ...existing].slice(0, 15);
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  }

  removeSearchHistoryItem(queryText: string): void {
    try {
      const next = this.getSearchHistory().filter(
        (item) => item.toLowerCase() !== queryText.toLowerCase()
      );
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  }

  async getCachedWebResults<T>(cacheKey: string): Promise<T[] | null> {
    const idb = await this.openDb();
    if (!idb) return null;

    return new Promise((resolve) => {
      try {
        const tx = idb.transaction(QUERY_CACHE_STORE, 'readonly');
        const store = tx.objectStore(QUERY_CACHE_STORE);
        const req = store.get(cacheKey);

        req.onsuccess = () => {
          const payload = req.result as CachedSearchPayload<T> | undefined;
          if (!payload) {
            resolve(null);
            return;
          }
          if (Date.now() - payload.timestamp > CACHE_TTL_MS) {
            resolve(null);
            return;
          }
          resolve(payload.items);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async setCachedWebResults<T>(cacheKey: string, items: T[]): Promise<void> {
    const idb = await this.openDb();
    if (!idb) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = idb.transaction(QUERY_CACHE_STORE, 'readwrite');
        const store = tx.objectStore(QUERY_CACHE_STORE);
        store.put({
          cacheKey,
          timestamp: Date.now(),
          items,
        } satisfies CachedSearchPayload<T>);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async clearQueryCache(): Promise<void> {
    const idb = await this.openDb();
    if (!idb) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = idb.transaction(QUERY_CACHE_STORE, 'readwrite');
        tx.objectStore(QUERY_CACHE_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async cacheHostedSiteBundle(
    domain: string,
    bundle: { entryHtml: string; updatedAtMs: number }
  ): Promise<void> {
    const idb = await this.openDb();
    if (!idb) return;
    const normalized = domain.toLowerCase();
    await new Promise<void>((resolve) => {
      try {
        const tx = idb.transaction(DEVICE_BUNDLES_STORE, 'readwrite');
        tx.objectStore(DEVICE_BUNDLES_STORE).put({
          domain: normalized,
          entryHtml: bundle.entryHtml,
          updatedAtMs: bundle.updatedAtMs,
          cachedAt: Date.now(),
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async getCachedHostedSiteBundle(
    domain: string
  ): Promise<{ entryHtml: string; updatedAtMs: number } | null> {
    const idb = await this.openDb();
    if (!idb) return null;
    const normalized = domain.toLowerCase();
    return new Promise((resolve) => {
      try {
        const tx = idb.transaction(DEVICE_BUNDLES_STORE, 'readonly');
        const req = tx.objectStore(DEVICE_BUNDLES_STORE).get(normalized);
        req.onsuccess = () => {
          const val = req.result as
            | { entryHtml?: string; updatedAtMs?: number }
            | undefined;
          if (val && typeof val.entryHtml === 'string') {
            resolve({
              entryHtml: val.entryHtml,
              updatedAtMs: val.updatedAtMs || Date.now(),
            });
          } else {
            resolve(null);
          }
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
}

export const edgeEngine = new LocalEdgeEngine();
