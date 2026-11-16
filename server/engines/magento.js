import * as cheerio from 'cheerio';
import { fetchHtml, sleep } from '../lib/http.js';
import { extractCustomFields, extractVideoUrls } from './customFields.js';

const PAGE_SIZE = 50; // Magento's GraphQL products query commonly caps around here per request.
const REQUEST_GAP_MS = 200;
const MAX_PAGES = 400;

/** Product page content wrapper — used only when containerClasses need a live page fetch. */
const PRODUCT_SCOPE_SELECTORS = ['.product-info-main', '.product.info.detailed', 'main'];

export function resolveOrigin(input) {
  const withProtocol = /^https?:\/\//i.test(input) ? input : `https://${input}`;
  return new URL(withProtocol).origin;
}

const graphqlEndpoint = (origin) => `${origin}/graphql`;

async function graphqlRequest(origin, query) {
  const response = await fetch(graphqlEndpoint(origin), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  if (!response.ok) throw new Error(`Magento GraphQL returned HTTP ${response.status}`);
  return response.json();
}

/**
 * Confirms this is a Magento store using only its public, unauthenticated
 * /graphql endpoint — the same endpoint the storefront's own frontend
 * uses to render pages, no admin token involved.
 */
export async function probeIsMagento(origin) {
  try {
    const payload = await graphqlRequest(origin, '{ products(filter: {}, pageSize: 1) { total_count } }');
    return typeof payload?.data?.products?.total_count === 'number';
  } catch {
    return false;
  }
}

/** Extracts a category's url_path from a full category page URL (e.g. ".../gear/cricket-bats.html" -> "gear/cricket-bats"). */
export function parseCategoryPath(inputUrl, origin) {
  const url = new URL(inputUrl.startsWith('http') ? inputUrl : `${origin}/${inputUrl}`);
  const path = url.pathname.replace(/^\/+|\/+$/g, '').replace(/\.html?$/i, '');
  return path || null;
}

// Not every Magento install's GraphQL schema exposes the same stock fields —
// depends on installed modules/version. Rather than assume, this asks the
// schema directly (a cheap "does this field exist" probe, not an auth
// bypass) and only requests fields that actually exist, so other stores
// that DO publish stock data get it automatically.
async function probeStockFields(origin) {
  const candidates = [
    { field: 'stock_status', query: '{ products(pageSize: 1) { items { stock_status } } }' },
    { field: 'only_x_left_in_stock', query: '{ products(pageSize: 1) { items { ... on PhysicalProductInterface { only_x_left_in_stock } } } }' },
  ];

  const supported = {};
  for (const { field, query } of candidates) {
    const payload = await graphqlRequest(origin, query).catch(() => ({ errors: [{ message: 'request failed' }] }));
    supported[field] = !payload.errors?.length;
  }
  return supported;
}

function buildProductsQuery({ filterClause, cursor, stockFields }) {
  const stockSelection = [
    stockFields.stock_status ? 'stock_status' : null,
    stockFields.only_x_left_in_stock ? '... on PhysicalProductInterface { only_x_left_in_stock }' : null,
  ].filter(Boolean).join('\n');

  return `{
    products(${filterClause}, pageSize: ${PAGE_SIZE}, currentPage: ${cursor}) {
      total_count
      page_info { current_page total_pages }
      items {
        id
        name
        sku
        url_key
        url_suffix
        description { html }
        short_description { html }
        price_range {
          minimum_price {
            regular_price { value currency }
            final_price { value }
          }
        }
        image { url }
        media_gallery { url }
        categories { name url_path }
        ${stockSelection}
        ... on ConfigurableProduct {
          variants {
            product {
              image { url }
              media_gallery { url }
            }
          }
        }
      }
    }
  }`;
}

async function paginateProducts(origin, filterClause, stockFields, onProgress) {
  const products = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const payload = await graphqlRequest(origin, buildProductsQuery({ filterClause, cursor: page, stockFields }));
    if (payload.errors?.length) throw new Error(payload.errors[0].message);

    const batch = payload.data.products.items ?? [];
    products.push(...batch);
    onProgress?.(products.length);

    const { current_page, total_pages } = payload.data.products.page_info;
    if (current_page >= total_pages || batch.length === 0) break;
    await sleep(REQUEST_GAP_MS);
  }
  return products;
}

/** Every product in the whole store. */
export function fetchAllStoreProducts(origin, stockFields, onProgress) {
  return paginateProducts(origin, 'filter: {}', stockFields, onProgress);
}

