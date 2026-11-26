import { mkdir, writeFile, readFile, readdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const JOBS_DIR = path.join(process.cwd(), 'output', 'jobs');

// Every job is persisted to disk regardless (see persistJob), so this only
// bounds RAM. Without a cap, a long-running server accumulates every job's
// full products[]/failures[] arrays (potentially thousands of complete
// product objects each) forever — this was a real unbounded-memory-growth
// bug that could starve the process over a long session.
const MAX_FINISHED_JOBS_IN_MEMORY = 40;
const FINISHED_STATUSES = new Set(['done', 'error', 'cancelled', 'interrupted']);
const IN_PROGRESS_STATUSES = new Set(['queued', 'discovering', 'scraping']);

export const MAX_WORKERS = 40;
const DEFAULT_WORKERS = Number.parseInt(process.env.SCRAPE_WORKERS, 10) || 20;
export const clampWorkers = (value) => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_WORKERS) : DEFAULT_WORKERS;
};

/** In-memory job registry. Completed jobs are also written to output/jobs/<id>.json. */
const jobs = new Map();

/**
 * Drops the oldest finished (done/error) jobs from memory once the count
 * exceeds the cap. Never touches queued/discovering/scraping jobs — only a
 * job that's already fully persisted and no longer running is eligible.
 * The dropped job's data isn't lost: it's already on disk via persistJob,
 * just no longer held in RAM.
 */
function pruneFinishedJobs() {
  const finished = [...jobs.values()]
    .filter((job) => FINISHED_STATUSES.has(job.status))
    .sort((a, b) => (a.finishedAt ?? '').localeCompare(b.finishedAt ?? ''));

  const excess = finished.length - MAX_FINISHED_JOBS_IN_MEMORY;
  for (let i = 0; i < excess; i += 1) jobs.delete(finished[i].id);
}

/** Loads previously persisted jobs back into memory so cached results (and history) survive a server restart. */
export async function loadPersistedJobs() {
  let files;
  try {
    files = await readdir(JOBS_DIR);
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }

  let loaded = 0;
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      const raw = await readFile(path.join(JOBS_DIR, file), 'utf8');
      const job = JSON.parse(raw);
      if (job?.id) {
        // A job still marked in-progress on disk means the server stopped
        // mid-run. Its products are in the per-product cache, so resuming is
        // a cheap re-run — surface it as resumable rather than leaving it
        // forever "scraping".
        if (IN_PROGRESS_STATUSES.has(job.status)) {
          job.status = 'interrupted';
          job.statusMessage = 'Interrupted — the server stopped while this was running. Click Resume to continue.';
          job.finishedAt = job.finishedAt ?? new Date().toISOString();
        }
        jobs.set(job.id, job);
        loaded += 1;
      }
    } catch (error) {
      console.error(`Skipping unreadable job file ${file}:`, error.message);
    }
  }
  pruneFinishedJobs();
  return loaded;
}

export function createJob({ platform, mode, inputUrl, requestedFields, containerClasses, allowInsecureTls, workers, keywords, maxPages, fetchDetails, freshSince, quick, skus, urls }) {
  const job = {
    id: randomUUID(),
    platform, // 'shopify' | 'wordpress' | 'magento'
    mode, // 'store' | 'url'
    inputUrl,
    requestedFields: requestedFields ?? [],
    // Explicit class names (e.g. "internal-features-list") whose <li> items
    // should always be read in full — see server/engines/customFields.js.
    containerClasses: containerClasses ?? [],
    // Opt-in, per-job only — set when the user explicitly confirms they
    // want to scrape a site despite an invalid/mismatched SSL certificate
    // (WordPress only currently; see server/lib/http.js for why this is
    // never a default). Never inferred automatically.
    allowInsecureTls: Boolean(allowInsecureTls),
    cancelRequested: false,
    workers: clampWorkers(workers),
    // Amazon only: what to search, how many result pages per keyword, and whether to open each product page.
    keywords: keywords ?? [],
    maxPages: maxPages ?? 3,
    fetchDetails: Boolean(fetchDetails),
    // Quick media mode: only images, titles, prices and descriptions (no custom fields / videos / extra page fetches).
    quick: Boolean(quick),
    // When set, ONLY products with these SKUs are returned (searched across the whole store).
    skus: skus ?? [],
    // Exact product-page links to scrape (e.g. cards picked in the browser extension). Overrides everything else.
    urls: urls ?? [],
    // Amazon "fetch fresh data": cached pages saved before this moment are ignored. A resumed run keeps the
    // original moment, so pages this same run already fetched are still reused after a block.
    freshSince: freshSince ?? null,
    status: 'queued', // queued -> discovering -> scraping -> done | error | cancelled | interrupted
    statusMessage: 'Queued',
    totalDiscovered: 0,
    scrapedCount: 0,
    failedCount: 0,
    error: null,
    createdAt: new Date().toISOString(),
    finishedAt: null,
    products: [],
    failures: [],
  };
  jobs.set(job.id, job);
  return job;
}

export const getJob = (id) => jobs.get(id) ?? null;

