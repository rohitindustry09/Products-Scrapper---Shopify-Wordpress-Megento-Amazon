import archiver from 'archiver';

const IMAGE_CONCURRENCY = 24;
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

/** "1.jpg", "2.jpg", ... — keeps the image's own extension, falling back to .jpg. */
function numberedImageFilename(imageUrl, position) {
  let ext = '.jpg';
  try {
    const match = new URL(imageUrl).pathname.match(EXTENSION_FROM_URL);
    if (match) ext = `.${match[1].toLowerCase()}`;
  } catch {
    // keep .jpg
  }
  return `${position}${ext}`;
}

const FILENAME_STEM_FROM_URL = (imageUrl) => {
  try {
    const pathname = new URL(imageUrl).pathname;
    const last = pathname.split('/').pop();
    if (!last) return null;
    const match = last.match(EXTENSION_FROM_URL);
    if (!match) return null;
    return last.slice(0, -match[0].length);
  } catch {
    return null;
  }
};

const NUMBERED_SUFFIX = /^(.+)_(\d+)$/;

/**
 * Some stores publish an unsuffixed "cover" image alongside numbered
 * gallery variants of the same base name — e.g. BHU5661A.jpg (cover) plus
 * BHU5661A_1.jpg, BHU5661A_2.jpg, ... (gallery) — confirmed live on
 * bhunes.com. Per explicit instruction, the cover is dropped whenever that
 * numbered sibling group exists for the SAME product, keeping only the
 * counted ones.
 *
 * Deliberately conservative: a bare filename is only dropped when at least
 * one numbered sibling sharing its exact stem is present alongside it. A
 * product whose images don't follow this convention at all (a different
 * platform's naming scheme, or a single un-suffixed photo with no numbered
 * siblings) is left completely untouched — this must never empty a
 * product's image list outright just because it doesn't match the pattern.
 */
function dropCoverImagesWithNumberedSiblings(images) {
  const parsed = images.map((url) => {
    const stem = FILENAME_STEM_FROM_URL(url);
    if (!stem) return { url, groupKey: null, isNumbered: false };
    const match = stem.match(NUMBERED_SUFFIX);
    return match
      ? { url, groupKey: match[1], isNumbered: true }
      : { url, groupKey: stem, isNumbered: false };
  });

  const numberedGroupKeys = new Set(parsed.filter((p) => p.isNumbered).map((p) => p.groupKey));

  return parsed
    .filter((p) => p.isNumbered || p.groupKey === null || !numberedGroupKeys.has(p.groupKey))
    .map((p) => p.url);
}

async function fetchImageBuffer(url) {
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
async function runWithConcurrency(items, limit, worker) {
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
 * @param {import('express').Response} res
 */
/** The images a product contributes to the ZIP, in site order, de-duplicated, with Shopify-style cover images dropped. */
export const imagesForExport = (product) => dropCoverImagesWithNumberedSiblings([...new Set(product.images ?? [])]);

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

/** One download task per selected image: `<site>/<SKU>/<position>.<ext>`. */
export function planMediaTasks(job, positions = null) {
  const siteFolder = deriveSiteFolder(job);
  return job.products.flatMap((product, productIndex) => {
    const skuFolder = deriveSkuFolder(product, productIndex);
    return imagesForExport(product)
      .map((imageUrl, index) => ({ imageUrl, position: index + 1, productIndex, product, skuFolder }))
      .filter((image) => positions === null || positions.has(image.position))
      .map((image) => ({
        imageUrl: image.imageUrl,
        entryPath: `${siteFolder}/${image.skuFolder}/${numberedImageFilename(image.imageUrl, image.position)}`,
        productLabel: image.product.sku || image.product.name || `product ${image.productIndex + 1}`,
      }));
  });
}

export function streamMediaZip(job, res, positions = null) {
  activeExports.add(job.id);
  const releaseExportLock = () => activeExports.delete(job.id);

  const siteFolder = deriveSiteFolder(job);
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
    // Headers may already be sent by the time a mid-stream error happens;
    // ending the response is the best we can do at that point.
    if (!res.headersSent) res.status(500);
    if (!res.writableEnded) res.end();
    console.error(`Media ZIP export failed for job ${job.id}:`, err.message);
  });

  archive.pipe(res);

  const downloadTasks = planMediaTasks(job, positions);

  const run = async () => {
    await runWithConcurrency(downloadTasks, IMAGE_CONCURRENCY, async (task) => {
      if (cancelled) return;
      try {
        const buffer = await fetchImageBuffer(task.imageUrl);
        if (cancelled) return;
        archive.append(buffer, { name: task.entryPath });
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
      archive.append(manifest, { name: `${siteFolder}/_failed-downloads.txt` });
    }

    await archive.finalize();
  };

  run().catch((error) => {
    console.error(`Media ZIP export failed for job ${job.id}:`, error.message);
    if (!res.headersSent) res.status(500).json({ error: error.message });
    else if (!res.writableEnded) res.end();
  });

  return { totalImages: downloadTasks.length };
}
