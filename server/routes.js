import { Router } from 'express';
import { persistJob, createJob, getJob, listJobs, paginateResults, findCachedJob, clampWorkers, deleteJob, deleteAllJobs } from './store.js';
import { startJob } from './jobRunner.js';
import { buildJobCsv } from './csvExport.js';
import { buildShopifyImportCsv } from './shopifyImportCsv.js';
import { streamMediaZip, isMediaExportInProgress, parsePositions, parseFolderMode, planMediaTasks, maxExportPositions } from './mediaExport.js';
import { probeShopifyStore, resolveStoreOrigin } from './engines/shopify.js';
import { probeWooCommerceRestApi, resolveOrigin } from './engines/wordpress.js';
import { probeIsMagento, resolveOrigin as magentoResolveOrigin } from './engines/magento.js';
import { parseKeywordInput, MAX_SEARCH_PAGES } from './engines/amazon.js';
import { parseConversion } from './imageConvert.js';
import { createImportJob, MAX_IMPORTED_PRODUCTS } from './importJob.js';
import { PassThrough } from 'node:stream';
import { streamExtensionZip, requestOrigin } from './extensionZip.js';
import { createInventoryJob, startInventoryJob, getInventoryJob, listInventoryJobs, paginateInventory, cancelInventoryJob, resumeInventoryJob, deleteInventoryJob, deleteAllInventoryJobs } from './inventoryJob.js';

export const router = Router();

const ALLOWED_PLATFORMS = new Set(['shopify', 'wordpress', 'magento', 'amazon']);
const ALLOWED_MODES = new Set(['store', 'url', 'keywords', 'selection']);
// Amazon blocks fast/parallel traffic, so it gets far fewer workers than a store API.
const AMAZON_DEFAULT_WORKERS = 2;
const AMAZON_MAX_WORKERS = 4;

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
    const key = url.href;
    if (seen.has(key)) continue;
    seen.add(key);
    urls.push(key);
  }
  return urls.slice(0, MAX_SELECTED_URLS);
};