/** "https://Bhunes.com/Collections/X/" -> "bhunes.com/collections/x" — so trivial URL variations still hit the same cache entry. */
const normalizeUrlForCache = (url) => {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return String(url).trim().toLowerCase();
  }
};

/**
 * Finds the most recent completed job for the same platform+mode+URL, so
 * the UI can offer "load cached results" instead of re-scraping a store
 * that was already pulled recently. Only ever offered, never automatic —
 * the caller decides whether to use it.
 */
export function findCachedJob({ platform, mode, inputUrl, quick = false }) {
  const normalized = normalizeUrlForCache(inputUrl);
  const matches = [...jobs.values()].filter(
    (job) => job.status === 'done'
      && job.platform === platform
      && job.mode === mode
      && Boolean(job.quick) === Boolean(quick)
      && !(job.skus?.length)
      && !(job.urls?.length)
      && normalizeUrlForCache(job.inputUrl) === normalized,
  );
  matches.sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''));
  return matches[0] ?? null;
}

export const listJobs = () =>
  [...jobs.values()]
    .map(({ products, failures, ...summary }) => summary)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

// Writes to the same job file are chained so a late checkpoint can never
// land on top of the final save, and go via tmp+rename so a crash mid-write
// can't leave a half-written (unparseable) job file behind.
const writeChains = new Map();

export function persistJob(job) {
  const previous = writeChains.get(job.id) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    await mkdir(JOBS_DIR, { recursive: true });
    const filePath = path.join(JOBS_DIR, `${job.id}.json`);
    const tmpPath = `${filePath}.tmp`;
    await writeFile(tmpPath, JSON.stringify(job, null, 2), 'utf8');
    await rename(tmpPath, filePath);
    if (FINISHED_STATUSES.has(job.status)) pruneFinishedJobs();
    return filePath;
  });
  writeChains.set(job.id, next);
  return next;
}

const removeFile = (filePath) => unlink(filePath).catch((error) => {
  if (error.code !== 'ENOENT') throw error;
});

/** Deletes one job from memory and disk. Running jobs are refused — cancel them first. */
export async function deleteJob(id) {
  const job = jobs.get(id);
  if (job && IN_PROGRESS_STATUSES.has(job.status)) return 'running';
  jobs.delete(id);
  await (writeChains.get(id) ?? Promise.resolve()).catch(() => {});
  writeChains.delete(id);
  const filePath = path.join(JOBS_DIR, `${id}.json`);
  await removeFile(filePath);
  await removeFile(`${filePath}.tmp`);
  return job ? 'deleted' : 'missing';
}

/** Deletes every job that isn't currently running, including ones only still on disk. */
export async function deleteAllJobs() {
  const runningIds = new Set([...jobs.values()].filter((j) => IN_PROGRESS_STATUSES.has(j.status)).map((j) => j.id));
  const ids = new Set([...jobs.keys()]);
  try {
    for (const file of await readdir(JOBS_DIR)) {
      if (file.endsWith('.json')) ids.add(file.slice(0, -'.json'.length));
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let deleted = 0;
  for (const id of ids) {
    if (runningIds.has(id)) continue;
    await deleteJob(id);
    deleted += 1;
  }
  return { deleted, skippedRunning: runningIds.size };
}

/** Slices a job's product list for the dashboard's paginated list view. */
export function paginateResults(job, { offset = 0, limit = 50 }) {
  const start = Math.max(0, offset);
  const end = start + Math.max(1, Math.min(limit, 200));
  return {
    total: job.products.length,
    offset: start,
    limit: end - start,
    items: job.products.slice(start, end),
  };
}

/** Keeps the job's counters in step with its product list after a product was removed or put back. */
const syncCounts = (job, change) => {
  job.scrapedCount = job.products.length;
  job.totalDiscovered = Math.max(job.scrapedCount, job.totalDiscovered + change);
};

/**
 * Removes one product (found by its page URL, or its id when there is no URL) from a job, for products
 * that were picked up by accident. Returns `{ index, product }` so the removal can be undone, or null when
 * the product is not in the job. The caller must not call this while the job is still running.
 */
export async function removeJobProduct(job, { url, productId, position }) {
  // The list position is checked against the URL first: products read by the extension can share one page URL.
  const hinted = Number.isInteger(position) && job.products[position] && (!url || job.products[position].url === url) ? position : -1;
  const index = hinted !== -1
    ? hinted
    : job.products.findIndex((p) => (url ? p.url === url : productId != null && String(p.productId) === String(productId)));
  if (index === -1) return null;
  const [product] = job.products.splice(index, 1);
  syncCounts(job, -1);
  await persistJob(job);
  return { index, product };
}

/** Puts a removed product back where it was (undo). The position is clamped to the list. */
export async function restoreJobProduct(job, product, index) {
  const position = Math.min(Math.max(0, Number.isInteger(index) ? index : job.products.length), job.products.length);
  job.products.splice(position, 0, product);
  syncCounts(job, 1);
  await persistJob(job);
  return position;
}

export const isJobRunning = (job) => IN_PROGRESS_STATUSES.has(job.status);
