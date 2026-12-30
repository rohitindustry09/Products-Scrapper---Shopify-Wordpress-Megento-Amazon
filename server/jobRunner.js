import { sleep } from './lib/http.js';
import { persistJob } from './store.js';
import * as productCache from './productCache.js';
import * as shopify from './engines/shopify.js';
import * as wordpress from './engines/wordpress.js';
import * as magento from './engines/magento.js';
import * as amazon from './engines/amazon.js';
import { runSelectionJob } from './selectionRunner.js';

// How many newly-cached products to accumulate before writing the product
// cache to disk — balances durability (a rate-limited run like "474/3280,
// hit a 429" still keeps its progress) against not rewriting a multi-MB
// JSON file after every single product.
const CACHE_FLUSH_INTERVAL = 25;

// Shopify makes 2 requests per product (JSON + HTML), so it gets fewer lanes
// than WordPress's 1-request-per-product to stay under the same rate limit.
// Parallel workers per job. A store that returns 429 triggers the shared
// per-host cooldown in lib/http.js, so a high count backs off together.
// Magento's catalog query already carries full product data — assembling a
// product is mostly local cheerio parsing (only custom container classes
// trigger an extra page fetch), so this can run with more lanes.
const REQUEST_GAP_MS = 300;

/** Runs `worker` over `items` with a fixed number of lanes, calling `onItem` as each settles. */
// The politeness gap only belongs after a REAL network request — a cache
// hit made no request at all, so it must not pay this delay too. A cache
// hit at 87/596 shouldn't throttle back down to a couple of items per
// second just because the original fetch would have needed to wait; that
// was measured live (13 items in 3s instead of near-instant) before this
// fix. Each worker signals which happened by returning `fromCache: true`.
async function runWithConcurrency(items, limit, worker, onItem, shouldStop = () => false, gapMs = REQUEST_GAP_MS) {
  let cursor = 0;
  const lane = async () => {
    while (cursor < items.length && !shouldStop()) {
      const index = cursor;
      cursor += 1;
      try {
        const result = await worker(items[index], index);
        onItem({ status: 'ok', result });
        if (!result?.fromCache) await sleep(gapMs);
      } catch (error) {
        onItem({ status: 'failed', input: items[index], error: error.message });
        await sleep(gapMs);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}

// Quick-mode products are lighter than full ones, so they're cached under their own key and never
// served to a full scrape. A quick run may still reuse an already-cached full product (it has more data).
const writeSite = (job, siteKey) => (job.quick ? `${siteKey}~quick` : siteKey);

// Bump when the field extractor improves, so products cached by an older version (with missing
// custom fields) are fetched again instead of being served stale.
const PRODUCT_PARSER_VERSION = 3;

async function cachedFor(job, platform, siteKey, url) {
  const sites = job.quick ? [writeSite(job, siteKey), siteKey] : [siteKey];
  for (const site of sites) {
    const hit = await productCache.getCachedProduct(platform, site, url);
    if (hit && hit.parserVersion === PRODUCT_PARSER_VERSION) return hit;
  }
  return null;
}

const normalizeSku = (sku) => String(sku ?? '').trim().toLowerCase();
const NO_SKU_MATCH = 'None of those SKUs was found on that site.';

/** Every requested SKU the site didn't return becomes a visible "not found" entry. */
function recordMissingSkus(job, requested, foundNormalized) {
  for (const sku of requested) {
    if (foundNormalized.has(normalizeSku(sku))) continue;
    job.failures.push({ input: sku, error: 'No product with this SKU was found on the site.' });
    job.failedCount += 1;
  }
}

/** SKU search on Shopify: read the whole catalogue in bulk (250 per request) and keep only matching products. */
async function discoverShopifyBySkus(job) {
  const origin = shopify.resolveStoreOrigin(job.inputUrl);
  job.statusMessage = `Reading the store catalogue to find ${job.skus.length} SKU(s)\u2026`;
  const all = await shopify.listStoreProducts(origin, (n) => { job.totalDiscovered = n; });

  const wanted = new Set(job.skus.map(normalizeSku));
  const found = new Set();
  const raw = all.filter((product) => {
    const hits = (product.variants ?? []).map((v) => normalizeSku(v.sku)).filter((sku) => wanted.has(sku));
    hits.forEach((sku) => found.add(sku));
    return hits.length > 0;
  });

  recordMissingSkus(job, job.skus, found);
  job.totalDiscovered = raw.length;
  return { origin, handles: raw.map((p) => p.handle), raw };
}

/** Says on the job card why nothing is moving while a store makes us wait. */
const showWait = (job) => ({ status, delay, attempt, attempts }) => {
  const why = status === 429 ? 'The store is limiting requests from this server (429)'
    : status ? `The store answered with an error (${status})` : 'The store is not responding';
  job.statusMessage = `${why}. Trying again in ${Math.ceil(delay / 1000)}s (attempt ${attempt} of ${attempts})\u2026`;
};

async function discoverShopifyTargets(job) {
  if (job.skus?.length) return discoverShopifyBySkus(job);
  const origin = shopify.resolveStoreOrigin(job.inputUrl);

  if (job.mode === 'store') {
    const handles = await shopify.listStoreProductHandles(origin, (n) => {
      job.totalDiscovered = n;
    }, showWait(job));
    return { origin, handles };
  }

  const collectionHandle = shopify.parseCollectionHandle(job.inputUrl);
  if (!collectionHandle) {
    throw new Error('That URL doesn\'t look like a Shopify collection page (expected .../collections/<name>).');
  }
  const handles = await shopify.listCollectionProductHandles(origin, collectionHandle, (n) => {
    job.totalDiscovered = n;
  }, showWait(job));
  return { origin, handles };
}

/** Quick mode: the listing pages already hold full product data (250 per request), so use them directly. */
async function runShopifyQuick(job) {
  job.status = 'discovering';
  job.statusMessage = 'Quick mode \u2014 reading product listings\u2026';
  const origin = shopify.resolveStoreOrigin(job.inputUrl);
  const reading = job.statusMessage;
  const onProgress = (n) => {
    job.totalDiscovered = n;
    job.statusMessage = reading; // moving again: drop any waiting note
  };

  let raw;
  if (job.skus?.length) {
    raw = (await discoverShopifyBySkus(job)).raw;
  } else if (job.mode === 'store') {
    raw = await shopify.listStoreProducts(origin, onProgress, showWait(job));
  } else {
    const collectionHandle = shopify.parseCollectionHandle(job.inputUrl);
    if (!collectionHandle) {
      throw new Error('That URL doesn\'t look like a Shopify collection page (expected .../collections/<name>).');
    }
    raw = await shopify.listCollectionProducts(origin, collectionHandle, onProgress, showWait(job));
  }
  if (raw.length === 0) throw new Error(job.skus?.length ? NO_SKU_MATCH : 'No products found at that URL.');

  job.totalDiscovered = raw.length;
  job.status = 'scraping';
  for (const product of raw) {
    job.products.push(shopify.buildShopifyProduct(origin, product));
    job.scrapedCount += 1;
  }
  job.statusMessage = `Collected ${job.scrapedCount} products.`;
}

/** Quick mode for WooCommerce: the public Store API returns full products in bulk. Returns false if unavailable. */
async function runWordPressQuick(job) {
  const origin = wordpress.resolveOrigin(job.inputUrl);
  let categorySlug = null;
  if (job.mode === 'url') {
    const match = new URL(job.inputUrl).pathname.match(/\/product-category\/([^?#]+)/);
    if (!match) return false; // not a category page: use the normal path
    categorySlug = match[1].split('/').filter(Boolean).pop();
  }

  job.status = 'discovering';
  job.statusMessage = 'Quick mode \u2014 reading the store\'s product API\u2026';
  const products = await wordpress.fetchProductsViaStoreApi(
    origin,
    { categorySlug, insecure: job.allowInsecureTls },
    (n) => { job.totalDiscovered = n; },
  );
  if (!products || products.length === 0) return false;

  job.totalDiscovered = products.length;
  job.status = 'scraping';
  job.products.push(...products);
  job.scrapedCount += products.length;
  job.statusMessage = `Collected ${job.scrapedCount} products.`;
  return true;
}

async function runShopifyJob(job) {
  if (job.quick) return runShopifyQuick(job);
  job.status = 'discovering';
  job.statusMessage = job.mode === 'store' ? 'Listing every product in the store…' : 'Listing products in the collection…';
  const { origin, handles } = await discoverShopifyTargets(job);
  job.totalDiscovered = handles.length;

  if (handles.length === 0) throw new Error(job.skus?.length ? NO_SKU_MATCH : 'No products found at that URL.');

  const siteKey = new URL(origin).hostname;
  let sinceFlush = 0;

  job.status = 'scraping';
  job.statusMessage = `Scraping ${handles.length} products…`;
  await runWithConcurrency(handles, job.workers, async (handle) => {
    // Checked before the network fetch — a product already scraped
    // successfully (this run or a previous, even rate-limited, one)
    // resolves instantly with no request at all.
    const productUrl = `${origin}/products/${handle}`;
    const cached = await cachedFor(job, 'shopify', siteKey, productUrl);
    if (cached) return { product: cached, fromCache: true };

    const product = await shopify.scrapeShopifyProduct(origin, handle, { containerClasses: job.containerClasses, quick: job.quick });
    await productCache.setCachedProduct('shopify', writeSite(job, siteKey), product.url, { ...product, parserVersion: PRODUCT_PARSER_VERSION });
    sinceFlush += 1;
    if (sinceFlush >= CACHE_FLUSH_INTERVAL) {
      sinceFlush = 0;
      await productCache.flushProductCache('shopify', writeSite(job, siteKey));
    }
    return { product, fromCache: false };
  }, (outcome) => {
    if (outcome.status === 'ok') {
      job.products.push(outcome.result.product);
      job.scrapedCount += 1;
    } else {
      // Deliberately not cached — a failed fetch must always be retried
      // on the next run, never silently treated as "known, skip it".
      job.failures.push({ input: outcome.input, error: outcome.error });
      job.failedCount += 1;
    }
    job.statusMessage = `Scraped ${job.scrapedCount}/${handles.length} (${job.failedCount} failed)`;
  }, () => job.cancelRequested);
  await productCache.flushProductCache('shopify', writeSite(job, siteKey));
}

async function discoverWordPressTargets(job) {
  const origin = wordpress.resolveOrigin(job.inputUrl);
  const insecure = job.allowInsecureTls;

  // Fail fast and clearly instead of guessing shop paths that 404 on a
  // platform this engine was never going to be able to scrape anyway.
  const { isWordPress, detectedPlatform } = await wordpress.probeIsWordPress(origin, { insecure });
  if (!isWordPress) {
    const platformNote = detectedPlatform ? ` This looks like a **${detectedPlatform}** store instead.` : '';
    throw new Error(`${origin} doesn't look like a WordPress/WooCommerce site.${platformNote} This engine only supports WordPress — try the Shopify panel if that's a better fit, or this platform isn't supported yet.`);
  }

  if (job.mode === 'url') {
    return wordpress.listProductUrlsFromArchive(job.inputUrl, (n) => {
      job.totalDiscovered = n;
    }, { insecure });
  }

  const hasRestApi = await wordpress.probeWooCommerceRestApi(origin, { insecure });
  if (hasRestApi) {
    const urls = await wordpress.listStoreProductUrlsViaRestApi(origin, (n) => {
      job.totalDiscovered = n;
    }, { insecure });
    if (urls.length > 0) return urls;
  }

  job.statusMessage = 'REST API unavailable — falling back to crawling the shop archive…';
  const shopUrl = await wordpress.guessShopUrl(origin, { insecure });
  return wordpress.listProductUrlsFromArchive(shopUrl, (n) => {
    job.totalDiscovered = n;
  }, { insecure });
}

/** SKU search on WooCommerce through its public Store API; opens each matched product page unless Quick mode is on. */
async function runWordPressSkus(job) {
  const origin = wordpress.resolveOrigin(job.inputUrl);
  job.status = 'discovering';
  job.statusMessage = `Searching the store for ${job.skus.length} SKU(s)\u2026`;

  const found = await wordpress.fetchProductsBySkus(origin, job.skus, { insecure: job.allowInsecureTls });
  if (!found) {
    throw new Error("This site doesn't offer a public product API that can search by SKU, so SKU search isn't available for it. Use a category URL instead.");
  }
  recordMissingSkus(job, job.skus, new Set(found.map((p) => normalizeSku(p.sku))));
  if (found.length === 0) throw new Error(NO_SKU_MATCH);

  job.totalDiscovered = found.length;
  job.status = 'scraping';
  if (job.quick) {
    job.products.push(...found);
    job.scrapedCount += found.length;
    job.statusMessage = `Collected ${job.scrapedCount} products.`;
    return;
  }

  await runWithConcurrency(found, Math.min(job.workers, 4), async (apiProduct) => {
    try {
      const product = await wordpress.scrapeWooCommerceProduct(apiProduct.url, { containerClasses: job.containerClasses, insecure: job.allowInsecureTls });
      return { product, fromCache: false };
    } catch {
      return { product: apiProduct, fromCache: false }; // page unreadable: keep what the API gave us
    }
  }, (outcome) => {
    if (outcome.status === 'ok') {
      job.products.push(outcome.result.product);
      job.scrapedCount += 1;
    }
    job.statusMessage = `Scraped ${job.scrapedCount}/${found.length} matched products`;
  }, () => job.cancelRequested);
}

async function runWordPressJob(job) {
  if (job.skus?.length) return runWordPressSkus(job);
  if (job.quick && await runWordPressQuick(job)) return;
  job.status = 'discovering';
  job.statusMessage = job.mode === 'store' ? 'Listing every product in the store…' : 'Listing products at that URL…';
  const urls = await discoverWordPressTargets(job);
  job.totalDiscovered = urls.length;

  if (urls.length === 0) throw new Error('No products found at that URL.');

  const siteKey = new URL(wordpress.resolveOrigin(job.inputUrl)).hostname;
  let sinceFlush = 0;

  job.status = 'scraping';
  job.statusMessage = `Scraping ${urls.length} products…`;
  await runWithConcurrency(urls, job.workers, async (url) => {
    const cached = await cachedFor(job, 'wordpress', siteKey, url);
    if (cached) return { product: cached, fromCache: true };

    const product = await wordpress.scrapeWooCommerceProduct(url, { containerClasses: job.containerClasses, insecure: job.allowInsecureTls, quick: job.quick });
    await productCache.setCachedProduct('wordpress', writeSite(job, siteKey), product.url, { ...product, parserVersion: PRODUCT_PARSER_VERSION });
    sinceFlush += 1;
    if (sinceFlush >= CACHE_FLUSH_INTERVAL) {
      sinceFlush = 0;
      await productCache.flushProductCache('wordpress', writeSite(job, siteKey));
    }
    return { product, fromCache: false };
  }, (outcome) => {
    if (outcome.status === 'ok') {
      job.products.push(outcome.result.product);
      job.scrapedCount += 1;
    } else {
      job.failures.push({ input: outcome.input, error: outcome.error });
      job.failedCount += 1;
    }
    job.statusMessage = `Scraped ${job.scrapedCount}/${urls.length} (${job.failedCount} failed)`;
  }, () => job.cancelRequested);
  await productCache.flushProductCache('wordpress', writeSite(job, siteKey));
}

async function discoverMagentoTargets(job, origin, stockFields) {
  if (job.skus?.length) {
    return magento.fetchProductsBySkus(origin, job.skus, stockFields, (n) => {
      job.totalDiscovered = n;
    });
  }
  if (job.mode === 'url') {
    const categoryPath = magento.parseCategoryPath(job.inputUrl, origin);
    if (!categoryPath) throw new Error("Could not parse a category path from that URL (expected something like '.../gear/cricket-bats.html').");
    return magento.fetchCategoryProducts(origin, categoryPath, stockFields, (n) => {
      job.totalDiscovered = n;
    });
  }
  return magento.fetchAllStoreProducts(origin, stockFields, (n) => {
    job.totalDiscovered = n;
  });
}

async function runMagentoJob(job) {
  job.status = 'discovering';
  const origin = magento.resolveOrigin(job.inputUrl);

  job.statusMessage = 'Checking the store\'s public GraphQL API…';
  const isMagento = await magento.probeIsMagento(origin);
  if (!isMagento) {
    throw new Error(`${origin} doesn't look like a Magento site — its public /graphql endpoint didn't respond as expected. Try the Shopify or WordPress panel instead.`);
  }

  job.statusMessage = 'Checking which stock fields this store publishes…';
  const stockFields = await magento.probeStockFields(origin);

  job.statusMessage = job.mode === 'store' ? 'Listing every product in the store…' : 'Listing products in the category…';
  const rawProducts = await discoverMagentoTargets(job, origin, stockFields);
  job.totalDiscovered = rawProducts.length;
  if (job.skus?.length) recordMissingSkus(job, job.skus, new Set(rawProducts.map((p) => normalizeSku(p.sku))));

  if (rawProducts.length === 0) throw new Error(job.skus?.length ? NO_SKU_MATCH : 'No products found at that URL.');

  const siteKey = new URL(origin).hostname;
  let sinceFlush = 0;

  job.status = 'scraping';
  job.statusMessage = `Assembling ${rawProducts.length} products…`;
  await runWithConcurrency(rawProducts, job.workers, async (raw) => {
    const productUrl = `${origin}/${raw.url_key}${raw.url_suffix || '.html'}`;
    const cached = await cachedFor(job, 'magento', siteKey, productUrl);
    if (cached) return { product: cached, fromCache: true };

    const product = await magento.assembleMagentoProduct(raw, origin, { containerClasses: job.containerClasses, quick: job.quick });
    await productCache.setCachedProduct('magento', writeSite(job, siteKey), product.url, { ...product, parserVersion: PRODUCT_PARSER_VERSION });
    sinceFlush += 1;
    if (sinceFlush >= CACHE_FLUSH_INTERVAL) {
      sinceFlush = 0;
      await productCache.flushProductCache('magento', writeSite(job, siteKey));
    }
    return { product, fromCache: false };
  }, (outcome) => {
    if (outcome.status === 'ok') {
      job.products.push(outcome.result.product);
      job.scrapedCount += 1;
    } else {
      job.failures.push({ input: outcome.input?.sku ?? outcome.input?.name ?? 'unknown product', error: outcome.error });
      job.failedCount += 1;
    }
    job.statusMessage = `Scraped ${job.scrapedCount}/${rawProducts.length} (${job.failedCount} failed)`;
  }, () => job.cancelRequested);
  await productCache.flushProductCache('magento', writeSite(job, siteKey));
}

// Amazon cached pages/products go stale quickly (prices, stock), so unlike
// the other platforms' permanent product cache these entries expire.
const AMAZON_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
// Bump when the Amazon page parser changes, so pages cached by an older parser are never reused.
const AMAZON_PARSER_VERSION = 2;
const AMAZON_DETAIL_GAP_MS = 2500;

const freshAmazonEntry = async (job, siteKey, key) => {
  const entry = await productCache.getCachedProduct('amazon', siteKey, key);
  if (!entry?.cachedAt || Date.now() - new Date(entry.cachedAt).getTime() > AMAZON_CACHE_TTL_MS) return null;
  if (job.freshSince && entry.cachedAt < job.freshSince) return null;
  return entry;
};

/** Search each keyword page by page; stops (keeping what it has) if Amazon blocks. */
async function discoverAmazonCards(job, origin, siteKey) {
  const cards = [];
  const seen = new Set();
  let blocked = null;

  job.brandFilters = {};

  outer:
  for (const keyword of job.keywords) {
    const term = amazon.parseSearchTerm(keyword);
    let brand = term.explicitBrand;
    let category = term.category;
    let brandDecided = Boolean(brand);

    for (let page = 1; page <= job.maxPages; page += 1) {
      if (job.cancelRequested) break outer;
      const brandNote = brand ? ` [brand: ${brand}]` : '';
      job.statusMessage = `Searching "${term.query}"${brandNote} \u2014 page ${page}/${job.maxPages} (${cards.length} products so far)\u2026`;

      const cacheKey = `search|v${AMAZON_PARSER_VERSION}|${term.query.toLowerCase()}|${page}`;
      let pageProducts;
      const cached = await freshAmazonEntry(job, siteKey, cacheKey);
      if (cached?.products?.length > 0) {
        pageProducts = cached.products;
      } else {
        try {
          pageProducts = await amazon.fetchSearchPage(origin, term.query, page);
        } catch (error) {
          if (error instanceof amazon.AmazonBlockedError) { blocked = error; break outer; }
          throw error;
        }
        // Never cache an empty page: that's usually Amazon throttling, and a cached empty would hide real results for 12 hours.
        if (pageProducts.length > 0) {
          await productCache.setCachedProduct('amazon', siteKey, cacheKey, { cachedAt: new Date().toISOString(), products: pageProducts });
          await productCache.flushProductCache('amazon', siteKey);
        }
        await amazon.amazonPause();
      }

      if (pageProducts.length === 0) break; // ran out of results for this keyword

      // Decide once, from the first page of real results, whether the trailing
      // word of "keyboard Prodot" is actually a brand.
      if (!brandDecided) {
        brandDecided = true;
        const detected = amazon.detectAutoBrand(term, pageProducts);
        if (detected) { brand = detected.brand; category = detected.category; }
      }
      if (brand) job.brandFilters[term.raw] = brand;

      const kept = brand ? pageProducts.filter((p) => amazon.matchesBrand(p, brand)) : pageProducts;
      for (const product of kept) {
        if (seen.has(product.productId)) continue;
        seen.add(product.productId);
        cards.push({ ...product, categories: [category], tags: [category], searchKeyword: term.raw });
      }
      job.totalDiscovered = cards.length;
      // A brand's products run out well before the pages do: stop once a page has none.
      if (brand && kept.length === 0) break;
    }
  }
  return { cards, blocked };
}

async function runAmazonJob(job) {
  job.status = 'discovering';
  const origin = new URL(job.inputUrl).origin;
  const siteKey = new URL(origin).hostname;

  const { cards, blocked: discoveryBlock } = await discoverAmazonCards(job, origin, siteKey);
  job.totalDiscovered = cards.length;
  if (cards.length === 0) {
    if (discoveryBlock) throw new Error('Amazon blocked the search before any results came back. Wait a while (often 15\u201330 minutes), then click Resume.');
    if (job.cancelRequested) return;
    const filters = Object.entries(job.brandFilters ?? {});
    throw new Error(filters.length > 0
      ? `No products found for those keywords with the brand filter (${filters.map(([k, b]) => `${k} → ${b}`).join(', ')}).`
      : 'No products found for those keywords.');
  }

  let blocked = discoveryBlock;
  job.status = 'scraping';

  if (!job.fetchDetails) {
    for (const product of cards) {
      job.products.push(product);
      job.scrapedCount += 1;
    }
    job.statusMessage = `Collected ${cards.length} products from search results.`;
  } else {
    job.statusMessage = `Fetching ${cards.length} product pages\u2026`;
    await runWithConcurrency(cards, job.workers, async (card) => {
      if (blocked) throw new amazon.AmazonBlockedError();
      const detailKey = `${card.url}#detail-v${AMAZON_PARSER_VERSION}`;
      const cached = await freshAmazonEntry(job, siteKey, detailKey);
      if (cached) return { product: cached.product, fromCache: true };
      try {
        const product = await amazon.fetchProductDetail(card);
        await productCache.setCachedProduct('amazon', siteKey, detailKey, { cachedAt: new Date().toISOString(), product });
        return { product, fromCache: false };
      } catch (error) {
        if (error instanceof amazon.AmazonBlockedError) blocked = error;
        throw error;
      }
    }, (outcome) => {
      if (outcome.status === 'ok') {
        job.products.push(outcome.result.product);
        job.scrapedCount += 1;
      } else if (!blocked) {
        // A page that merely failed to load still has its search-card data.
        job.failures.push({ input: outcome.input.name, error: outcome.error });
        job.failedCount += 1;
      }
      job.statusMessage = `Fetched ${job.scrapedCount}/${cards.length} product pages (${job.failedCount} failed)`;
    }, () => job.cancelRequested || Boolean(blocked), AMAZON_DETAIL_GAP_MS);

    // Anything not fetched in full (blocked / cancelled) still keeps its search-result data.
    const have = new Set(job.products.map((p) => p.productId));
    for (const card of cards) {
      if (!have.has(card.productId)) {
        job.products.push(card);
        job.scrapedCount += 1;
      }
    }
  }
  await productCache.flushProductCache('amazon', siteKey);

  if (blocked && !job.cancelRequested) {
    throw new Error(`Amazon blocked further requests. Kept ${job.scrapedCount} products already collected. Wait a while (often 15\u201330 minutes), then click Resume \u2014 it continues from the cache.`);
  }
}

const RUNNERS = {
  amazon: runAmazonJob,
  shopify: runShopifyJob,
  wordpress: runWordPressJob,
  magento: runMagentoJob,
};

/** Fire-and-forget: caller gets the job back immediately and polls its status. */
export function startJob(job) {
  const run = job.urls?.length ? runSelectionJob : RUNNERS[job.platform];
  if (!run) throw new Error(`Unknown platform: ${job.platform}`);

  // Checkpoint the job record right away: if the server dies mid-run, the
  // file on disk tells the next start there was an unfinished job to resume.
  persistJob(job).catch((err) => console.error(`Failed to checkpoint job ${job.id}:`, err.message));

  run(job)
    .then(() => {
      if (job.cancelRequested) {
        job.status = 'cancelled';
        job.statusMessage = `Cancelled — ${job.scrapedCount} scraped so far (kept in cache). Click Resume to continue.`;
        return;
      }
      job.status = 'done';
      const filters = Object.entries(job.brandFilters ?? {});
      const filterNote = filters.length > 0 ? ` Brand filter: ${filters.map(([k, b]) => `${k} → ${b}`).join(', ')}.` : '';
      job.statusMessage = `Done — ${job.scrapedCount} scraped, ${job.failedCount} failed.${filterNote}`;
    })
    .catch((error) => {
      job.status = 'error';
      job.error = error.message;
      job.statusMessage = `Failed: ${error.message}`;
    })
    .finally(() => {
      job.finishedAt = new Date().toISOString();
      persistJob(job).catch((err) => console.error(`Failed to persist job ${job.id}:`, err.message));
    });

  return job;
}