const parseFieldList = (text) =>
  (text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

// Container-class box accepts one per line OR comma-separated ("class1, class2").
const parseClassList = (text) =>
  (text ?? '')
    .split(/[\n,]/)
    .map((name) => name.trim())
    .filter(Boolean);

function startSelectionScrape(res, { platform, urls, customFields, containerClasses, allowInsecureTls, workers, quick }) {
  if (!ALLOWED_PLATFORMS.has(platform)) {
    return res.status(400).json({ error: 'platform must be "shopify", "wordpress", "magento" or "amazon".' });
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
  return res.status(202).json({ jobId: job.id });
}

function startAmazonScrape(_req, res, { url, keywords, maxPages, workers, fetchDetails, fresh }) {
  const parsed = parseKeywordInput(keywords, url);
  if (parsed.keywords.length === 0) {
    return res.status(400).json({ error: 'Enter at least one keyword (separate several with commas).' });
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
  return res.status(202).json({ jobId: job.id });
}

router.post('/scrape', (req, res) => {
  const { platform, mode, url, customFields, containerClasses, allowInsecureTls, workers, keywords, maxPages, fetchDetails, fresh, quick, skus, urls } = req.body ?? {};

  const selectedUrls = parseUrlList(urls);
  if (selectedUrls.length > 0) {
    return startSelectionScrape(res, { platform, urls: selectedUrls, customFields, containerClasses, allowInsecureTls, workers, quick });
  }

  if (platform === 'amazon') return startAmazonScrape(req, res, { url, keywords, maxPages, workers, fetchDetails, fresh });

  if (!ALLOWED_PLATFORMS.has(platform)) {
    return res.status(400).json({ error: 'platform must be "shopify", "wordpress", or "magento".' });
  }
  if (!ALLOWED_MODES.has(mode)) {
    return res.status(400).json({ error: 'mode must be "store" or "url".' });
  }
  if (!url || typeof url !== 'string') {
    return res.status(400).json({ error: 'A store or page URL is required.' });
  }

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
    return res.status(400).json({ error: error.message });
  }

  startJob(job);
  res.status(202).json({ jobId: job.id });
});

/**
 * Re-runs the same platform+mode+URL as a brand new job — but doesn't
 * actually redo the whole scrape. The per-product cache (see
 * productCache.js) already never stores a failed fetch, only successes, so
 * every product that succeeded last time resolves instantly with no
 * network request and only the ones that were in `failures` last time
 * genuinely get fetched again. This is what "retry failed products" means
 * here: no separate retry code path, just a fresh job that the cache makes
 * cheap everywhere except the products that actually still need it.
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

router.post('/jobs/:id/retry-failed', (req, res) => {
  const original = getJob(req.params.id);
  if (!original) return res.status(404).json({ error: 'Job not found.' });
  if (original.mode === 'import') return res.status(400).json({ error: 'Products read by the extension cannot be retried from the dashboard. Run the extension on the page again.' });
  if (original.failedCount === 0) return res.status(400).json({ error: 'This job has no failed products to retry.' });
  res.status(202).json({ jobId: startRerun(original).id });
});

/** Stops picking up new products; in-flight ones finish and everything scraped so far stays cached. */
router.post('/jobs/:id/cancel', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  if (['done', 'error', 'cancelled', 'interrupted'].includes(job.status)) {
    return res.status(400).json({ error: 'This job is not running.' });
  }
  job.cancelRequested = true;
  job.statusMessage = 'Cancelling — finishing in-flight products…';
  res.json({ ok: true });
});

/** Continues a cancelled/interrupted/errored job — products already scraped come back instantly from the cache. */
router.post('/jobs/:id/resume', (req, res) => {
  const original = getJob(req.params.id);
  if (!original) return res.status(404).json({ error: 'Job not found.' });
  if (original.mode === 'import') return res.status(400).json({ error: 'Products read by the extension cannot be resumed here. Run the extension on the page again.' });
  if (!['cancelled', 'interrupted', 'error'].includes(original.status)) {
    return res.status(400).json({ error: 'Only a cancelled, interrupted, or failed job can be resumed.' });
  }
  res.status(202).json({ jobId: startRerun(original).id });
});

router.delete('/jobs/:id', async (req, res, next) => {
  try {
    const result = await deleteJob(req.params.id);
    if (result === 'running') return res.status(409).json({ error: 'This job is still running. Cancel it first, then delete it.' });
    if (result === 'missing') return res.status(404).json({ error: 'Job not found.' });
    return res.json({ ok: true });
  } catch (error) {
    return next(error);
  }
});

router.delete('/jobs', async (_req, res, next) => {
  try {
    res.json(await deleteAllJobs());
  } catch (error) {
    next(error);
  }
});

/** Products the browser extension read straight from any website: stored as a finished job. */
router.post('/import', async (req, res, next) => {
  try {
    const { url, products, unreadable } = req.body ?? {};
    if (!Array.isArray(products) || products.length === 0) {
      return res.status(400).json({ error: 'No products were sent.' });
    }
    if (products.length > MAX_IMPORTED_PRODUCTS) {
      return res.status(400).json({ error: `Too many products in one go (limit ${MAX_IMPORTED_PRODUCTS}).` });
    }
    let job;
    try {
      job = createImportJob({ pageUrl: url, products, unreadable });
    } catch {
      return res.status(400).json({ error: 'A valid page address (http or https) is required.' });
    }
    if (job.products.length === 0) {
      return res.status(400).json({ error: 'None of the products had a usable title.' });
    }
    await persistJob(job);
    return res.status(201).json({ jobId: job.id, count: job.products.length });
  } catch (error) {
    return next(error);
  }
});

/** The browser extension as a ZIP, pointed at whichever address the dashboard is being reached on. */
router.get('/extension.zip', (req, res, next) => {
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="store-scraper-extension.zip"');
  const out = new PassThrough();
  out.on('error', next);
  out.pipe(res);
  const headers = new Headers({ host: req.get('host') ?? '', 'x-forwarded-proto': req.get('x-forwarded-proto') ?? req.protocol });
  streamExtensionZip(requestOrigin(headers), out).catch(next);
});

router.get('/jobs', (_req, res) => {
  res.json({ jobs: listJobs() });
});

/** Checks whether a completed job already covers this exact platform+mode+URL, offered as "load cached results". */
router.get('/jobs/cache-check', (req, res) => {
  const { platform, mode, url } = req.query;
  if (!platform || !mode || !url) {
    return res.status(400).json({ error: 'platform, mode, and url query params are required.' });
  }

  const cached = findCachedJob({ platform, mode, inputUrl: url, quick: req.query.quick === '1' });
  if (!cached) return res.json({ cached: null });

  res.json({
    cached: {
      jobId: cached.id,
      scrapedCount: cached.scrapedCount,
      totalDiscovered: cached.totalDiscovered,
      failedCount: cached.failedCount,
      finishedAt: cached.finishedAt,
    },
  });
});

router.get('/jobs/:id', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  const { products, failures, ...summary } = job;
  res.json({ ...summary, failureCount: failures.length, maxImages: maxExportPositions(job) });
});

