/**
 * A whole Shopify store read by the browser extension (its raw /products.json entries), for when the store refuses
 * this server but not the person's browser. Products are built by the same code the scraper uses.
 */
import { buildShopifyProduct } from './engines/shopify.js';
import { createJob } from './store.js';

export const MAX_STORE_PRODUCTS = 20_000;

const HANDLE = /^[^/\\?#\s]{1,255}$/;
const isWebUrl = (value) => typeof value === 'string' && /^https?:\/\//i.test(value);
const isUsable = (entry) => Boolean(entry) && typeof entry.title === 'string' && entry.title.trim() !== ''
  && typeof entry.handle === 'string' && HANDLE.test(entry.handle) && !entry.handle.startsWith('.');

export function createShopifyImportJob({ pageUrl, products }) {
  const { origin, protocol } = new URL(pageUrl);
  if (protocol !== 'http:' && protocol !== 'https:') throw new Error('Not a web address.');

  const clean = products.slice(0, MAX_STORE_PRODUCTS).filter(isUsable).map((entry) => buildShopifyProduct(origin, {
    ...entry,
    // The server downloads these later, so only web addresses may get through.
    images: (Array.isArray(entry.images) ? entry.images : []).filter((image) => isWebUrl(image?.src)),
    variants: Array.isArray(entry.variants) ? entry.variants : [],
  }));
  const failed = products.length - clean.length;

  const job = createJob({ platform: 'shopify', mode: 'import', inputUrl: origin });
  job.products = clean;
  job.scrapedCount = clean.length;
  job.totalDiscovered = products.length;
  job.failedCount = failed;
  job.status = 'done';
  job.finishedAt = new Date().toISOString();
  job.statusMessage = `Done — ${clean.length} products read in the browser${failed ? `, ${failed} unreadable` : ''}.`;
  return job;
}
