/**
 * Checks a job's photos for measurement lines. Answers are remembered per image address, so a second look is instant.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { fetchImageBuffer, runWithConcurrency } from './mediaExport.js';
import { ANALYSIS_SIZE, hasRulerLines } from './sizeLines.js';
import { hasSizeText } from './sizeText.js';

const CACHE_DIR = path.join(process.cwd(), 'output', 'size-photos');
/** Raise this when the detector changes, so old answers are thrown away. */
const DETECTOR_VERSION = 1;
const CONCURRENCY = 24; // most of the time is spent waiting on the image host
const fileFor = (jobId) => path.join(CACHE_DIR, `${jobId}.json`);

async function readCache(jobId) {
  try {
    const data = JSON.parse(await readFile(fileFor(jobId), 'utf8'));
    return data.version === DETECTOR_VERSION ? data.photos ?? {} : {};
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(`Could not read the size-photo results for ${jobId}:`, error.message);
    return {};
  }
}

async function writeCache(jobId, photos) {
  await mkdir(CACHE_DIR, { recursive: true });
  const tmp = `${fileFor(jobId)}.tmp`;
  await writeFile(tmp, JSON.stringify({ version: DETECTOR_VERSION, photos }), 'utf8');
  await rename(tmp, fileFor(jobId));
}

/** Shopify can send a small copy, which is all the detector needs. */
export function analysisUrl(src) {
  try {
    const url = new URL(src);
    if (url.hostname === 'cdn.shopify.com' || url.pathname.includes('/cdn/shop/')) url.searchParams.set('width', String(ANALYSIS_SIZE));
    return url.href;
  } catch {
    return src;
  }
}

/** Ruler lines first (quick); photos without them are read for a printed measurement. */
export async function isSizeImage(buffer) {
  const photo = await sharp(buffer)
    .flatten({ background: '#fff' })
    .resize(ANALYSIS_SIZE, ANALYSIS_SIZE, { fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb')
    .png({ compressionLevel: 1 })
    .toBuffer();
  const { data, info } = await sharp(photo).raw().toBuffer({ resolveWithObject: true });
  return hasRulerLines(data, info.width, info.height) || hasSizeText(photo);
}

/** `items` is [{ key, images }]. Returns { found: { key: siteIndexes }, failed }. Failed photos are tried again next time. */
export async function scanProducts(jobId, items) {
  const cache = await readCache(jobId);
  const waiting = [...new Set(items.flatMap((item) => item.images))].filter((src) => !Object.hasOwn(cache, src));
  const fresh = {};
  let failed = 0;
  await runWithConcurrency(waiting, CONCURRENCY, async (src) => {
    try {
      fresh[src] = (await isSizeImage(await fetchImageBuffer(analysisUrl(src)))) ? 1 : 0;
    } catch {
      failed += 1;
    }
  });
  const photos = { ...cache, ...fresh };
  if (Object.keys(fresh).length > 0) await writeCache(jobId, photos);
  const found = Object.fromEntries(items.map((item) => [item.key, item.images.flatMap((src, index) => (photos[src] ? [index] : []))]));
  return { found, failed };
}

/** The products of `arrangementRows` that have the asked-for keys. */
export const productsForScan = (rows, keys) => {
  const wanted = new Set(keys);
  return rows.filter((row) => wanted.has(row.key)).map((row) => ({ key: row.key, images: row.images }));
};

export const deleteSizeScan = (jobId) => rm(fileFor(jobId), { force: true });
export const deleteAllSizeScans = () => rm(CACHE_DIR, { recursive: true, force: true });
