/**
 * Request handlers for every /api endpoint, written against plain Web `Request` data so the Next.js route
 * files stay one-liners. Each handler receives `{ query, body, params, headers }` and returns a `Response`.
 *
 * All scraper state (jobs, caches, locks) lives in the modules this file imports. Next may bundle those
 * modules once per route, so `lib/runtime.ts` loads this file exactly once and every route shares that copy.
 */
import { PassThrough, Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import {
  persistJob, createJob, getJob, listJobs, paginateResults, findCachedJob, clampWorkers, deleteJob, deleteAllJobs, loadPersistedJobs,
  removeJobProduct, restoreJobProduct, isJobRunning,
} from './store.js';
import { startJob } from './jobRunner.js';
import { buildJobCsv } from './csvExport.js';
import { buildShopifyImportCsv } from './shopifyImportCsv.js';
import { streamMediaZip, isMediaExportInProgress, parsePositions, parseFolderMode, planMediaTasks, maxExportPositions, imagesForExport } from './mediaExport.js';
import { probeShopifyStore, resolveStoreOrigin } from './engines/shopify.js';
import { probeWooCommerceRestApi, resolveOrigin } from './engines/wordpress.js';
import { probeIsMagento, resolveOrigin as magentoResolveOrigin } from './engines/magento.js';
import { parseKeywordInput, MAX_SEARCH_PAGES } from './engines/amazon.js';
import { parseConversion } from './imageConvert.js';
import { productsFromCsv, siteOf } from './mediaCsv.js';
import {
  applyArrangement, arrangementRows, orderToUrls, readArrangement, writeArrangement, deleteArrangement, deleteAllArrangements,
} from './arrangement.js';
import { scanProducts, productsForScan, deleteSizeScan, deleteAllSizeScans } from './sizeScan.js';
import { saveUpload, readUpload, uploadType, deleteUploads, deleteAllUploads } from './uploads.js';
import { startMemoryWatch } from './memoryWatch.js';
import { createImportJob, MAX_IMPORTED_PRODUCTS } from './importJob.js';
import { createShopifyImportJob, MAX_STORE_PRODUCTS } from './shopifyImport.js';
import { streamExtensionZip, requestOrigin } from './extensionZip.js';
import {
  createInventoryJob, startInventoryJob, getInventoryJob, listInventoryJobs, paginateInventory, cancelInventoryJob,
  resumeInventoryJob, deleteInventoryJob, deleteAllInventoryJobs, loadPersistedInventoryJobs,
} from './inventoryJob.js';

const ALLOWED_PLATFORMS = new Set(['shopify', 'wordpress', 'magento', 'amazon']);
const ALLOWED_MODES = new Set(['store', 'url', 'keywords', 'selection']);
// Amazon blocks fast/parallel traffic, so it gets far fewer workers than a store API.
const AMAZON_DEFAULT_WORKERS = 2;
const AMAZON_MAX_WORKERS = 4;
const FINISHED_STATUSES = ['done', 'error', 'cancelled', 'interrupted'];

const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers });
const fail = (status, error) => json({ error }, status);

/** Loads saved jobs from disk and installs the process-level safety nets. Called once, by lib/runtime.ts. */
let memoryWatch = null;

/** Work that carries on after its request was answered. */
const backgroundWork = () => listJobs().flatMap((job) => [
  ...(isJobRunning(job) ? [`scrape ${job.status}: ${job.inputUrl} (${job.scrapedCount} products)`] : []),
  ...(isMediaExportInProgress(job.id) ? [`ZIP download for ${job.inputUrl}`] : []),
]);

/** Called for every API request, so a memory warning can say what was being asked. */
export const trackRequest = (label) => memoryWatch?.track(label) ?? (() => {});

