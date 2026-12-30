/**
 * The photo order a user arranged for a job. Saved beside the jobs (never inside the job file, which is polled and
 * listed), keyed by product, as the image URLs in their chosen order.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { imagesForExport } from './mediaExport.js';
import { isUploadOf, uploadPath } from './uploads.js';

const ARRANGEMENTS_DIR = path.join(process.cwd(), 'output', 'arrangements');
const fileFor = (jobId) => path.join(ARRANGEMENTS_DIR, `${jobId}.json`);

/** A stable id per product that survives other products being removed. Identical products get -2, -3 ... */
export function productKeys(products) {
  const seen = new Map();
  return products.map((product) => {
    const identity = JSON.stringify([product.url ?? '', product.sku ?? '', product.productId ?? '', product.name ?? '']);
    const hash = createHash('sha1').update(identity).digest('hex').slice(0, 16);
    const count = (seen.get(hash) ?? 0) + 1;
    seen.set(hash, count);
    return count === 1 ? hash : `${hash}-${count}`;
  });
}

/**
 * Saved URL order -> indexes into `images` (the site's photos followed by any added ones). Deleted photos stay out;
 * unknown URLs are dropped; photos the site gained since the save go at the end.
 */
export function indexesFromUrls(images, urls, removed = []) {
  const position = new Map(images.map((url, index) => [url, index]));
  const order = [];
  const used = new Set();
  for (const url of urls ?? []) {
    const index = position.get(url);
    if (index === undefined || used.has(index)) continue;
    used.add(index);
    order.push(index);
  }
  const gone = new Set(removed);
  images.forEach((url, index) => { if (!used.has(index) && !gone.has(url)) order.push(index); });
  return order;
}

const isSiteOrder = (order, siteCount) => order.length === siteCount && order.every((value, index) => value === index);

/** A row is a list of site indexes and added-photo URLs, each at most once. Site photos may be left out (deleted). */
const isRow = (row, siteCount, jobId) =>
  Array.isArray(row) && new Set(row).size === row.length
  && row.every((value) => (Number.isInteger(value) ? value >= 0 && value < siteCount : isUploadOf(value, jobId)));

/**
 * What the page sends ({ key: row }) -> what is saved ({ rows: { key: urls }, removed: { key: urls } }), or
 * { error }. Rows left exactly as on the site are skipped.
 */
export function orderToUrls(products, order, jobId) {
  if (!order || typeof order !== 'object' || Array.isArray(order)) return { error: 'order must be an object.' };
  const keys = productKeys(products);
  const rows = {};
  const removed = {};
  for (const [index, product] of products.entries()) {
    const key = keys[index];
    if (!Object.hasOwn(order, key)) continue;
    const images = imagesForExport(product);
    const chosen = order[key];
    if (!isRow(chosen, images.length, jobId)) return { error: `The saved order for "${product.name}" does not match its photos. Reload the page.` };
    if (isSiteOrder(chosen, images.length)) continue;
    rows[key] = chosen.map((value) => (Number.isInteger(value) ? images[value] : value));
    const kept = new Set(rows[key]);
    const gone = images.filter((url) => !kept.has(url));
    if (gone.length > 0) removed[key] = gone;
  }
  return { rows, removed };
}

/** One product's photos (site's, then added) and the indexes to show, in order. */
function arrangedRow(product, key, saved) {
  const site = imagesForExport(product);
  const wanted = saved.rows?.[key];
  if (!wanted) return { images: site, siteCount: site.length, order: null };
  const added = [...new Set(wanted.filter((url) => uploadPath(url)))];
  const images = [...site, ...added];
  const order = indexesFromUrls(images, wanted, saved.removed?.[key]);
  return { images, siteCount: site.length, order: isSiteOrder(order, site.length) ? null : order };
}

/** Copies of the products with their photos as arranged: reordered, without deleted ones, with added ones. */
export function applyArrangement(products, saved) {
  const keys = productKeys(products);
  return products.map((product, index) => {
    const { images, order } = arrangedRow(product, keys[index], saved);
    return { ...product, images: order ? order.map((i) => images[i]) : images };
  });
}

/** The data the arrange page draws: every product that has photos, plus any saved order. */
export function arrangementRows(products, saved) {
  const keys = productKeys(products);
  return products.flatMap((product, index) => {
    const row = arrangedRow(product, keys[index], saved);
    if (row.images.length === 0) return [];
    return [{ key: keys[index], name: product.name ?? '', sku: product.sku ?? '', url: product.url ?? '', ...row }];
  });
}

export async function readArrangement(jobId) {
  try {
    const data = JSON.parse(await readFile(fileFor(jobId), 'utf8'));
    return { rows: data.rows ?? {}, removed: data.removed ?? {}, savedAt: data.savedAt ?? null };
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(`Could not read the saved photo order for ${jobId}:`, error.message);
    return { rows: {}, removed: {}, savedAt: null };
  }
}

/** Written via tmp+rename so a crash mid-save never leaves a half-written file. */
export async function writeArrangement(jobId, { rows, removed }) {
  await mkdir(ARRANGEMENTS_DIR, { recursive: true });
  const savedAt = new Date().toISOString();
  const tmp = `${fileFor(jobId)}.tmp`;
  await writeFile(tmp, JSON.stringify({ savedAt, rows, removed }), 'utf8');
  await rename(tmp, fileFor(jobId));
  return savedAt;
}

export const deleteArrangement = (jobId) => rm(fileFor(jobId), { force: true });
export const deleteAllArrangements = () => rm(ARRANGEMENTS_DIR, { recursive: true, force: true });
