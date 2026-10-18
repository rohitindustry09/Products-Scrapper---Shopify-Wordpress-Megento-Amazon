import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Persistent, per-product disk cache — separate from the per-job cache in
 * store.js. That one skips re-running a whole finished job; this one skips
 * re-fetching individual products that were already successfully scraped,
 * even inside a job that's brand new, was only partially completed, or hit
 * a rate limit last time.
 *
 * This is exactly the "474/3280 scraped, hit a 429" scenario: those 474
 * products are written here as each one succeeds, not just at job end, so
 * re-running the same scrape (with the per-job cache off, or against a
 * store URL that's since gained more products) only needs to fetch the
 * remaining ~2806 — the 474 already-known ones resolve instantly with no
 * network request. A product that failed is never written here, so it's
 * always retried, never silently skipped as "no data".
 *
 * One JSON file per platform+site, written incrementally during a run
 * (not just at the end) and reloaded from disk on first access — nothing
 * here is ever cleared by a server restart.
 */

const CACHE_DIR = path.join(process.cwd(), 'output', 'product-cache');

/** In-memory: "platform__site" -> { data: Map(url -> product), dirty: boolean } */
const stores = new Map();

const storeKey = (platform, siteKey) => `${platform}__${siteKey}`.replace(/[^a-z0-9_.-]+/gi, '_');
const filePathFor = (platform, siteKey) => path.join(CACHE_DIR, `${storeKey(platform, siteKey)}.json`);

async function ensureLoaded(platform, siteKey) {
  const key = storeKey(platform, siteKey);
  const existing = stores.get(key);
  if (existing) return existing;

  const store = { data: new Map(), dirty: false };
  stores.set(key, store);

  try {
    const raw = await readFile(filePathFor(platform, siteKey), 'utf8');
    const obj = JSON.parse(raw);
    for (const [url, product] of Object.entries(obj)) store.data.set(url, product);
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(`Failed to load product cache for ${key}:`, error.message);
  }
  return store;
}

export async function getCachedProduct(platform, siteKey, url) {
  const store = await ensureLoaded(platform, siteKey);
  return store.data.get(url) ?? null;
}

export async function setCachedProduct(platform, siteKey, url, product) {
  const store = await ensureLoaded(platform, siteKey);
  store.data.set(url, product);
  store.dirty = true;
}

/** Writes the current in-memory cache to disk, only if anything changed since the last flush. */
export async function flushProductCache(platform, siteKey) {
  const key = storeKey(platform, siteKey);
  const store = stores.get(key);
  if (!store || !store.dirty) return;

  await mkdir(CACHE_DIR, { recursive: true });
  const obj = Object.fromEntries(store.data);
  await writeFile(filePathFor(platform, siteKey), JSON.stringify(obj), 'utf8');
  store.dirty = false;
}

export async function productCacheSize(platform, siteKey) {
  const store = await ensureLoaded(platform, siteKey);
  return store.data.size;
}