export async function initialise() {
  memoryWatch ??= startMemoryWatch(backgroundWork);
  // A bug in one request (e.g. a stream error from an aborted download) must never take the whole
  // dashboard down for every other in-progress job.
  process.on('uncaughtException', (err) => console.error('Uncaught exception (server kept running):', err));
  process.on('unhandledRejection', (reason) => console.error('Unhandled promise rejection (server kept running):', reason));

  const loaded = await loadPersistedJobs();
  if (loaded > 0) console.log(`Loaded ${loaded} previous job(s) from output/jobs/ — their results are available as cache.`);
  const inventory = await loadPersistedInventoryJobs();
  if (inventory > 0) console.log(`Loaded ${inventory} saved inventory run(s) from output/inventory-jobs/.`);
}

// ---------- Input parsing ----------

// One SKU per line (commas/semicolons also work). Spaces inside a SKU are kept; matching is case-insensitive.
const parseSkuList = (text) => {
  const seen = new Set();
  const skus = [];
  for (const raw of String(text ?? '').split(/[\n\r,;]+/)) {
    const sku = raw.trim();
    const key = sku.toLowerCase();
    if (!sku || seen.has(key)) continue;
    seen.add(key);
    skus.push(sku);
  }
  return skus.slice(0, 500);
};

// Product-page links picked by the caller. Only http(s), de-duplicated (ignoring #fragments), capped.
const MAX_SELECTED_URLS = 500;
const parseUrlList = (value) => {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[\n\r]+/);
  const seen = new Set();
  const urls = [];
  for (const raw of list) {
    let url;
    try {
      url = new URL(String(raw).trim());
    } catch {
      continue;
    }
    if (!/^https?:$/.test(url.protocol)) continue;
    url.hash = '';
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    urls.push(url.href);
  }
  return urls.slice(0, MAX_SELECTED_URLS);
};

const parseFieldList = (text) => (text ?? '').split('\n').map((line) => line.trim()).filter(Boolean);

// Container-class box accepts one per line OR comma-separated ("class1, class2").
const parseClassList = (text) => (text ?? '').split(/[\n,]/).map((name) => name.trim()).filter(Boolean);

const toInt = (value, fallback) => Number.parseInt(value, 10) || fallback;

// ---------- Scrape jobs ----------

function startSelectionScrape({ platform, urls, customFields, containerClasses, allowInsecureTls, workers, quick }) {
  if (!ALLOWED_PLATFORMS.has(platform)) {
    return fail(400, 'platform must be "shopify", "wordpress", "magento" or "amazon".');
  }
  const job = createJob({
    platform,
    mode: 'selection',
    inputUrl: new URL(urls[0]).origin,
    urls,
    requestedFields: parseFieldList(customFields),
    containerClasses: parseClassList(containerClasses),
    allowInsecureTls: platform === 'wordpress' && allowInsecureTls === true,
    quick: quick === true && platform !== 'amazon',
    workers: platform === 'amazon' ? Math.min(clampWorkers(workers ?? AMAZON_DEFAULT_WORKERS), AMAZON_MAX_WORKERS) : workers,
  });
  startJob(job);
  return json({ jobId: job.id }, 202);
}

function startAmazonScrape({ url, keywords, maxPages, workers, fetchDetails, fresh }) {
  const parsed = parseKeywordInput(keywords, url);
  if (parsed.keywords.length === 0) {
    return fail(400, 'Enter at least one keyword (separate several with commas).');
  }
  const pages = Math.min(Math.max(Math.floor(Number(maxPages)) || 3, 1), MAX_SEARCH_PAGES);
  const job = createJob({
    platform: 'amazon',
    mode: 'keywords',
    inputUrl: parsed.origin,
    keywords: parsed.keywords,
    maxPages: pages,
    fetchDetails: fetchDetails === true,
    freshSince: fresh === true ? new Date().toISOString() : null,
    workers: Math.min(clampWorkers(workers ?? AMAZON_DEFAULT_WORKERS), AMAZON_MAX_WORKERS),
  });
  startJob(job);
  return json({ jobId: job.id }, 202);
}

