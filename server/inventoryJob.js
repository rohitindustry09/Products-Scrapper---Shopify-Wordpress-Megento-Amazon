import * as cheerio from 'cheerio';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, readFile, readdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fetchHtml, sleep } from './lib/http.js';
import { clampWorkers } from './store.js';
import { extractStockQuantityHint, resolveStoreOrigin } from './engines/shopify.js';
import {
  discoverStorefrontToken,
  probeInventoryScope,
  fetchAllProductsWithQuantity,
} from './engines/storefrontApi.js';

const CHECKPOINT_EVERY = 100; // products resolved between disk checkpoints
const INVENTORY_DIR = path.join(process.cwd(), 'output', 'inventory-jobs');
const FINISHED = ['done', 'error', 'cancelled', 'interrupted'];
// Quantity sources meaning "this variant was fully looked at"; anything else
// (never resolved, or a failed lookup) is retried on resume.
const SETTLED_SOURCES = new Set(['storefront_api', 'confirmed_unavailable', 'store_low_stock_widget', 'not_published_by_store']);
const FALLBACK_GAP_MS = 250;

const jobs = new Map();

class CancelledError extends Error {}

// Disk checkpoints: one file per job, writes chained and tmp+rename so a
// crash mid-write can't leave an unparseable file.
const writeChains = new Map();
export function checkpointInventoryJob(job) {
  const previous = writeChains.get(job.id) ?? Promise.resolve();
  const next = previous.then(async () => {
    await mkdir(INVENTORY_DIR, { recursive: true });
    const filePath = path.join(INVENTORY_DIR, `${job.id}.json`);
    await writeFile(`${filePath}.tmp`, JSON.stringify(job), 'utf8');
    await rename(`${filePath}.tmp`, filePath);
  }).catch((err) => console.error(`Failed to checkpoint inventory job ${job.id}:`, err.message));
  writeChains.set(job.id, next);
  return next;
}

/** Reloads saved inventory jobs; any left mid-run by a server stop become resumable "interrupted" jobs. */
export async function loadPersistedInventoryJobs() {
  let files;
  try {
    files = await readdir(INVENTORY_DIR);
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
  let loaded = 0;
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      const job = JSON.parse(await readFile(path.join(INVENTORY_DIR, file), 'utf8'));
      if (!job?.id) continue;
      if (!FINISHED.includes(job.status)) {
        job.status = 'interrupted';
        job.statusMessage = 'Interrupted - the server stopped while this was running. Click Resume to continue.';
      }
      clearRateLimited(job);
      jobs.set(job.id, job);
      loaded += 1;
    } catch (error) {
      console.error(`Skipping unreadable inventory job file ${file}:`, error.message);
    }
  }
  return loaded;
}

export const getInventoryJob = (id) => jobs.get(id) ?? null;

export const listInventoryJobs = () =>
  [...jobs.values()]
    .map(({ products, ...summary }) => summary)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

export function createInventoryJob(storeUrl, workers, skus = []) {
  const job = {
    id: randomUUID(),
    storeUrl,
    origin: resolveStoreOrigin(storeUrl),
    status: 'queued', // queued | detecting | fetching | resolving | done | error
    statusMessage: 'Queued',
    tokenFound: false,
    scopeGranted: null, // null until probed
    scopeReason: null,
    totalProducts: 0,
    resolvedCount: 0,
    withExactQuantity: 0,
    withoutQuantity: 0,
    // Surfaced to the UI so it can show the rate-limit popup + countdown.
    rateLimited: false,
    rateLimitRetryAfterSeconds: null,
    rateLimitResumesAt: null,
    rateLimitHits: 0,
    error: null,
    cancelRequested: false,
    workers: clampWorkers(workers),
    // When set, only these SKUs are looked up (everything else in the store is dropped after the catalogue read).
    skus,
    missingSkus: [],
    catalogComplete: false, // true once the full product list is saved; resume then skips straight to quantity lookups
    createdAt: new Date().toISOString(),
    finishedAt: null,
    products: [],
  };
  jobs.set(job.id, job);
  return job;
}

function markRateLimited(job, { retryAfterSeconds, resumesAt }) {
  job.rateLimited = true;
  job.rateLimitRetryAfterSeconds = retryAfterSeconds;
  job.rateLimitResumesAt = resumesAt;
  job.rateLimitHits += 1;
  job.statusMessage = `Rate limited by Shopify — waiting ${retryAfterSeconds}s before resuming…`;
}

function clearRateLimited(job) {
  job.rateLimited = false;
  job.rateLimitRetryAfterSeconds = null;
  job.rateLimitResumesAt = null;
}

