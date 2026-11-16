import * as shopify from './engines/shopify.js';
import * as wordpress from './engines/wordpress.js';
import * as magento from './engines/magento.js';
import * as amazon from './engines/amazon.js';
import { sleep } from './lib/http.js';

/**
 * "Selected products" jobs: the caller (e.g. the browser extension) hands over the exact product-page
 * URLs the user ticked, and only those are scraped. No discovery step, no whole-store crawl.
 */

const REQUEST_GAP_MS = 250;
const AMAZON_DETAIL_GAP_MS = 2500;

const addProduct = (job, product) => {
  job.products.push(product);
  job.scrapedCount += 1;
  job.statusMessage = `Scraped ${job.scrapedCount}/${job.totalDiscovered} selected products (${job.failedCount} failed)`;
};

const addFailure = (job, input, error) => {
  job.failures.push({ input, error });
  job.failedCount += 1;
  job.statusMessage = `Scraped ${job.scrapedCount}/${job.totalDiscovered} selected products (${job.failedCount} failed)`;
};

/** Runs `worker` over `items` with a fixed number of lanes; a thrown error becomes a visible failure. */
async function lanes(job, items, limit, gapMs, worker, shouldStop = () => false) {
  let cursor = 0;
  const lane = async () => {
    while (cursor < items.length && !job.cancelRequested && !shouldStop()) {
      const item = items[cursor];
      cursor += 1;
      try {
        await worker(item);
      } catch (error) {
        addFailure(job, item.url, error.message);
      }
      if (gapMs) await sleep(gapMs);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}

/** The same product linked two ways (different tracking query, collection prefix...) is scraped once. */
function uniqueBy(job, items, identity) {
  const seen = new Set();
  const unique = items.filter((item) => {
    const id = identity(item);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  job.totalDiscovered -= items.length - unique.length;
  return unique;
}

/** Items on another site than the job's are refused up front (one job = one site). */
function sameSiteItems(job, origin, items) {
  return items.filter((item) => {
    try {
      if (new URL(item.url).origin === origin) return true;
    } catch { /* fall through */ }
    addFailure(job, item.url, `Not on ${origin} — a selection can only come from one site.`);
    return false;
  });
}

const handleFromUrl = (url) => new URL(url).pathname.match(/\/products\/([^/?#]+)/)?.[1] ?? null;
const urlKeyFromUrl = (url) => {
  const last = new URL(url).pathname.replace(/\/+$/, '').split('/').pop() ?? '';
  return decodeURIComponent(last.replace(/\.html?$/i, '')) || null;
};

const RUNNERS = {
  async shopify(job, origin, items) {
    const valid = sameSiteItems(job, origin, items).filter((item) => {
      item.handle = handleFromUrl(item.url);
      if (!item.handle) addFailure(job, item.url, 'Not a Shopify product link (expected .../products/<name>).');
      return Boolean(item.handle);
    });
    await lanes(job, uniqueBy(job, valid, (item) => item.handle.toLowerCase()), job.workers, REQUEST_GAP_MS, async (item) => {
      addProduct(job, await shopify.scrapeShopifyProduct(origin, item.handle, { containerClasses: job.containerClasses, quick: job.quick }));
    });
  },

  async wordpress(job, origin, items) {
    const unique = uniqueBy(job, sameSiteItems(job, origin, items), (item) => new URL(item.url).pathname.replace(/\/+$/, '').toLowerCase());
    await lanes(job, unique, job.workers, REQUEST_GAP_MS, async (item) => {
      addProduct(job, await wordpress.scrapeWooCommerceProduct(item.url, {
        containerClasses: job.containerClasses, insecure: job.allowInsecureTls, quick: job.quick,
      }));
    });
  },

  async magento(job, origin, items) {
    const keyed = sameSiteItems(job, origin, items).filter((item) => {
      item.key = urlKeyFromUrl(item.url);
      if (!item.key) addFailure(job, item.url, 'Could not read a product name from this link.');
      return Boolean(item.key);
    });
    const unique = uniqueBy(job, keyed, (item) => item.key.toLowerCase());
    if (unique.length === 0) return;

    job.statusMessage = 'Looking the selected products up in the store’s catalogue…';
    const stockFields = await magento.probeStockFields(origin);
    const raws = await magento.fetchProductsByUrlKeys(origin, unique.map((item) => item.key), stockFields);
    const byKey = new Map(raws.map((raw) => [String(raw.url_key).toLowerCase(), raw]));

    const found = [];
    for (const item of unique) {
      const raw = byKey.get(item.key.toLowerCase());
      if (raw) found.push({ ...item, raw });
      else addFailure(job, item.url, 'This product was not found in the store’s catalogue.');
    }
    await lanes(job, found, job.workers, 0, async (item) => {
      addProduct(job, await magento.assembleMagentoProduct(item.raw, origin, { containerClasses: job.containerClasses, quick: job.quick }));
    });
  },

  async amazon(job, origin, items) {
    const valid = sameSiteItems(job, origin, items).filter((item) => {
      item.asin = amazon.asinFromUrl(item.url);
      if (!item.asin) addFailure(job, item.url, 'Not an Amazon product link (expected .../dp/<ASIN>).');
      return Boolean(item.asin);
    });

    let blocked = null;
    await lanes(job, uniqueBy(job, valid, (item) => item.asin), Math.min(job.workers, 2), AMAZON_DETAIL_GAP_MS, async (item) => {
      try {
        addProduct(job, await amazon.fetchProductDetail(amazon.cardFromAsin(origin, item.asin)));
      } catch (error) {
        if (error instanceof amazon.AmazonBlockedError) blocked = error;
        throw error;
      }
    }, () => Boolean(blocked));

    if (blocked && !job.cancelRequested) {
      throw new Error(`Amazon blocked further requests. Kept ${job.scrapedCount} product(s). Wait a while (often 15–30 minutes), then click Resume.`);
    }
  },
};

export async function runSelectionJob(job) {
  const run = RUNNERS[job.platform];
  if (!run) throw new Error(`Unknown platform: ${job.platform}`);

  job.status = 'scraping';
  job.totalDiscovered = job.urls.length;
  job.statusMessage = `Scraping ${job.urls.length} selected product(s)…`;

  const origin = new URL(job.inputUrl).origin;
  await run(job, origin, job.urls.map((url) => ({ url })));

  if (job.scrapedCount === 0 && !job.cancelRequested) {
    throw new Error('None of the selected products could be read. See the failed list for why.');
  }
}