export function scrape({ body }) {
  const { platform, mode, url, customFields, containerClasses, allowInsecureTls, workers, keywords, maxPages, fetchDetails, fresh, quick, skus, urls } = body ?? {};

  const selectedUrls = parseUrlList(urls);
  if (selectedUrls.length > 0) {
    return startSelectionScrape({ platform, urls: selectedUrls, customFields, containerClasses, allowInsecureTls, workers, quick });
  }
  if (platform === 'amazon') return startAmazonScrape({ url, keywords, maxPages, workers, fetchDetails, fresh });

  if (!ALLOWED_PLATFORMS.has(platform)) return fail(400, 'platform must be "shopify", "wordpress", or "magento".');
  if (!ALLOWED_MODES.has(mode)) return fail(400, 'mode must be "store" or "url".');
  if (!url || typeof url !== 'string') return fail(400, 'A store or page URL is required.');

  let job;
  try {
    job = createJob({
      platform,
      mode,
      inputUrl: url.trim(),
      requestedFields: parseFieldList(customFields),
      containerClasses: parseClassList(containerClasses),
      allowInsecureTls: platform === 'wordpress' && allowInsecureTls === true,
      workers,
      quick: quick === true,
      skus: parseSkuList(skus),
    });
  } catch (error) {
    return fail(400, error.message);
  }
  startJob(job);
  return json({ jobId: job.id }, 202);
}

/**
 * Re-runs the same platform+mode+URL as a brand new job. The per-product cache (productCache.js) only ever
 * stores successes, so everything that worked last time resolves instantly and only the previous failures
 * are genuinely fetched again. Retry and resume are therefore the same operation.
 */
const startRerun = (original) => {
  const job = createJob({
    platform: original.platform,
    mode: original.mode,
    inputUrl: original.inputUrl,
    requestedFields: original.requestedFields,
    containerClasses: original.containerClasses,
    allowInsecureTls: original.allowInsecureTls,
    workers: original.workers,
    keywords: original.keywords,
    maxPages: original.maxPages,
    fetchDetails: original.fetchDetails,
    freshSince: original.freshSince,
    quick: original.quick,
    skus: original.skus,
    urls: original.urls,
  });
  startJob(job);
  return job;
};

export function retryFailed({ params }) {
  const original = getJob(params.id);
  if (!original) return fail(404, 'Job not found.');
  if (original.mode === 'import') return fail(400, 'Products read by the extension cannot be retried from the dashboard. Run the extension on the page again.');
  if (original.failedCount === 0) return fail(400, 'This job has no failed products to retry.');
  return json({ jobId: startRerun(original).id }, 202);
}

/** Stops picking up new products; in-flight ones finish and everything scraped so far stays cached. */
export function cancelJob({ params }) {
  const job = getJob(params.id);
  if (!job) return fail(404, 'Job not found.');
  if (FINISHED_STATUSES.includes(job.status)) return fail(400, 'This job is not running.');
  job.cancelRequested = true;
  job.statusMessage = 'Cancelling — finishing in-flight products…';
  return json({ ok: true });
}

/** Continues a cancelled/interrupted/errored job — products already scraped come back instantly from the cache. */
export function resumeJob({ params }) {
  const original = getJob(params.id);
  if (!original) return fail(404, 'Job not found.');
  if (original.mode === 'import') return fail(400, 'Products read by the extension cannot be resumed here. Run the extension on the page again.');
  if (!['cancelled', 'interrupted', 'error'].includes(original.status)) {
    return fail(400, 'Only a cancelled, interrupted, or failed job can be resumed.');
  }
  return json({ jobId: startRerun(original).id }, 202);
}

export async function removeJob({ params }) {
  const result = await deleteJob(params.id);
  if (result === 'running') return fail(409, 'This job is still running. Cancel it first, then delete it.');
  if (result === 'missing') return fail(404, 'Job not found.');
  await deleteArrangement(params.id);
  await deleteSizeScan(params.id);
  await deleteUploads(params.id);
  return json({ ok: true });
}

export async function removeAllJobs() {
  const result = await deleteAllJobs();
  await deleteAllArrangements();
  await deleteAllSizeScans();
  await deleteAllUploads();
  return json(result);
}