/** Runs `worker` over `items` with bounded concurrency. */
async function runWithConcurrency(items, limit, worker, shouldStop) {
  let cursor = 0;
  const lane = async () => {
    while (cursor < items.length && !shouldStop()) {
      const index = cursor;
      cursor += 1;
      await worker(items[index]);
      await sleep(FALLBACK_GAP_MS);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}

/**
 * Per-product fallback for anything the Storefront API couldn't give a number
 * for — reads the store's own rendered low-stock widget ("Hurry, Only 1
 * Left!"). This only runs for products still missing a quantity, so a store
 * that grants the inventory scope never pays for these extra requests at all.
 */
async function resolveViaRenderedWidget(job, product) {
  try {
    const html = await fetchHtml(product.url);
    const $ = cheerio.load(html);
    const quantity = extractStockQuantityHint($);

    for (const variant of product.variants) {
      if (variant.quantity != null) continue;
      if (variant.available === false) {
        variant.quantity = 0;
        variant.quantitySource = 'confirmed_unavailable';
        // Keep the live counters in step so the UI updates during the run
        // rather than only at the end.
        job.withExactQuantity += 1;
        job.withoutQuantity -= 1;
      } else if (quantity != null) {
        variant.quantity = quantity;
        variant.quantitySource = 'store_low_stock_widget';
        job.withExactQuantity += 1;
        job.withoutQuantity -= 1;
      } else {
        variant.quantitySource = 'not_published_by_store';
      }
    }
  } catch (error) {
    for (const variant of product.variants) {
      if (variant.quantity == null) variant.quantitySource = 'lookup_failed';
    }
    product.error = error.message;
  } finally {
    job.resolvedCount += 1;
    if (!job.cancelRequested) job.statusMessage = `Resolving quantities — ${job.resolvedCount}/${job.totalProducts}`;
    if (job.resolvedCount % CHECKPOINT_EVERY === 0) checkpointInventoryJob(job);
  }
}

function recountCoverage(job) {
  let withExact = 0;
  let without = 0;
  for (const product of job.products) {
    for (const variant of product.variants) {
      if (variant.quantity != null) withExact += 1;
      else without += 1;
    }
  }
  job.withExactQuantity = withExact;
  job.withoutQuantity = without;
}

const normalizeSku = (sku) => String(sku ?? '').trim().toLowerCase();

/** Keeps only the requested SKUs' variants (and their products); remembers which SKUs the store doesn't have. */
function applySkuFilter(job) {
  const wanted = new Set(job.skus.map(normalizeSku));
  const found = new Set();

  job.products = job.products
    .map((product) => ({
      ...product,
      variants: product.variants.filter((variant) => {
        const sku = normalizeSku(variant.sku);
        if (!wanted.has(sku)) return false;
        found.add(sku);
        return true;
      }),
    }))
    .filter((product) => product.variants.length > 0);

  job.missingSkus = job.skus.filter((sku) => !found.has(normalizeSku(sku)));
  if (job.products.length === 0) throw new Error('None of those SKUs was found on that store.');
}

const needsLookup = (variant) => variant.quantity == null && !SETTLED_SOURCES.has(variant.quantitySource);

async function run(job) {
  const checkCancel = () => {
    if (job.cancelRequested) throw new CancelledError('Cancelled');
  };

  // Resuming after the catalog stage finished: the product list is already
  // saved, so skip token discovery + catalog and go straight to the lookups.
  if (!job.catalogComplete) {
    job.products = [];
    job.status = 'detecting';
    job.statusMessage = 'Looking for the store\u2019s public Storefront API token\u2026';
    const token = await discoverStorefrontToken(job.origin);
    job.tokenFound = Boolean(token);
    checkCancel();

    if (!token) {
      throw new Error('No public Storefront API token found on this store \u2014 cannot query inventory scope.');
    }

    job.statusMessage = 'Asking the store whether it permits reading inventory quantities\u2026';
    const scope = await probeInventoryScope(job.origin, token);
    job.scopeGranted = scope.granted;
    job.scopeReason = scope.reason;

    job.status = 'fetching';
    job.statusMessage = scope.granted
      ? 'Store permits inventory reads \u2014 pulling exact quantities in bulk\u2026'
      : 'Store does not permit inventory reads \u2014 pulling catalog, then checking each product\u2019s own stock display\u2026';

    job.products = await fetchAllProductsWithQuantity(job.origin, token, scope.granted, {
      onProgress: (n) => {
        job.totalProducts = n;
        job.statusMessage = `${scope.granted ? 'Pulled' : 'Listed'} ${n} products\u2026`;
      },
      onRateLimit: (info) => markRateLimited(job, info),
      onResume: () => clearRateLimited(job),
      checkCancel,
    });
    if (job.skus?.length) applySkuFilter(job);
    job.catalogComplete = true;
    await checkpointInventoryJob(job);
  }

  job.totalProducts = job.products.length;
  recountCoverage(job);

  // Only products still missing a settled quantity need the per-product page fetch.
  const needsFallback = job.products.filter((p) => p.variants.some(needsLookup));
  if (needsFallback.length > 0) {
    job.status = 'resolving';
    job.resolvedCount = 0;
    job.totalProducts = needsFallback.length;
    job.statusMessage = `Checking ${needsFallback.length} products\u2019 own stock displays\u2026`;
    await runWithConcurrency(needsFallback, clampWorkers(job.workers), (p) => resolveViaRenderedWidget(job, p), () => job.cancelRequested);
  }

  job.totalProducts = job.products.length;
  recountCoverage(job);
}

export function startInventoryJob(job) {
  job.cancelRequested = false;
  job.error = null;
  job.finishedAt = null;
  checkpointInventoryJob(job);

  run(job)
    .then(() => {
      if (job.cancelRequested) throw new CancelledError('Cancelled');
      job.status = 'done';
      job.statusMessage = job.scopeGranted
        ? `Done \u2014 exact quantity for all ${job.withExactQuantity} variants via the Storefront API.`
        : `Done \u2014 ${job.withExactQuantity} variants have an exact quantity, ${job.withoutQuantity} are in stock with no count published by the store.`;
    })
    .catch((error) => {
      if (error instanceof CancelledError) {
        job.status = 'cancelled';
        job.statusMessage = `Cancelled \u2014 ${job.withExactQuantity} exact quantities so far. Click Resume to continue.`;
        return;
      }
      job.status = 'error';
      job.error = error.message;
      job.statusMessage = `Failed: ${error.message}`;
    })
    .finally(async () => {
      job.finishedAt = new Date().toISOString();
      clearRateLimited(job);
      await checkpointInventoryJob(job);
    });
  return job;
}

export function cancelInventoryJob(job) {
  if (FINISHED.includes(job.status)) return false;
  job.cancelRequested = true;
  job.statusMessage = 'Cancelling \u2014 finishing in-flight lookups\u2026';
  return true;
}

/** Continues the SAME job from its last checkpoint (same id, same saved products). */
export function resumeInventoryJob(job) {
  if (!['cancelled', 'interrupted', 'error'].includes(job.status)) return false;
  job.status = 'queued';
  job.statusMessage = 'Resuming\u2026';
  startInventoryJob(job);
  return true;
}

const RUNNING = ['queued', 'detecting', 'fetching', 'resolving'];
const removeFile = (filePath) => unlink(filePath).catch((error) => {
  if (error.code !== 'ENOENT') throw error;
});

/** Deletes one inventory run from memory and disk. A running one is refused — cancel it first. */
export async function deleteInventoryJob(id) {
  const job = jobs.get(id);
  if (job && RUNNING.includes(job.status)) return 'running';
  jobs.delete(id);
  await (writeChains.get(id) ?? Promise.resolve()).catch(() => {});
  writeChains.delete(id);
  const filePath = path.join(INVENTORY_DIR, `${id}.json`);
  await removeFile(filePath);
  await removeFile(`${filePath}.tmp`);
  return job ? 'deleted' : 'missing';
}

export async function deleteAllInventoryJobs() {
  const runningIds = new Set([...jobs.values()].filter((j) => RUNNING.includes(j.status)).map((j) => j.id));
  const ids = new Set([...jobs.keys()]);
  try {
    for (const file of await readdir(INVENTORY_DIR)) {
      if (file.endsWith('.json')) ids.add(file.slice(0, -'.json'.length));
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let deleted = 0;
  for (const id of ids) {
    if (runningIds.has(id)) continue;
    await deleteInventoryJob(id);
    deleted += 1;
  }
  return { deleted, skippedRunning: runningIds.size };
}

const INVENTORY_FILTERS = {
  all: () => true,
  exact: (variant) => variant.quantity != null,
  none: (variant) => variant.quantity == null,
};

/** Pages over variant rows (not products), after applying the All / exact / none filter. */
export function paginateInventory(job, { offset = 0, limit = 100, filter = 'all' }) {
  const matches = INVENTORY_FILTERS[filter] ?? INVENTORY_FILTERS.all;
  const rows = [];
  for (const { variants, ...product } of job.products) {
    for (const variant of variants) {
      if (matches(variant)) rows.push({ product, variant });
    }
  }
  const start = Math.max(0, offset);
  const end = start + Math.max(1, Math.min(limit, 200));
  return { total: rows.length, offset: start, items: rows.slice(start, end) };
}
