import * as cheerio from 'cheerio';
import { fetchHtml, fetchJson, tryFetchJson, sleep, getInsecureDispatcher } from '../lib/http.js';
import { parsePrice } from '../../src/parse-price.js';
import { extractCustomFields, extractVideoUrls } from './customFields.js';

const REQUEST_GAP_MS = 400;
const MAX_ARCHIVE_PAGES = 200;
const REST_PAGE_SIZE = 100;

/** Standard WooCommerce archive-card link — works across virtually every theme. */
const ARCHIVE_PRODUCT_LINK_SELECTOR = [
  'ul.products li.product a.woocommerce-LoopProduct-link',
  'ul.products li.product > a[href]',
  '.products .product > a[href]',
  '.product-product-card a[href*="/product/"]', // seen on blesskin.in's custom theme
  // WooCommerce's product permalink base is "/product/<slug>/" by default
  // regardless of theme — this catches heavily customized card markup
  // (e.g. the CiYaShop theme's "open-quick-view"/"featured-product-title"
  // links) that the theme-specific selectors above don't. Excludes
  // "/product-category/" links (pagination/breadcrumbs) since those don't
  // match "/product/" as an exact path segment.
  'a[href*="/product/"]:not([href*="/product-category/"])',
].join(', ');

const ARCHIVE_NEXT_PAGE_SELECTOR = 'a.next.page-numbers, .woocommerce-pagination a.next, nav.pagination a.next';

/** The single-product content wrapper — falls back to the whole page. */
const PRODUCT_SCOPE_SELECTORS = [
  'div.product.type-product', // core WooCommerce single-product wrapper
  '.summary.entry-summary',
  '.singleproduct-checkout-info', // blesskin.in's custom theme
  'main',
];

export function resolveOrigin(input) {
  const withProtocol = /^https?:\/\//i.test(input) ? input : `https://${input}`;
  return new URL(withProtocol).origin;
}