/** Products the browser extension read straight from any website: stored as a finished job. */
export async function importProducts({ body }) {
  const { url, products, unreadable } = body ?? {};
  if (!Array.isArray(products) || products.length === 0) return fail(400, 'No products were sent.');
  if (products.length > MAX_IMPORTED_PRODUCTS) return fail(400, `Too many products in one go (limit ${MAX_IMPORTED_PRODUCTS}).`);

  let job;
  try {
    job = createImportJob({ pageUrl: url, products, unreadable });
  } catch {
    return fail(400, 'A valid page address (http or https) is required.');
  }
  if (job.products.length === 0) return fail(400, 'None of the products had a usable title.');
  await persistJob(job);
  return json({ jobId: job.id, count: job.products.length }, 201);
}

/** A whole Shopify store read by the extension. */
export async function importShopifyStore({ body }) {
  const { url, products } = body ?? {};
  if (!Array.isArray(products) || products.length === 0) return fail(400, 'No products were sent.');
  if (products.length > MAX_STORE_PRODUCTS) return fail(400, `Too many products in one go (limit ${MAX_STORE_PRODUCTS}).`);

  let job;
  try {
    job = createShopifyImportJob({ pageUrl: url, products });
  } catch {
    return fail(400, 'A valid store address (http or https) is required.');
  }
  if (job.products.length === 0) return fail(400, 'None of the entries were products.');
  await persistJob(job);
  return json({ jobId: job.id, count: job.products.length }, 201);
}

export function listAllJobs() {
  return json({ jobs: listJobs() });
}

/** Checks whether a completed job already covers this exact platform+mode+URL, offered as "load cached results". */
export function cacheCheck({ query }) {
  const { platform, mode, url } = query;
  if (!platform || !mode || !url) return fail(400, 'platform, mode, and url query params are required.');

  const cached = findCachedJob({ platform, mode, inputUrl: url, quick: query.quick === '1' });
  if (!cached) return json({ cached: null });
  return json({
    cached: {
      jobId: cached.id,
      scrapedCount: cached.scrapedCount,
      totalDiscovered: cached.totalDiscovered,
      failedCount: cached.failedCount,
      finishedAt: cached.finishedAt,
    },
  });
}

export function jobSummary({ params }) {
  const job = getJob(params.id);
  if (!job) return fail(404, 'Job not found.');
  const { products, failures, ...summary } = job;
  const totalImages = products.reduce((sum, p) => sum + (p.images?.length ?? 0), 0);
  return json({ ...summary, failureCount: failures.length, maxImages: maxExportPositions(job), totalImages });
}

export function jobResults({ params, query }) {
  const job = getJob(params.id);
  if (!job) return fail(404, 'Job not found.');
  return json(paginateResults(job, { offset: toInt(query.offset, 0), limit: toInt(query.limit, 50) }));
}

/** Removes one product (by its URL) from a finished job: for products that were scraped by accident. */
export async function removeProduct({ params, body }) {
  const job = getJob(params.id);
  if (!job) return fail(404, 'Job not found.');
  if (isJobRunning(job)) return fail(409, 'This job is still running. Wait for it to finish, or cancel it, then remove products.');
  const url = typeof body?.url === 'string' ? body.url : '';
  const productId = body?.productId ?? null;
  const position = Number.isInteger(body?.position) ? body.position : undefined;
  if (!url && productId === null && position === undefined) return fail(400, 'url is required.');
  const removed = await removeJobProduct(job, { url, productId, position });
  if (!removed) return fail(404, 'That product is not in this job any more.');
  return json({ ok: true, index: removed.index, scrapedCount: job.scrapedCount });
}

/** Undo for removeProduct: puts the product back at its old position. */
export async function restoreProduct({ params, body }) {
  const job = getJob(params.id);
  if (!job) return fail(404, 'Job not found.');
  if (isJobRunning(job)) return fail(409, 'This job is still running.');
  const product = body?.product;
  if (!product || typeof product !== 'object' || typeof product.url !== 'string' || typeof product.name !== 'string') {
    return fail(400, 'A product with a name and url is required.');
  }
  const index = await restoreJobProduct(job, product, Number(body.index));
  return json({ ok: true, index, scrapedCount: job.scrapedCount });
}

