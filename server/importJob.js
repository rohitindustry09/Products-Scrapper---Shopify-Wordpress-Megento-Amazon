import { createJob } from './store.js';

/**
 * "Import" jobs: products the browser extension already read straight from a website (any site, not just
 * Shopify/WooCommerce/Magento/Amazon). The server never fetches anything for these; it validates the data,
 * stores it as a finished job, and the usual views and exports (CSV, Shopify import, media ZIP) work on it.
 */

export const MAX_IMPORTED_PRODUCTS = 1000;
const MAX_IMAGES = 60;

const text = (value, max) => (value == null ? '' : String(value)).slice(0, max);
const nullableText = (value, max) => {
  const t = text(value, max).trim();
  return t || null;
};
/** 1299.5, "1,299.50", "1.299,50" and "$ 1 299" all read as a number; anything else is null. */
const number = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  let t = String(value ?? '').replace(/[^\d.,]/g, '');
  if (!t) return null;
  const dot = t.lastIndexOf('.');
  const comma = t.lastIndexOf(',');
  if (dot >= 0 && comma >= 0) t = comma > dot ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else if (comma >= 0) t = /,\d{1,2}$/.test(t) ? t.replace(',', '.') : t.replace(/,/g, '');
  const n = Number.parseFloat(t);
  return Number.isFinite(n) ? n : null;
};
const httpUrl = (value) => {
  try {
    const url = new URL(String(value));
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};
const stringList = (value, max, each = 200) =>
  (Array.isArray(value) ? value : []).map((v) => text(v, each).trim()).filter(Boolean).slice(0, max);

/** One product from the extension -> the exact shape the rest of the app expects. Returns null if unusable. */
export function normalizeImportedProduct(raw, fallbackUrl) {
  if (!raw || typeof raw !== 'object') return null;
  const name = text(raw.name, 500).trim();
  if (!name) return null;

  const url = httpUrl(raw.url) ?? httpUrl(fallbackUrl);
  const price = number(raw.price);
  const compareAtPrice = number(raw.compareAtPrice);
  const isOutOfStock = typeof raw.isOutOfStock === 'boolean' ? raw.isOutOfStock : null;

  return {
    platform: 'generic',
    productId: text(raw.productId || url || name, 300),
    name,
    url,
    slug: text(raw.slug, 200),
    sku: nullableText(raw.sku, 100),
    vendor: nullableText(raw.vendor, 200),
    descriptionHtml: text(raw.descriptionHtml, 200_000),
    shortDescription: text(raw.shortDescription, 500),
    currency: nullableText(raw.currency, 8),
    price,
    compareAtPrice: compareAtPrice != null && price != null && compareAtPrice > price ? compareAtPrice : null,
    availability: nullableText(raw.availability, 40),
    isOutOfStock,
    stockQuantity: null,
    categories: stringList(raw.categories, 10),
    tags: stringList(raw.tags, 30),
    images: [...new Set((Array.isArray(raw.images) ? raw.images : []).map(httpUrl).filter(Boolean))].slice(0, MAX_IMAGES),
    videos: [],
    customFields: (Array.isArray(raw.customFields) ? raw.customFields : [])
      .map((f) => ({ label: text(f && f.label, 60).trim(), value: text(f && f.value, 400).trim() }))
      .filter((f) => f.label && f.value)
      .slice(0, 40),
    scrapedAt: new Date().toISOString(),
  };
}

/** Builds the finished job. The caller persists it (store.persistJob). */
export function createImportJob({ pageUrl, products, unreadable = 0 }) {
  const origin = new URL(httpUrl(pageUrl)).origin;
  const clean = products.slice(0, MAX_IMPORTED_PRODUCTS).map((p) => normalizeImportedProduct(p, pageUrl)).filter(Boolean);
  const dropped = Math.min(products.length, MAX_IMPORTED_PRODUCTS) - clean.length;
  const failed = Math.max(0, Number(unreadable) || 0) + dropped;

  const job = createJob({ platform: 'generic', mode: 'import', inputUrl: origin });
  job.products = clean;
  job.scrapedCount = clean.length;
  job.totalDiscovered = clean.length + failed;
  job.failedCount = failed;
  job.status = 'done';
  job.finishedAt = new Date().toISOString();
  job.statusMessage = `Done — ${clean.length} products read in the browser${failed ? `, ${failed} unreadable` : ''}.`;
  return job;
}
