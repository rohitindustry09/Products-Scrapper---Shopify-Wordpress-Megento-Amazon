import archiver from 'archiver';
import { readFile } from 'node:fs/promises';
import { uploadPath } from './uploads.js';
import { convertImage, needsProcessing, applyRenamePattern, NO_CONVERSION } from './imageConvert.js';

const IMAGE_CONCURRENCY = 24;
// Decoding and re-encoding large photos is CPU- and memory-heavy, so converted exports run fewer at a time.
const CONVERT_CONCURRENCY = 6;
const IMAGE_FETCH_TIMEOUT_MS = 20_000;

// Job IDs with a media export currently streaming. Two overlapping exports
// for the same job (e.g. a stalled/abandoned download followed by a retry)
// would double every image fetch's concurrency and bandwidth at once —
// observed directly during testing as a real resource spike. Guarded here
// rather than left to the client to avoid duplicate requests.
const activeExports = new Set();

export function isMediaExportInProgress(jobId) {
  return activeExports.has(jobId);
}

/** "https://bhunes.com/collections/x" -> "bhunes.com" — used as the ZIP's top-level folder. */
function deriveSiteFolder(job) {
  try {
    return new URL(job.inputUrl).hostname.replace(/^www\./, '');
  } catch {
    return 'store';
  }
}

/** Filesystem-unsafe characters replaced; falls back through productId/handle/slug/name if SKU is missing. */
function deriveSkuFolder(product, index) {
  const raw = product.sku || product.productId || product.handle || product.slug || product.name || `product-${index + 1}`;
  const cleaned = String(raw).trim().replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').slice(0, 100);
  return cleaned || `product-${index + 1}`;
}

const EXTENSION_FROM_URL = /\.(jpe?g|png|gif|webp|avif|bmp|svg)(?:$|\?)/i;

/** The image's own extension from its URL (no dot), falling back to "jpg". */
function sourceExtension(imageUrl) {
  try {
    const match = new URL(imageUrl, 'http://local').pathname.match(EXTENSION_FROM_URL);
    if (match) return match[1].toLowerCase();
  } catch {
    // keep jpg
  }
  return 'jpg';
}

export async function fetchImageBuffer(url) {
  const local = uploadPath(url); // a photo the user added: read it from disk
  if (local) return readFile(local);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

/** Runs `worker` over `items` with bounded concurrency, ignoring order of completion. */
export async function runWithConcurrency(items, limit, worker) {
  let cursor = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index], index);
    }
  });
  await Promise.all(lanes);
}

/**
 * Streams a ZIP of every scraped product's images to `res`, one folder per
 * product: `<site-domain>/<SKU-or-fallback>/<image files>`. Downloads run
 * with bounded concurrency rather than all at once; a failed image is
 * skipped (not fatal to the whole export) and recorded in a
 * `_failed-downloads.txt` manifest at the ZIP root so nothing silently
 * vanishes without a trace.
 *
 * @param {object} job - a completed scrape job (job.products from any platform)
 * @param {import('node:stream').Writable} res
 */
/** Every image a product has, in the order it appears on the site (exact duplicates removed). Nothing is skipped. */
export const imagesForExport = (product) => [...new Set(product.images ?? [])];

/** Highest image position across the job's products. The UI uses it to offer 1..N choices. */
export const maxExportPositions = (job) => job.products.reduce((max, p) => Math.max(max, imagesForExport(p).length), 0);

/**
 * "all" (or nothing) -> null (every image). "1,3,5" -> Set {1,3,5}. Anything else -> 'invalid'.
 * Positions are 1-based places in the product's image order, and become the file names.
 */
export function parsePositions(value) {
  const text = String(value ?? 'all').trim().toLowerCase();
  if (text === '' || text === 'all') return null;
  const numbers = text.split(',').map((part) => Number(part.trim()));
  if (numbers.some((n) => !Number.isInteger(n) || n < 1 || n > 1000)) return 'invalid';
  return new Set(numbers);
}

const MAX_TITLE_FOLDER_LENGTH = 80;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** A product title made safe to use as a folder name on Windows, macOS and Linux. */
function titleToFolderName(title) {
  const cleaned = String(title ?? '')
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/[\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TITLE_FOLDER_LENGTH)
    .replace(/[\s.\-]+$/, '');
  return WINDOWS_RESERVED.test(cleaned) ? `${cleaned}_` : cleaned;
}

export function parseFolderMode(value) {
  const mode = String(value ?? 'sku').toLowerCase();
  return mode === 'title' || mode === 'sku' ? mode : 'invalid';
}

/**
 * One folder name per product: its SKU (default) or its title. Two products that would share a
 * name (same title, or same SKU) get " (2)", " (3)" ... so their images never overwrite each other.
 */
function productFolderNames(job, mode, { titleFallback = false } = {}) {
  const used = new Map();
  return job.products.map((product, index) => {
    // titleFallback: a product without a SKU is named by its title rather than by an internal id or address.
    const useTitle = mode === 'title' || (titleFallback && !product.sku);
    const base = (useTitle && titleToFolderName(product.name)) || deriveSkuFolder(product, index);
    const key = base.toLowerCase();
    const count = (used.get(key) ?? 0) + 1;
    used.set(key, count);
    return count === 1 ? base : `${base} (${count})`;
  });
}