export function jobFailures({ params }) {
  const job = getJob(params.id);
  if (!job) return fail(404, 'Job not found.');
  return json({ failures: job.failures });
}

const csvResponse = (csv, filename, extra = {}) => new Response(csv, {
  headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"`, ...extra },
});

export function exportCsv({ params }) {
  const job = getJob(params.id);
  if (!job) return fail(404, 'Job not found.');
  return csvResponse(buildJobCsv(job), `scrape-${job.id}.csv`);
}

/** Same job's products, reshaped into a Shopify-importable products_export CSV. */
export function exportShopifyCsv({ params }) {
  const job = getJob(params.id);
  if (!job) return fail(404, 'Job not found.');
  const { csv, cappedProducts } = buildShopifyImportCsv(job);
  // Non-standard but harmless header the UI can read to warn about capped products.
  return csvResponse(csv, `shopify-import-${job.id}.csv`, { 'X-Capped-Products-Count': String(cappedProducts.length) });
}

/** Tells the UI which products (if any) will have images trimmed to 250 for the Shopify import file. */
export function cappedProducts({ params }) {
  const job = getJob(params.id);
  if (!job) return fail(404, 'Job not found.');
  return json({ cappedProducts: buildShopifyImportCsv(job).cappedProducts });
}

/** Turns a Node writable that something is still filling into a streamed download response. */
function streamResponse(out, headers, signal) {
  // A client that aborts the download destroys the stream, which stops the downloads still in flight.
  signal?.addEventListener('abort', () => out.destroy(), { once: true });
  return new Response(Readable.toWeb(out), { headers });
}

/**
 * Streams every scraped product's images as a ZIP, one folder per product: <site-domain>/<SKU-or-fallback>/<files>.
 * Can take a while for large stores (every image is downloaded server-side), so it is a streamed response, not a polled job.
 */
