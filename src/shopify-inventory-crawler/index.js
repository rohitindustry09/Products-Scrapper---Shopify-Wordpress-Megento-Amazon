import { createConfig } from './config.js';
import { CrawlerError, ErrorCode } from './errors.js';
import { HttpClient } from './crawler/httpClient.js';
import { CrawlCache } from './crawler/cache.js';
import { detectShopify, parseCollectionHandle, resolveOrigin } from './shopify/detector.js';
import { fetchAllStoreProducts, fetchCollectionProducts } from './shopify/catalog.js';
import { resolveProductInventory } from './shopify/product.js';
import { parseProduct } from './shopify/parser.js';
import { buildOutput } from './output/json.js';

export { ErrorCode, CrawlerError } from './errors.js';
export { createConfig } from './config.js';

/**
 * Crawls a Shopify store's public catalog and, for each product, determines
 * whether its exact inventory quantity is publicly exposed (see
 * shopify/inventory.js for what "publicly exposed" means and how it's
 * checked). Minimizes requests: ~1 request per 250 products for the
 * catalog, plus at most 1 request per product for inventory detection
 * (skipped entirely for already-unavailable variants and, in incremental
 * mode, for unchanged products from a prior run).
 *
 * @param {string} storeUrl - a store's domain or any URL under it, or a
 *   `/collections/<handle>` URL to scope the crawl to one collection
 * @param {Partial<ReturnType<typeof createConfig>>} [overrides]
 */
export async function crawlShopifyStore(storeUrl, overrides = {}) {
  const config = createConfig(overrides);
  const cache = new CrawlCache({
    enabled: config.cacheEnabled,
    ttlMs: config.cacheTtlMs,
    cacheDir: config.cacheDir,
  });
  const httpClient = new HttpClient({ config, cache });

  const { origin } = await detectShopify(storeUrl, httpClient);
  const storeKey = origin.replace(/^https?:\/\//, '');
  if (config.incrementalEnabled) await cache.load(storeKey);

  const collectionHandle = parseCollectionHandle(storeUrl);
  const rawProducts = collectionHandle
    ? await fetchCollectionProducts(origin, collectionHandle, { pageSize: config.catalogPageSize, httpClient })
    : await fetchAllStoreProducts(origin, { pageSize: config.catalogPageSize, httpClient });

  const products = [];
  const errors = [];

  // The httpClient's internal RequestQueue already caps real network
  // concurrency, so mapping with Promise.all here is safe — it doesn't
  // bypass the concurrency/rate limits configured above.
  await Promise.all(rawProducts.map(async (rawProduct) => {
    try {
      const { inventoryByVariantId } = await resolveProductInventory(rawProduct, {
        origin,
        httpClient,
        cache,
        incrementalEnabled: config.incrementalEnabled,
      });
      products.push(parseProduct(rawProduct, origin, inventoryByVariantId));
    } catch (error) {
      errors.push({
        handle: rawProduct.handle,
        code: error instanceof CrawlerError ? error.code : ErrorCode.NETWORK_ERROR,
        message: error.message,
      });
    }
  }));

  if (config.incrementalEnabled) await cache.save(storeKey);

  return { ...buildOutput(origin, products), errors };
}

export { resolveOrigin };