router.get('/jobs/:id/results', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });

  const offset = Number.parseInt(req.query.offset, 10) || 0;
  const limit = Number.parseInt(req.query.limit, 10) || 50;
  res.json(paginateResults(job, { offset, limit }));
});

router.get('/jobs/:id/failures', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  res.json({ failures: job.failures });
});

router.get('/jobs/:id/export.csv', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });

  const csv = buildJobCsv(job);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="scrape-${job.id}.csv"`);
  res.send(csv);
});

/** Same job's products, reshaped into a Shopify-importable products_export CSV. */
router.get('/jobs/:id/export-shopify.csv', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });

  const { csv, cappedProducts } = buildShopifyImportCsv(job);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="shopify-import-${job.id}.csv"`);
  // Non-standard but harmless header the UI can read to warn about capped products.
  res.setHeader('X-Capped-Products-Count', String(cappedProducts.length));
  res.send(csv);
});

/**
 * Streams every scraped product's images as a ZIP, one folder per product:
 * <site-domain>/<SKU-or-fallback>/<image files>. Can take a while for
 * large stores (downloads every image server-side before/while zipping),
 * so this is a plain streamed response rather than a polled job.
 */
router.get('/jobs/:id/export-media.zip', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  if (job.products.length === 0) return res.status(400).json({ error: 'This job has no scraped products yet.' });
  if (isMediaExportInProgress(job.id)) {
    return res.status(409).json({ error: 'A media export for this job is already in progress. Wait for it to finish before starting another.' });
  }

  const positions = parsePositions(req.query.positions);
  if (positions === 'invalid') {
    return res.status(400).json({ error: 'positions must be "all" or a comma-separated list of image numbers, like 1,2,3.' });
  }
  const folderMode = parseFolderMode(req.query.folder);
  if (folderMode === 'invalid') {
    return res.status(400).json({ error: 'folder must be "sku" or "title".' });
  }
  const conversion = parseConversion(req.query);
  if (conversion.error) return res.status(400).json({ error: conversion.error });
  if (planMediaTasks(job, positions, folderMode).length === 0) {
    return res.status(400).json({ error: 'None of the products has an image at those numbers.' });
  }

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="media-${job.id}.zip"`);
  streamMediaZip(job, res, positions, folderMode, conversion);
});

/** Tells the UI which products (if any) will have images trimmed to 250 for the Shopify import file. */
router.get('/jobs/:id/export-shopify/capped-products', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });

  const { cappedProducts } = buildShopifyImportCsv(job);
  res.json({ cappedProducts });
});

/** Lets the UI sanity-check a URL before committing to a full scrape run. */
router.post('/probe', async (req, res) => {
  const { platform, url, allowInsecureTls } = req.body ?? {};
  if (!url) return res.status(400).json({ error: 'url is required.' });

  try {
    if (platform === 'shopify') {
      const origin = resolveStoreOrigin(url);
      const ok = await probeShopifyStore(origin);
      return res.json({ ok, origin, detail: ok ? 'Shopify JSON API reachable.' : 'products.json did not respond as expected.' });
    }
    if (platform === 'magento') {
      const origin = magentoResolveOrigin(url);
      const ok = await probeIsMagento(origin);
      return res.json({ ok, origin, detail: ok ? 'Magento GraphQL API reachable.' : '/graphql did not respond as expected — this may not be a Magento store.' });
    }
    const origin = resolveOrigin(url);
    const insecure = allowInsecureTls === true;
    const ok = await probeWooCommerceRestApi(origin, { insecure });
    return res.json({ ok, origin, detail: ok ? 'WooCommerce REST API reachable.' : 'REST API unavailable — will fall back to page crawling.' });
  } catch (error) {
    const isTlsError = /certificate|SSL|TLS|fetch failed/i.test(error.message);
    const hint = isTlsError && !allowInsecureTls
      ? ' This may be an SSL certificate problem on the site itself — try again with "Ignore invalid SSL certificate" checked if you\'re still sure this is the right site.'
      : '';
    res.status(200).json({ ok: false, detail: `${error.message}${hint}` });
  }
});

// ---------- Page 2: exact-inventory extraction ----------

router.post('/inventory/scrape', (req, res) => {
  const { url, workers, skus } = req.body ?? {};
  if (!url || typeof url !== 'string') {
    return res.status(400).json({ error: 'A Shopify store URL is required.' });
  }

  let job;
  try {
    job = createInventoryJob(url.trim(), workers, parseSkuList(skus));
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  startInventoryJob(job);
  res.status(202).json({ jobId: job.id });
});

router.delete('/inventory/jobs/:id', async (req, res, next) => {
  try {
    const result = await deleteInventoryJob(req.params.id);
    if (result === 'running') return res.status(409).json({ error: 'This run is still going. Cancel it first, then delete it.' });
    if (result === 'missing') return res.status(404).json({ error: 'Run not found.' });
    return res.json({ ok: true });
  } catch (error) {
    return next(error);
  }
});

router.delete('/inventory/jobs', async (_req, res, next) => {
  try {
    res.json(await deleteAllInventoryJobs());
  } catch (error) {
    next(error);
  }
});

router.get('/inventory/jobs', (_req, res) => {
  res.json({ jobs: listInventoryJobs() });
});

router.get('/inventory/jobs/:id', (req, res) => {
  const job = getInventoryJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  const { products, ...summary } = job;
  res.json(summary);
});

router.post('/inventory/jobs/:id/cancel', (req, res) => {
  const job = getInventoryJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  if (!cancelInventoryJob(job)) return res.status(400).json({ error: 'This job is not running.' });
  res.json({ ok: true });
});

router.post('/inventory/jobs/:id/resume', (req, res) => {
  const job = getInventoryJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  if (!resumeInventoryJob(job)) return res.status(400).json({ error: 'Only a cancelled, interrupted, or failed job can be resumed.' });
  res.status(202).json({ jobId: job.id });
});

router.get('/inventory/jobs/:id/results', (req, res) => {
  const job = getInventoryJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });

  const offset = Number.parseInt(req.query.offset, 10) || 0;
  const limit = Number.parseInt(req.query.limit, 10) || 100;
  res.json(paginateInventory(job, { offset, limit, filter: req.query.filter }));
});

router.get('/inventory/jobs/:id/export.csv', (req, res) => {
  const job = getInventoryJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });

  const columns = ['handle', 'title', 'url', 'variantTitle', 'sku', 'price', 'compareAtPrice', 'available', 'quantity', 'quantitySource'];
  const escape = (v) => (v === null || v === undefined ? '' : `"${String(v).replace(/"/g, '""')}"`);
  const rows = job.products.flatMap((p) => p.variants.map((v) => [
    p.handle, p.title, p.url, v.title, v.sku, v.price, v.compareAtPrice, v.available, v.quantity, v.quantitySource,
  ].map(escape).join(',')));

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="inventory-${job.id}.csv"`);
  res.send(`\uFEFF${[columns.map(escape).join(','), ...rows].join('\r\n')}\r\n`);
});