/** One download task per selected image: `<site>/<SKU or title>/<position>.<ext>`. */
export function planMediaTasks(job, positions = null, folderMode = 'sku', { flat = false } = {}) {
  // `flat` puts the product folders at the top of the ZIP instead of inside a site folder.
  const prefix = flat ? '' : `${deriveSiteFolder(job)}/`;
  const folders = productFolderNames(job, folderMode, { titleFallback: flat });
  return job.products.flatMap((product, productIndex) => {
    const skuFolder = folders[productIndex];
    return imagesForExport(product)
      .map((imageUrl, index) => ({ imageUrl, position: index + 1, productIndex, product, skuFolder }))
      .filter((image) => positions === null || positions.has(image.position))
      .map((image) => ({
        imageUrl: image.imageUrl,
        dir: `${prefix}${image.skuFolder}`,
        folder: image.skuFolder,
        position: image.position,
        sourceExt: sourceExtension(image.imageUrl),
        productLabel: image.product.sku || image.product.name || `product ${image.productIndex + 1}`,
      }));
  }).map((task, index) => ({ ...task, index: index + 1, entryPath: `${task.dir}/${task.position}.${task.sourceExt}` }));
}

/** Final path inside the ZIP once the output extension is known. A name already used in that folder gets " (2)", " (3)"... */
function finalEntryPath(task, ext, settings, usedPaths) {
  const filename = applyRenamePattern(settings.renamePattern, { name: String(task.position), folder: task.folder, index: task.index, ext });
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const suffix = dot > 0 ? filename.slice(dot) : '';
  let candidate = `${task.dir}/${filename}`;
  for (let copy = 2; usedPaths.has(candidate.toLowerCase()); copy += 1) candidate = `${task.dir}/${stem} (${copy})${suffix}`;
  usedPaths.add(candidate.toLowerCase());
  return candidate;
}

const isJpeg = (buffer) => buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;

export function streamMediaZip(job, res, positions = null, folderMode = 'sku', settings = NO_CONVERSION, { flat = false } = {}) {
  activeExports.add(job.id);
  const releaseExportLock = () => activeExports.delete(job.id);

  const prefix = flat ? '' : `${deriveSiteFolder(job)}/`;
  const archive = archiver('zip', { zlib: { level: 9 } });
  const failures = [];
  let cancelled = false;

  // A client that navigates away or aborts the download mid-stream makes
  // `res` (a writable stream) emit its own 'error' (e.g. ECONNRESET/EPIPE)
  // when archiver next tries to write to it. Node has no default handler
  // for that on a plain http response, so leaving it unhandled here took
  // the whole process down on an aborted download during earlier testing —
  // this stops that, and `cancelled` short-circuits any downloads still in
  // flight so we're not burning bandwidth for a client that's already gone.
  res.on('error', (err) => {
    cancelled = true;
    console.error(`Media ZIP export: client connection error for job ${job.id}:`, err.message);
  });
  res.on('close', () => {
    cancelled = true;
  });
  res.on('close', releaseExportLock);
  res.on('finish', releaseExportLock);

  archive.on('warning', (err) => {
    if (err.code !== 'ENOENT') failures.push(`(warning) ${err.message}`);
  });
  archive.on('error', (err) => {
    cancelled = true;
    // Headers are long gone by the time a mid-stream error happens; aborting the stream
    // makes the browser report a failed download instead of saving a truncated ZIP.
    res.destroy(err);
    console.error(`Media ZIP export failed for job ${job.id}:`, err.message);
  });

  archive.pipe(res);

  const downloadTasks = planMediaTasks(job, positions, folderMode, { flat });
  const usedPaths = new Set();
  const lanes = needsProcessing(settings) ? CONVERT_CONCURRENCY : IMAGE_CONCURRENCY;

  const run = async () => {
    await runWithConcurrency(downloadTasks, lanes, async (task) => {
      if (cancelled) return;
      try {
        const downloaded = await fetchImageBuffer(task.imageUrl);
        if (cancelled) return;
        // keepJpeg: a file that is already JPEG is stored untouched rather than re-compressed.
        const { buffer, ext } = settings.keepJpeg && isJpeg(downloaded) ? { buffer: downloaded, ext: 'jpg' } : await convertImage(downloaded, settings);
        if (cancelled) return;
        archive.append(buffer, { name: finalEntryPath(task, ext ?? task.sourceExt, settings, usedPaths) });
      } catch (error) {
        failures.push(`${task.entryPath} <- ${task.imageUrl} (${error.message})`);
      }
    });

    if (cancelled) return;

    if (failures.length > 0) {
      const manifest = [
        `${failures.length} image(s) could not be downloaded for this export:`,
        '',
        ...failures,
      ].join('\n');
      archive.append(manifest, { name: `${prefix}_failed-downloads.txt` });
    }

    await archive.finalize();
  };

  run().catch((error) => {
    console.error(`Media ZIP export failed for job ${job.id}:`, error.message);
    res.destroy(error);
  });

  return { totalImages: downloadTasks.length };
}
