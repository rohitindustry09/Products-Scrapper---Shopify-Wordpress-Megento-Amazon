/**
 * All knobs, overridable via environment variables (SHOPIFY_CRAWLER_*) or by
 * passing an `overrides` object into `createConfig` when embedding this in
 * another program.
 */

const num = (envValue, fallback) => {
  const parsed = Number(envValue);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const bool = (envValue, fallback) => {
  if (envValue === undefined) return fallback;
  return envValue === 'true' || envValue === '1';
};

const DEFAULTS = {
  concurrency: num(process.env.SHOPIFY_CRAWLER_CONCURRENCY, 2),
  requestsPerSecond: num(process.env.SHOPIFY_CRAWLER_RPS, 1),
  maxRetries: num(process.env.SHOPIFY_CRAWLER_MAX_RETRIES, 5),
  timeout: num(process.env.SHOPIFY_CRAWLER_TIMEOUT_MS, 15_000),
  cacheEnabled: bool(process.env.SHOPIFY_CRAWLER_CACHE_ENABLED, true),
  cacheTtlMs: num(process.env.SHOPIFY_CRAWLER_CACHE_TTL_MS, 15 * 60 * 1000),
  catalogPageSize: num(process.env.SHOPIFY_CRAWLER_PAGE_SIZE, 250),
  userAgent: process.env.SHOPIFY_CRAWLER_USER_AGENT
    || 'Mozilla/5.0 (compatible; InventoryCrawler/1.0; respects robots & rate limits)',
  // Off by default: launching a browser is expensive and, per the research
  // in inventory.js's docstring, has never been observed to reveal anything
  // static HTML/JSON parsing didn't already find. Opt in per-run if a
  // specific store is suspected to need JS rendering.
  browserFallbackEnabled: bool(process.env.SHOPIFY_CRAWLER_BROWSER_FALLBACK, false),
  // Incremental crawling: skip re-fetching a product's HTML page when its
  // catalog `updated_at` hasn't changed since the last run.
  incrementalEnabled: bool(process.env.SHOPIFY_CRAWLER_INCREMENTAL, true),
  cacheDir: process.env.SHOPIFY_CRAWLER_CACHE_DIR || null, // null = memory-only, no disk persistence
};

/** @param {Partial<typeof DEFAULTS>} [overrides] */
export function createConfig(overrides = {}) {
  return { ...DEFAULTS, ...overrides };
}

export const config = createConfig();
