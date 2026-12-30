import * as cheerio from 'cheerio';
import { fetchJson, fetchHtml, tryFetchJson, sleep } from '../lib/http.js';
import { extractCustomFields, extractVideoUrls } from './customFields.js';

const PAGE_LIMIT = 250; // Max page size Shopify's public JSON endpoints allow.
const REQUEST_GAP_MS = 300;

/** The product-content wrapper from the reference HTML — falls back to the whole page. */
const PRODUCT_SCOPE_SELECTORS = ['.product__content', '.product-single', 'main'];

/** Normalises "bhunes.com", "https://bhunes.com/", "bhunes.com/collections/x" -> origin URL. */
export function resolveStoreOrigin(input) {
  const withProtocol = /^https?:\/\//i.test(input) ? input : `https://${input}`;
  return new URL(withProtocol).origin;
}

/** Extracts a /collections/<handle> from any URL under that store, or null. */
export function parseCollectionHandle(input) {
  const withProtocol = /^https?:\/\//i.test(input) ? input : `https://${input}`;
  const match = new URL(withProtocol).pathname.match(/\/collections\/([^/]+)/);
  return match ? match[1] : null;
}

/** Confirms the JSON storefront API responds before committing to a full scrape. */
export async function probeShopifyStore(origin) {
  const data = await tryFetchJson(`${origin}/products.json?limit=1`);
  return Array.isArray(data?.products);
}

/**
 * Pages through a public products.json endpoint (250 per request). Each page already carries the
 * FULL product data, so `pick` decides what to keep: handles only for a full scrape, whole products
 * for Quick mode, which then needs no per-product requests at all.
 */
async function collectFromEndpoint(buildPageUrl, onProgress, pick = (product) => product, onRetry) {
  const items = [];
  for (let page = 1; ; page += 1) {
    const data = await fetchJson(buildPageUrl(page), { onRetry });
    const products = data.products ?? [];
    if (products.length === 0) break;

    items.push(...products.map(pick));
    onProgress?.(items.length);
    if (products.length < PAGE_LIMIT) break;
    await sleep(REQUEST_GAP_MS);
  }
  return items;
}

const storePageUrl = (origin) => (page) => `${origin}/products.json?limit=${PAGE_LIMIT}&page=${page}`;
const collectionPageUrl = (origin, handle) => (page) => `${origin}/collections/${handle}/products.json?limit=${PAGE_LIMIT}&page=${page}`;

/** Every product handle in the whole store. */
export const listStoreProductHandles = (origin, onProgress, onRetry) =>
  collectFromEndpoint(storePageUrl(origin), onProgress, (p) => p.handle, onRetry);

/** Every product handle in one collection (e.g. a category/collection page URL). */
export const listCollectionProductHandles = (origin, collectionHandle, onProgress, onRetry) =>
  collectFromEndpoint(collectionPageUrl(origin, collectionHandle), onProgress, (p) => p.handle, onRetry);

/** Quick mode: whole products straight from the listing pages. */
export const listStoreProducts = (origin, onProgress, onRetry) =>
  collectFromEndpoint(storePageUrl(origin), onProgress, undefined, onRetry);
export const listCollectionProducts = (origin, collectionHandle, onProgress, onRetry) =>
  collectFromEndpoint(collectionPageUrl(origin, collectionHandle), onProgress, undefined, onRetry);

const money = (value) => {
  const num = Number.parseFloat(value);
  return Number.isFinite(num) ? num : null;
};

// Shopify's public /products.json deliberately never exposes inventory_quantity
// (it's private business data, only visible to the shop owner via Admin API).
// Some themes print a real, Liquid-rendered "low stock" widget when the
// store owner enables it — e.g. a `variant__countdown` block saying "Hurry,
// Only 1 Left!" — but that widget can live anywhere in the product content,
// not just inside the buy-box form, so the scan covers the whole product
// content area. HTML comments are already excluded by cheerio's .text()
// automatically; stripping <script>/<style>/<noscript> is what actually
// matters, since their raw text content (JS string literals, minified CSS)
// would otherwise leak into .text() and produce false matches.
const STOCK_QUANTITY_PATTERN = /\bonly\s+(\d+)\s+left\b|\b(\d+)\s+(?:item|unit)?s?\s*(?:left|available)\s*(?:in stock)?\b/i;

export function extractStockQuantityHint($) {
  const $scope = PRODUCT_SCOPE_SELECTORS.map((s) => $(s)).find(($el) => $el.length > 0) ?? $('body');

  const $clean = $scope.clone();
  $clean.find('script, style, noscript').remove();
  const text = $clean.text();
  const match = text.match(STOCK_QUANTITY_PATTERN);
  const quantity = match ? Number.parseInt(match[1] ?? match[2], 10) : null;
  return Number.isFinite(quantity) ? quantity : null;
}

/**
 * Combines the storefront JSON (name, description, price, SKU, images — all
 * structured and reliable) with the rendered HTML page (custom feature
 * lists and embedded videos, which only exist in the theme's markup).
 */
/** Turns a Shopify product JSON object into our product shape. `$` (the rendered page) is optional. */
export function buildShopifyProduct(origin, product, { $ = null, containerClasses = [] } = {}) {
  const productUrl = `${origin}/products/${product.handle}`;
  const variant = product.variants?.[0] ?? {};
  const price = money(variant.price);
  const compareAtPrice = money(variant.compare_at_price);

  return {
    platform: 'shopify',
    productId: String(product.id),
    name: product.title,
    url: productUrl,
    handle: product.handle,
    vendor: product.vendor ?? null,
    descriptionHtml: product.body_html ?? '',
    currency: null, // Shopify's public JSON doesn't include shop currency; set via storefront settings if needed.
    price,
    compareAtPrice: compareAtPrice && compareAtPrice > (price ?? 0) ? compareAtPrice : null,
    sku: variant.sku || null,
    availability: variant.available === false ? 'Out of Stock' : 'In Stock',
    isOutOfStock: variant.available === false,
    stockQuantity: variant.available === false ? 0 : ($ ? extractStockQuantityHint($) : null),
    tags: Array.isArray(product.tags) ? product.tags : (product.tags ? product.tags.split(',').map((t) => t.trim()).filter(Boolean) : []),
    productType: product.product_type || null,
    images: (product.images ?? []).map((img) => img.src),
    videos: $ ? extractVideoUrls($, PRODUCT_SCOPE_SELECTORS) : [],
    customFields: $ ? extractCustomFields($, { autoScopeSelectors: PRODUCT_SCOPE_SELECTORS, containerClasses }) : [],
    scrapedAt: new Date().toISOString(),
  };
}

export async function scrapeShopifyProduct(origin, handle, { containerClasses = [], quick = false } = {}) {
  const productUrl = `${origin}/products/${handle}`;
  // Quick mode reads only the product JSON and skips the rendered page
  // (no custom fields, videos or stock widget).
  const [{ product }, html] = await Promise.all([
    fetchJson(`${productUrl}.json`),
    quick ? null : fetchHtml(productUrl),
  ]);
  return buildShopifyProduct(origin, product, { $: html ? cheerio.load(html) : null, containerClasses });
}
