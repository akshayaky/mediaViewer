import { LOGO_ENGINE_VERSION } from "@pfs/logo-engine";

export interface CompanionFontCacheEntry {
  key: string;
  eligible: boolean;
  ttfBytes: Uint8Array | null;
  unsupportedChars: string[];
  logoColor?: string;
  logoColors?: string[];
  logoColorMode?: "uniform" | "per-word" | "per-letter" | "gradient";
  logoGradient?: { direction: "horizontal" | "vertical"; stops: string[] };
  logoCaseStyle?: "uppercase" | "lowercase" | "mixed";
  reason: string;
  updatedAt: number;
}

const DB_NAME = "veyview_companion_fonts_v3";
const STORE_NAME = "fonts";
const MAX_CACHE_ENTRIES = 30;

const memoryFallback = new Map<string, CompanionFontCacheEntry>();

export function buildCompanionCacheKey(params: {
  artworkUrl: string;
  titleCandidates: string[];
  locale: string;
  requestedCharacters: string;
}): string {
  const normChars = Array.from(new Set(Array.from(params.requestedCharacters))).sort().join("");
  const normTitles = params.titleCandidates.map((t) => t.normalize("NFC").trim()).join("|");
  return `${LOGO_ENGINE_VERSION}::${params.artworkUrl}::${normTitles}::${params.locale}::${normChars}`;
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "key" });
          store.createIndex("updatedAt", "updatedAt", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function getCompanionFontCache(key: string): Promise<CompanionFontCacheEntry | null> {
  const db = await openDb();
  if (!db) {
    const hit = memoryFallback.get(key) ?? null;
    if (hit) hit.updatedAt = Date.now();
    return hit;
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const val = req.result as CompanionFontCacheEntry | undefined;
        if (!val) {
          resolve(null);
          return;
        }
        val.updatedAt = Date.now();
        store.put(val);
        resolve(val);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function putCompanionFontCache(entry: CompanionFontCacheEntry): Promise<void> {
  const db = await openDb();
  if (!db) {
    memoryFallback.set(entry.key, entry);
    if (memoryFallback.size > MAX_CACHE_ENTRIES) {
      let oldestKey: string | null = null;
      let oldestTime = Infinity;
      for (const [k, v] of memoryFallback.entries()) {
        if (v.updatedAt < oldestTime) {
          oldestTime = v.updatedAt;
          oldestKey = k;
        }
      }
      if (oldestKey) memoryFallback.delete(oldestKey);
    }
    return;
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      store.put(entry);

      const countReq = store.count();
      countReq.onsuccess = () => {
        const excess = countReq.result - MAX_CACHE_ENTRIES;
        if (excess > 0) {
          const idx = store.index("updatedAt");
          let deleted = 0;
          const cursorReq = idx.openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (cursor && deleted < excess) {
              cursor.delete();
              deleted++;
              cursor.continue();
            }
          };
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
