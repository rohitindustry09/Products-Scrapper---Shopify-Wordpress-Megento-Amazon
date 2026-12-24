/**
 * The photo order a user arranged for a job. Saved beside the jobs (never inside the job file, which is polled and
 * listed), keyed by product, as the image URLs in their chosen order.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { imagesForExport } from './mediaExport.js';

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

/** Saved URL order -> site indexes. Unknown URLs are dropped and new images keep their site order at the end. */
export function indexesFromUrls(images, urls) {
  const position = new Map(images.map((url, index) => [url, index]));
  const order = [];
  const used = new Set();
  for (const url of urls ?? []) {
    const index = position.get(url);
    if (index === undefined || used.has(index)) continue;
    used.add(index);
    order.push(index);
  }
  images.forEach((_, index) => { if (!used.has(index)) order.push(index); });
  return order;
}

const isSiteOrder = (order) => order.every((value, index) => value === index);

const isPermutation = (order, length) =>
  Array.isArray(order) && order.length === length && new Set(order).size === length
  && order.every((value) => Number.isInteger(value) && value >= 0 && value < length);

/** Client order ({ key: siteIndexes }) -> what is saved ({ key: urls }), or { error }. Rows left as on the site are skipped. */
export function orderToUrls(products, order) {
  if (!order || typeof order !== 'object' || Array.isArray(order)) return { error: 'order must be an object.' };
  const keys = productKeys(products);
  const rows = {};
  for (const [index, product] of products.entries()) {
    if (!Object.hasOwn(order, keys[index])) continue;
    const images = imagesForExport(product);
    const chosen = order[keys[index]];
    if (!isPermutation(chosen, images.length)) return { error: `The saved order for "${product.name}" does not match its photos. Reload the page.` };
    if (!isSiteOrder(chosen)) rows[keys[index]] = chosen.map((i) => images[i]);
  }
  return { rows };
}

/** Copies of the products with their images in the saved order. */
export function applyArrangement(products, rows) {
  const keys = productKeys(products);
  return products.map((product, index) => {
    const images = imagesForExport(product);
    return { ...product, images: indexesFromUrls(images, rows[keys[index]]).map((i) => images[i]) };
  });
}

/** The data the arrange page draws: every product that has photos, in site order, plus any saved order. */
export function arrangementRows(products, saved) {
  const keys = productKeys(products);
  return products.flatMap((product, index) => {
    const images = imagesForExport(product);
    if (images.length === 0) return [];
    const order = saved[keys[index]] ? indexesFromUrls(images, saved[keys[index]]) : null;
    return [{
      key: keys[index], name: product.name ?? '', sku: product.sku ?? '', url: product.url ?? '', images,
      order: order && !isSiteOrder(order) ? order : null,
    }];
  });
}

export async function readArrangement(jobId) {
  try {
    const data = JSON.parse(await readFile(fileFor(jobId), 'utf8'));
    return { rows: data.rows ?? {}, savedAt: data.savedAt ?? null };
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(`Could not read the saved photo order for ${jobId}:`, error.message);
    return { rows: {}, savedAt: null };
  }
}

/** Written via tmp+rename so a crash mid-save never leaves a half-written file. */
export async function writeArrangement(jobId, rows) {
  await mkdir(ARRANGEMENTS_DIR, { recursive: true });
  const savedAt = new Date().toISOString();
  const tmp = `${fileFor(jobId)}.tmp`;
  await writeFile(tmp, JSON.stringify({ savedAt, rows }), 'utf8');
  await rename(tmp, fileFor(jobId));
  return savedAt;
}

export const deleteArrangement = (jobId) => rm(fileFor(jobId), { force: true });
export const deleteAllArrangements = () => rm(ARRANGEMENTS_DIR, { recursive: true, force: true });