/** Every product in one category (from a category page URL). */
export function fetchCategoryProducts(origin, categoryPath, stockFields, onProgress) {
  const escapedPath = categoryPath.replace(/"/g, '\\"');
  const filterClause = `filter: {category_url_path: {eq: "${escapedPath}"}}`;
  return paginateProducts(origin, filterClause, stockFields, onProgress);
}

export { probeStockFields };

const stripHtml = (html) => (html ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// GraphQL's image/media_gallery URLs point at a specific pre-resized cache
// variant (".../product/cache/<hash>/e/x/file.jpg"). When a store hasn't
// "warmed" that particular size for a given image — confirmed live on
// dsc-cricket.com, where every affected product resolved to the exact same
// 3.6KB placeholder under one shared cache hash — Magento's image server
// silently serves its branded "no image" placeholder instead of erroring,
// so there's no failed request to catch. The un-cached original at
// ".../product/e/x/file.jpg" is always present (Magento never deletes it;
// it's the source every cache variant is generated from), so stripping the
// cache segment reliably gets the real photo regardless of which sizes
// happen to be warmed.
const toOriginalImageUrl = (url) => url?.replace(/\/cache\/[a-f0-9]+\//, '/') ?? null;

/**
 * Configurable products (color/size variants) put their real photos on each
 * CHILD variant, not the parent — querying only the parent's image/
 * media_gallery returns just whichever one variant Magento's resolver
 * happens to pick as "the" gallery, which is why counts drifted product to
 * product (a merchant with 4 Black + 4 White photos might resolve to only
 * one color's 4 at the parent level). This collects images from the parent
 * AND every variant, so nothing a shopper could see across any color/size
 * option is missing — verified live on dsc-cricket.com's configurable
 * "Exo Bat Grip" (parent alone: 4 images; parent + both variants: 8).
 */
function collectAllImageUrls(raw) {
  const parentUrls = [raw.image?.url, ...(raw.media_gallery ?? []).map((m) => m.url)];
  const variantUrls = (raw.variants ?? []).flatMap(({ product }) => [
    product?.image?.url,
    ...(product?.media_gallery ?? []).map((m) => m.url),
  ]);
  return [...parentUrls, ...variantUrls]
    .map(toOriginalImageUrl)
    .filter(Boolean)
    .filter((v, i, a) => a.indexOf(v) === i);
}

/**
 * Normalizes a raw Magento GraphQL product into our common shape. Custom
 * fields are read from the description HTML we already have (no extra
 * request) unless containerClasses are given, in which case the live
 * product page is fetched once to scan those specific blocks too.
 */
export async function assembleMagentoProduct(raw, origin, { containerClasses = [], quick = false } = {}) {
  const productUrl = `${origin}/${raw.url_key}${raw.url_suffix || '.html'}`;
  const regularPrice = raw.price_range?.minimum_price?.regular_price?.value ?? null;
  const finalPrice = raw.price_range?.minimum_price?.final_price?.value ?? null;

  const descriptionHtml = raw.description?.html ?? '';
  const $desc = cheerio.load(`<div id="__root">${descriptionHtml}${raw.short_description?.html ?? ''}</div>`);

  let customFields = quick ? [] : extractCustomFields($desc, { autoScopeSelectors: ['#__root'], containerClasses });
  let videos = quick ? [] : extractVideoUrls($desc, ['#__root']);

  if (!quick && containerClasses.length > 0) {
    // The requested container class might live on the rendered page, not in
    // the GraphQL-supplied description — worth one extra fetch to check.
    const html = await fetchHtml(productUrl).catch(() => null);
    if (html) {
      const $page = cheerio.load(html);
      const pageFields = extractCustomFields($page, { autoScopeSelectors: PRODUCT_SCOPE_SELECTORS, containerClasses });
      const seen = new Set(customFields.map((f) => f.label.toLowerCase()));
      customFields = [...customFields, ...pageFields.filter((f) => !seen.has(f.label.toLowerCase()))];
      videos = [...new Set([...videos, ...extractVideoUrls($page, PRODUCT_SCOPE_SELECTORS)])];
    }
  }

  const stockStatus = raw.stock_status ?? null; // 'IN_STOCK' | 'OUT_OF_STOCK' | null (field not supported by this store's schema)

  return {
    platform: 'magento',
    productId: String(raw.id),
    name: raw.name,
    url: productUrl,
    sku: raw.sku || null,
    descriptionHtml,
    shortDescription: stripHtml(raw.short_description?.html),
    currency: raw.price_range?.minimum_price?.regular_price?.currency ?? null,
    price: finalPrice,
    compareAtPrice: regularPrice && finalPrice && regularPrice > finalPrice ? regularPrice : null,
    availability: stockStatus === 'OUT_OF_STOCK' ? 'Out of Stock' : (stockStatus === 'IN_STOCK' ? 'In Stock' : null),
    isOutOfStock: stockStatus === 'OUT_OF_STOCK' ? true : (stockStatus === 'IN_STOCK' ? false : null),
    stockQuantity: raw.only_x_left_in_stock ?? null,
    categories: (raw.categories ?? []).map((c) => c.name),
    images: collectAllImageUrls(raw),
    videos,
    customFields,
    scrapedAt: new Date().toISOString(),
  };
}


/** Only the products whose SKU is in the list (exact match, as the store stores it). */
export function fetchProductsBySkus(origin, skus, stockFields, onProgress) {
  const list = skus.map((sku) => `"${String(sku).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(', ');
  return paginateProducts(origin, `filter: {sku: {in: [${list}]}}`, stockFields, onProgress);
}


/** Only the products whose url_key (the last part of the product link, without ".html") is in the list. */
export function fetchProductsByUrlKeys(origin, urlKeys, stockFields, onProgress) {
  const list = urlKeys.map((key) => `"${String(key).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(', ');
  return paginateProducts(origin, `filter: {url_key: {in: [${list}]}}`, stockFields, onProgress);
}