export function exportMedia({ params, query, signal }) {
  const job = getJob(params.id);
  if (!job) return fail(404, 'Job not found.');
  if (job.products.length === 0) return fail(400, 'This job has no scraped products yet.');
  if (isMediaExportInProgress(job.id)) {
    return fail(409, 'A media export for this job is already in progress. Wait for it to finish before starting another.');
  }

  const positions = parsePositions(query.positions);
  if (positions === 'invalid') return fail(400, 'positions must be "all" or a comma-separated list of image numbers, like 1,2,3.');
  const folderMode = parseFolderMode(query.folder);
  if (folderMode === 'invalid') return fail(400, 'folder must be "sku" or "title".');
  const conversion = parseConversion(query);
  if (conversion.error) return fail(400, conversion.error);
  if (planMediaTasks(job, positions, folderMode).length === 0) return fail(400, 'None of the products has an image at those numbers.');

  const out = new PassThrough();
  streamMediaZip(job, out, positions, folderMode, conversion);
  return streamResponse(out, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="media-${job.id}.zip"` }, signal);
}

/** One product reduced to what the media export needs; only http(s) image links survive. */
function toExportProduct(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const images = Array.isArray(raw.images) ? raw.images.filter((src) => typeof src === 'string' && /^https?:\/\//i.test(src)) : [];
  if (images.length === 0) return null;
  const text = (value) => (typeof value === 'string' ? value : '');
  return {
    name: text(raw.name),
    sku: text(raw.sku),
    productId: raw.productId == null ? '' : String(raw.productId),
    slug: text(raw.slug),
    images,
  };
}

/** Options the conversion parser reads: query-style strings, taken from the JSON or form body. */
const conversionOptionsOf = (body) => Object.fromEntries(
  Object.entries(body)
    .filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))
    .map(([key, value]) => [key, String(value)]),
);

/**
 * Validates a media-export request and works out what it would download. The products come from the request
 * itself (`products`, sent by the extension) or from a products CSV (`csv`, a file the user picked).
 * There is deliberately no cap on products or images: the ZIP is streamed, so size only costs time.
 */
function prepareMediaExport(body) {
  const { positions: positionText, folder } = body ?? {};
  let products = body?.products;
  let url = typeof body?.url === 'string' ? body.url : '';
  let csvInfo = null;

  if (typeof body?.csv === 'string' && body.csv.trim()) {
    const parsed = productsFromCsv(body.csv);
    if (parsed.error) return { error: parsed.error };
    products = parsed.products;
    url = parsed.url;
    csvInfo = { rows: parsed.rows, skipped: parsed.skipped };
  }
  if (!Array.isArray(products) || products.length === 0) return { error: 'No products were sent.' };

  const exportProducts = products.map(toExportProduct).filter(Boolean);
  if (exportProducts.length === 0) return { error: 'None of the products has an image link.' };

  const positions = parsePositions(positionText);
  if (positions === 'invalid') return { error: 'positions must be "all" or a comma-separated list of image numbers, like 1,2,3.' };
  const folderMode = parseFolderMode(folder);
  if (folderMode === 'invalid') return { error: 'folder must be "sku" or "title".' };
  const conversion = parseConversion(conversionOptionsOf(body));
  if (conversion.error) return { error: conversion.error };

  const job = { id: `export-${randomUUID()}`, inputUrl: url, products: exportProducts };
  const tasks = planMediaTasks(job, positions, folderMode);
  if (tasks.length === 0) return { error: 'None of the products has an image at those numbers.' };

  return {
    job, positions, folderMode, conversion,
    stats: {
      products: exportProducts.length,
      images: exportProducts.reduce((sum, p) => sum + p.images.length, 0),
      selected: tasks.length,
      maxImages: maxExportPositions(job),
      // positionCounts[k - 1] = how many products have an image number k
      positionCounts: Array.from({ length: maxExportPositions(job) }, (_, k) => exportProducts.filter((p) => imagesForExport(p).length > k).length),
      site: siteOf(url),
      ...csvInfo,
      sample: exportProducts.slice(0, 6).map((p) => ({ name: p.name || p.slug || p.sku, sku: p.sku, image: p.images[0], imageCount: p.images.length })),
    },
  };
}

/** Dry run of the media export: what a CSV (or the extension's products) contains and what would be downloaded. Nothing is fetched. */
export function mediaPreview({ body }) {
  const prepared = prepareMediaExport(body);
  if (prepared.error) return fail(400, prepared.error);
  return json(prepared.stats);
}

/**
 * Media export for products that are not stored on the dashboard: the extension's products, or any products CSV.
 * The app downloads, converts and zips the images and streams the ZIP back, with the same options as the dashboard's
 * own export (format, quality, size cap, resize, rename). Nothing is stored. The request may be JSON or a plain form
 * post, so a browser can save a very large ZIP straight to disk instead of holding it in memory.
 */
export function convertMedia({ body, signal }) {
  const prepared = prepareMediaExport(body);
  if (prepared.error) return fail(400, prepared.error);

  const out = new PassThrough();
  streamMediaZip(prepared.job, out, prepared.positions, prepared.folderMode, prepared.conversion);
  const filename = `${prepared.stats.site}-media.zip`;
  return streamResponse(out, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${filename}"` }, signal);
}

// ---------- Arrange photos ----------

/** The job, or the Response explaining why its photos cannot be arranged right now. */
function arrangeableJob(id) {
  const job = getJob(id);
  if (!job) return { response: fail(404, 'Job not found.') };
  if (isJobRunning(job)) return { response: fail(409, 'This job is still running. Open this page again when it has finished.') };
  return { job };
}

export async function getArrangement({ params }) {
  const { job, response } = arrangeableJob(params.id);
  if (response) return response;
  const saved = await readArrangement(job.id);
  return json({ jobId: job.id, site: siteOf(job.inputUrl), savedAt: saved.savedAt, products: arrangementRows(job.products, saved) });
}