const normalizeUrl = (href, baseUrl) => {
  try {
    const url = new URL(href, baseUrl);
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
};

/** Confirms WooCommerce's REST API is reachable and lists the `product` post type. */
export async function probeWooCommerceRestApi(origin, { insecure } = {}) {
  const data = await tryFetchJson(`${origin}/wp-json/wp/v2/product?per_page=1`, { insecure });
  return Array.isArray(data);
}

// Checked in order — first match wins, so put more specific/reliable
// signals first. This is what tells us "this isn't WordPress at all"
// instead of silently guessing shop paths that don't exist and 404ing.
const PLATFORM_FINGERPRINTS = [
  { name: 'WordPress', patterns: [/wp-content\//i, /wp-includes\//i, /<meta[^>]+generator[^>]+wordpress/i] },
  { name: 'Shopify', patterns: [/cdn\.shopify\.com/i, /Shopify\.shop\s*=/i] },
  { name: 'Magento', patterns: [/Magento/i, /\/static\/version\d+\/frontend\//i, /mage\/requirejs/i] },
  { name: 'PrestaShop', patterns: [/prestashop/i] },
  { name: 'BigCommerce', patterns: [/bigcommerce\.com/i, /cdn\d*\.bigcommerce/i] },
  { name: 'Wix', patterns: [/wix\.com/i, /wixstatic\.com/i] },
  { name: 'Squarespace', patterns: [/squarespace\.com/i, /static1\.squarespace/i] },
  { name: 'Shopware', patterns: [/shopware/i] },
  { name: 'OpenCart', patterns: [/opencart/i, /catalog\/view\/theme/i] },
];

/** Best-effort guess at what platform a site actually runs, from its homepage HTML. */
export function detectPlatformFingerprint(html) {
  for (const { name, patterns } of PLATFORM_FINGERPRINTS) {
    if (patterns.some((p) => p.test(html))) return name;
  }
  return null;
}

/**
 * Confirms this is actually a WordPress/WooCommerce site before we commit to
 * a crawl. Checks `/wp-json/` (WordPress's own REST root, present even when
 * the `product` post type route isn't) and falls back to HTML fingerprints.
 * Returns a platform guess on failure so the error message can say "this
 * looks like Magento" instead of a bare "not WordPress".
 */
export async function probeIsWordPress(origin, { insecure } = {}) {
  const wpJsonRoot = await tryFetchJson(`${origin}/wp-json/`, { insecure });
  if (wpJsonRoot && typeof wpJsonRoot === 'object' && 'name' in wpJsonRoot) {
    return { isWordPress: true, detectedPlatform: 'WordPress' };
  }

  const html = await fetchHtml(origin, { insecure }).catch(() => '');
  const fingerprint = detectPlatformFingerprint(html);
  return { isWordPress: fingerprint === 'WordPress', detectedPlatform: fingerprint };
}

/**
 * Fastest path for "scrape the whole store": WooCommerce publishes products
 * through the standard WP REST API, paginated via X-WP-TotalPages.
 */
export async function listStoreProductUrlsViaRestApi(origin, onProgress, { insecure } = {}) {
  const urls = [];
  let totalPages = 1;
  const dispatcher = insecure ? await getInsecureDispatcher() : undefined;

  for (let page = 1; page <= totalPages && page <= MAX_ARCHIVE_PAGES; page += 1) {
    const response = await fetch(`${origin}/wp-json/wp/v2/product?per_page=${REST_PAGE_SIZE}&page=${page}`, { dispatcher });
    if (!response.ok) break;

    totalPages = Number(response.headers.get('x-wp-totalpages')) || totalPages;
    const products = await response.json();
    urls.push(...products.map((p) => p.link));
    onProgress?.(urls.length);
    if (page < totalPages) await sleep(REQUEST_GAP_MS);
  }
  return urls;
}

/** Fallback for "whole store": crawl a listing page's pagination (e.g. /shop/). */
export async function listProductUrlsFromArchive(startUrl, onProgress, { insecure } = {}) {
  const seen = new Set();
  let pageUrl = startUrl;
  let pageCount = 0;

  while (pageUrl && pageCount < MAX_ARCHIVE_PAGES) {
    pageCount += 1;
    const html = await fetchHtml(pageUrl, { insecure });
    const $ = cheerio.load(html);

    $(ARCHIVE_PRODUCT_LINK_SELECTOR).each((_, el) => {
      const url = normalizeUrl($(el).attr('href'), pageUrl);
      if (url) seen.add(url);
    });
    onProgress?.(seen.size);

    const nextHref = $(ARCHIVE_NEXT_PAGE_SELECTOR).first().attr('href');
    const nextUrl = nextHref ? normalizeUrl(nextHref, pageUrl) : null;
    if (!nextUrl || seen.size === 0) break;

    pageUrl = nextUrl;
    await sleep(REQUEST_GAP_MS);
  }
  return [...seen];
}

/** Tries the site's default shop archive when only a bare store origin is given. */
/** Finds the store's product archive when only a bare origin is given. */
export async function guessShopUrl(origin, { insecure } = {}) {
  const dispatcher = insecure ? await getInsecureDispatcher() : undefined;
  for (const path of ['/shop/', '/shop', '/store/', '/store', '/products/', '/products']) {
    try {
      const response = await fetch(`${origin}${path}`, { method: 'HEAD', dispatcher });
      if (response.ok) return `${origin}${path}`;
    } catch {
      // try the next candidate
    }
  }
  return `${origin}/shop/`; // WooCommerce's default — let the caller surface the eventual 404
}

const collapseWhitespace = (text) => text.replace(/\s+/g, ' ').trim();
const textOf = ($el) => collapseWhitespace($el.first().text() ?? '');
const absoluteUrl = (src, pageUrl) => {
  if (!src) return null;
  try {
    return new URL(src, pageUrl).toString();
  } catch {
    return null;
  }
};

const extractImages = ($, pageUrl) => {
  const gallerySelectors = [
    '.woocommerce-product-gallery__image img',
    '.singleproduct-checkout-gallery img', // blesskin.in custom theme
    '.ciyashop-product-gallery__image img', // CiYaShop theme (e.g. rnslarsonscricket.com)
  ];
  const $gallery = gallerySelectors.map((sel) => $(sel)).find(($el) => $el.length > 0) ?? $();

  const urls = $gallery
    .map((_, el) => {
      const $el = $(el);
      return absoluteUrl($el.attr('data-large_image') || $el.attr('src'), pageUrl);
    })
    .get()
    .filter((url) => url !== null);

  return [...new Set(urls)];
};

const extractSku = ($) => {
  const sku = textOf($('.sku').first());
  return sku && sku.toLowerCase() !== 'n/a' ? sku : null;
};

// WooCommerce only prints a real number here when the store owner turns on
// "display stock quantity" — most don't. When it's off, the text is just
// "In Stock" and there is no number to extract; stockQuantity stays null.
const STOCK_QUANTITY_PATTERN = /(\d+)\s*(?:in stock|left|available)/i;

const extractAvailability = ($) => {
  // Core WooCommerce wraps this in p.stock; some custom themes (e.g. blesskin.in)
  // just apply .in-stock/.out-of-stock directly to a span with no .stock wrapper.
  const el = $('.stock, .in-stock, .out-of-stock').first();
  const text = textOf(el);
  if (!text) return { availability: null, stockQuantity: null, isOutOfStock: null };

  const match = text.match(STOCK_QUANTITY_PATTERN);
  return {
    availability: text,
    stockQuantity: match ? Number.parseInt(match[1], 10) : null,
    isOutOfStock: el.hasClass('out-of-stock') || /out of stock/i.test(text),
  };
};

const extractList = ($, selector) =>
  $(selector).map((_, el) => collapseWhitespace($(el).text())).get().filter(Boolean);

/** Parses a single WooCommerce product page — generic across themes. */
export function parseWooCommerceProductHtml(html, pageUrl, { containerClasses = [], quick = false } = {}) {
  const $ = cheerio.load(html);

  // Falls back to any bare <h1> when a theme doesn't apply the usual
  // WooCommerce title classes (seen on a WPBakery/CiYaShop-built theme,
  // whose product <h1> carries no class at all: <h1 class="">G 999</h1>).
  // A product page normally has exactly one <h1> — its title — so this is
  // safe as a last resort, tried only after the classed selectors miss.
  const name = textOf($('h1.product_title, h1.entry-title, h1.singleproduct-product-title').first())
    || textOf($('h1').first());
  if (!name) throw new Error(`No product title found — page layout not recognised: ${pageUrl}`);

  const $priceScope = $('.summary p.price, .singleproduct-product-price').first();
  const pricing = parsePrice($, $priceScope.length ? $priceScope : $('p.price').first());

  const $descScope = $('#tab-description, .woocommerce-Tabs-panel--description, .singleproduct-full-description, .woocommerce_product_description').first();

  return {
    platform: 'wordpress',
    productId: $('button[name="add-to-cart"]').first().attr('value')
      || $('[data-product_id]').first().attr('data-product_id')
      || null,
    name,
    url: pageUrl,
    slug: pageUrl.replace(/\/$/, '').split('/').pop(),
    shortDescription: textOf($('.woocommerce-product-details__short-description, .singleproduct-product-subtitle')),
    descriptionHtml: $descScope.html()?.trim() ?? '',
    currency: 'INR',
    price: pricing.price,
    compareAtPrice: pricing.compareAtPrice,
    sku: extractSku($),
    ...extractAvailability($),
    categories: extractList($, 'span.posted_in a, .singleproduct-product-category a'),
    tags: extractList($, 'span.tagged_as a, .singleproduct-tags span'),
    images: extractImages($, pageUrl),
    // Quick mode skips the custom-field and video scan.
    videos: quick ? [] : extractVideoUrls($, PRODUCT_SCOPE_SELECTORS),
    customFields: quick ? [] : extractCustomFields($, { autoScopeSelectors: PRODUCT_SCOPE_SELECTORS, containerClasses }),
    scrapedAt: new Date().toISOString(),
  };
}

export async function scrapeWooCommerceProduct(url, options = {}) {
  const html = await fetchHtml(url, { insecure: options.insecure });
  return parseWooCommerceProductHtml(html, url, options);
}


// ---------- Quick mode: WooCommerce's public Store API (100 full products per request) ----------

const STORE_API_PAGE = 100;

const decodeEntities = (text) => cheerio.load(`<i>${text ?? ''}</i>`)('i').text().trim();
const minorUnits = (value, unit) => {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n / 10 ** (Number(unit) || 0) : null;
};

function storeApiProductToProduct(p) {
  const prices = p.prices ?? {};
  const price = minorUnits(prices.price, prices.currency_minor_unit);
  const regular = minorUnits(prices.regular_price, prices.currency_minor_unit);
  return {
    platform: 'wordpress',
    productId: String(p.id),
    name: decodeEntities(p.name),
    url: p.permalink,
    slug: p.slug,
    shortDescription: decodeEntities(p.short_description),
    descriptionHtml: p.description ?? '',
    currency: prices.currency_code ?? null,
    price,
    compareAtPrice: regular != null && price != null && regular > price ? regular : null,
    sku: p.sku || null,
    availability: p.is_in_stock === false ? 'Out of Stock' : 'In Stock',
    isOutOfStock: p.is_in_stock === false,
    stockQuantity: p.low_stock_remaining ?? null,
    categories: (p.categories ?? []).map((c) => decodeEntities(c.name)),
    tags: (p.tags ?? []).map((t) => decodeEntities(t.name)),
    images: (p.images ?? []).map((img) => img.src),
    videos: [],
    customFields: [],
    scrapedAt: new Date().toISOString(),
  };
}

/**
 * Whole products from the public WooCommerce Store API, 100 per request — no per-product page load.
 * Returns null when the site doesn't expose it (or the category can't be resolved), so the caller
 * can fall back to the normal page-by-page scrape. `categorySlug: null` means the whole store.
 */
export async function fetchProductsViaStoreApi(origin, { categorySlug = null, insecure = false } = {}, onProgress) {
  const base = `${origin}/wp-json/wc/store/v1`;
  let categoryParam = '';
  try {
    if (categorySlug) {
      const categories = await fetchJson(`${base}/products/categories?slug=${encodeURIComponent(categorySlug)}`, { insecure });
      if (!Array.isArray(categories) || categories.length === 0) return null;
      categoryParam = `&category=${categories[0].id}`;
    }

    const products = [];
    for (let page = 1; ; page += 1) {
      const batch = await fetchJson(`${base}/products?per_page=${STORE_API_PAGE}&page=${page}${categoryParam}`, { insecure });
      if (!Array.isArray(batch)) return null;
      products.push(...batch.map(storeApiProductToProduct));
      onProgress?.(products.length);
      if (batch.length < STORE_API_PAGE) break;
      await sleep(REQUEST_GAP_MS);
    }
    return products;
  } catch {
    return null;
  }
}


/**
 * Looks products up by SKU through WooCommerce's public Store API (`?sku=A,B,C`). Returns null if the
 * site doesn't expose that API, so the caller can say so instead of guessing.
 */
export async function fetchProductsBySkus(origin, skus, { insecure = false } = {}) {
  const CHUNK = 40;
  const found = [];
  try {
    for (let i = 0; i < skus.length; i += CHUNK) {
      const chunk = skus.slice(i, i + CHUNK);
      const batch = await fetchJson(`${origin}/wp-json/wc/store/v1/products?sku=${encodeURIComponent(chunk.join(','))}&per_page=100`, { insecure });
      if (!Array.isArray(batch)) return null;
      found.push(...batch.map(storeApiProductToProduct));
      if (i + CHUNK < skus.length) await sleep(REQUEST_GAP_MS);
    }
    return found;
  } catch {
    return null;
  }
}