const MAX_SCAN_PRODUCTS = 25;

/** Which of these products' photos have measurement lines. The page asks in small batches so it can show progress. */
export async function findSizePhotos({ params, body }) {
  const { job, response } = arrangeableJob(params.id);
  if (response) return response;
  const keys = body?.keys;
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_SCAN_PRODUCTS || !keys.every((key) => typeof key === 'string')) {
    return fail(400, `keys must list 1 to ${MAX_SCAN_PRODUCTS} products.`);
  }
  return json(await scanProducts(job.id, productsForScan(arrangementRows(job.products, {}), keys)));
}

/** Stores a photo the user picked; it joins a product's row when the page places it there. */
export async function addPhoto({ params, body }) {
  const { job, response } = arrangeableJob(params.id);
  if (response) return response;
  const { url, error } = await saveUpload(job.id, body?.bytes);
  return error ? fail(400, error) : json({ url });
}

export async function getPhoto({ params }) {
  const { job, response } = arrangeableJob(params.id);
  if (response) return response;
  const bytes = await readUpload(job.id, params.name);
  if (!bytes) return fail(404, 'Photo not found.');
  return new Response(bytes, {
    headers: { 'Content-Type': uploadType(params.name), 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=31536000, immutable' },
  });
}

/** Replaces the saved order. Only the rows that differ from the site are sent and stored. */
export async function saveArrangement({ params, body }) {
  const { job, response } = arrangeableJob(params.id);
  if (response) return response;
  const arrangement = orderToUrls(job.products, body?.order, job.id);
  if (arrangement.error) return fail(400, arrangement.error);
  return json({ ok: true, savedAt: await writeArrangement(job.id, arrangement) });
}

/**
 * ZIP of the photos in the order shown on screen: <site>.zip with one folder per product (SKU or title),
 * numbered 1.jpg, 2.jpg ... by position. The order comes with the request, so saving first is not required.
 */
export function downloadArrangement({ params, body, signal }) {
  const { job, response } = arrangeableJob(params.id);
  if (response) return response;
  const arrangement = orderToUrls(job.products, body?.order ?? {}, job.id);
  if (arrangement.error) return fail(400, arrangement.error);
  const folderMode = parseFolderMode(body?.folder);
  if (folderMode === 'invalid') return fail(400, 'folder must be "sku" or "title".');
  if (isMediaExportInProgress(job.id)) return fail(409, 'A download for this job is already running. Wait for it to finish.');

  const asJpg = body?.format !== 'original';
  const conversion = parseConversion(asJpg ? { format: 'jpg', quality: '92' } : {});
  const arranged = { id: job.id, inputUrl: job.inputUrl, products: applyArrangement(job.products, arrangement) };
  if (planMediaTasks(arranged, null, folderMode).length === 0) return fail(400, 'This job has no photos.');

  const out = new PassThrough();
  streamMediaZip(arranged, out, null, folderMode, asJpg ? { ...conversion, keepJpeg: true } : conversion, { flat: true });
  const filename = `${siteOf(job.inputUrl)}.zip`;
  return streamResponse(out, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${filename}"` }, signal);
}

/** The browser extension as a ZIP, pointed at whichever address the dashboard is being reached on. */
export function extensionZip({ headers, signal }) {
  const out = new PassThrough();
  streamExtensionZip(requestOrigin(headers), out).catch((error) => out.destroy(error));
  return streamResponse(out, {
    'Content-Type': 'application/zip',
    'Content-Disposition': 'attachment; filename="store-scraper-extension.zip"',
    // A CDN in front of the site would otherwise keep serving the previous version after a deploy.
    'Cache-Control': 'no-store',
  }, signal);
}

/** Lets the UI sanity-check a URL before committing to a full scrape run. */
export async function probe({ body }) {
  const { platform, url, allowInsecureTls } = body ?? {};
  if (!url) return fail(400, 'url is required.');

  try {
    if (platform === 'shopify') {
      const origin = resolveStoreOrigin(url);
      const ok = await probeShopifyStore(origin);
      return json({ ok, origin, detail: ok ? 'Shopify JSON API reachable.' : 'products.json did not respond as expected.' });
    }
    if (platform === 'magento') {
      const origin = magentoResolveOrigin(url);
      const ok = await probeIsMagento(origin);
      return json({ ok, origin, detail: ok ? 'Magento GraphQL API reachable.' : '/graphql did not respond as expected — this may not be a Magento store.' });
    }
    const origin = resolveOrigin(url);
    const ok = await probeWooCommerceRestApi(origin, { insecure: allowInsecureTls === true });
    return json({ ok, origin, detail: ok ? 'WooCommerce REST API reachable.' : 'REST API unavailable — will fall back to page crawling.' });
  } catch (error) {
    const isTlsError = /certificate|SSL|TLS|fetch failed/i.test(error.message);
    const hint = isTlsError && !allowInsecureTls
      ? ' This may be an SSL certificate problem on the site itself — try again with "Ignore invalid SSL certificate" checked if you\'re still sure this is the right site.'
      : '';
    return json({ ok: false, detail: `${error.message}${hint}` });
  }
}

// ---------- Exact-inventory extraction ----------

export function inventoryScrape({ body }) {
  const { url, workers, skus } = body ?? {};
  if (!url || typeof url !== 'string') return fail(400, 'A Shopify store URL is required.');

  let job;
  try {
    job = createInventoryJob(url.trim(), workers, parseSkuList(skus));
  } catch (error) {
    return fail(400, error.message);
  }
  startInventoryJob(job);
  return json({ jobId: job.id }, 202);
}

export async function inventoryRemove({ params }) {
  const result = await deleteInventoryJob(params.id);
  if (result === 'running') return fail(409, 'This run is still going. Cancel it first, then delete it.');
  if (result === 'missing') return fail(404, 'Run not found.');
  return json({ ok: true });
}

export async function inventoryRemoveAll() {
  return json(await deleteAllInventoryJobs());
}

export function inventoryList() {
  return json({ jobs: listInventoryJobs() });
}

export function inventorySummary({ params }) {
  const job = getInventoryJob(params.id);
  if (!job) return fail(404, 'Job not found.');
  const { products, ...summary } = job;
  return json(summary);
}

export function inventoryCancel({ params }) {
  const job = getInventoryJob(params.id);
  if (!job) return fail(404, 'Job not found.');
  if (!cancelInventoryJob(job)) return fail(400, 'This job is not running.');
  return json({ ok: true });
}

export function inventoryResume({ params }) {
  const job = getInventoryJob(params.id);
  if (!job) return fail(404, 'Job not found.');
  if (!resumeInventoryJob(job)) return fail(400, 'Only a cancelled, interrupted, or failed job can be resumed.');
  return json({ jobId: job.id }, 202);
}

export function inventoryResults({ params, query }) {
  const job = getInventoryJob(params.id);
  if (!job) return fail(404, 'Job not found.');
  return json(paginateInventory(job, { offset: toInt(query.offset, 0), limit: toInt(query.limit, 100), filter: query.filter }));
}

export function inventoryCsv({ params }) {
  const job = getInventoryJob(params.id);
  if (!job) return fail(404, 'Job not found.');

  const columns = ['handle', 'title', 'url', 'variantTitle', 'sku', 'price', 'compareAtPrice', 'available', 'quantity', 'quantitySource'];
  const escape = (v) => (v === null || v === undefined ? '' : `"${String(v).replace(/"/g, '""')}"`);
  const rows = job.products.flatMap((p) => p.variants.map((v) => [
    p.handle, p.title, p.url, v.title, v.sku, v.price, v.compareAtPrice, v.available, v.quantity, v.quantitySource,
  ].map(escape).join(',')));

  return csvResponse(`﻿${[columns.map(escape).join(','), ...rows].join('\r\n')}\r\n`, `inventory-${job.id}.csv`);
}
