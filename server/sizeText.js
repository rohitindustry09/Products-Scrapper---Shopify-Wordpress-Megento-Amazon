/**
 * Second test for size photos: a printed measurement such as "14CM". Runs locally (tesseract), with the English
 * data from node_modules, so no photo or request leaves the server.
 */
import os from 'node:os';
import path from 'node:path';
import { createScheduler, createWorker } from 'tesseract.js';

const LANG_PATH = path.join(process.cwd(), 'node_modules', '@tesseract.js-data', 'eng', '4.0.0_best_int');
const WORKERS = Math.max(1, Math.min(4, os.availableParallelism() - 1));
const SPARSE_TEXT = '11'; // labels scattered around a product, not paragraphs
const IDLE_MS = 60_000; // each worker holds ~100 MB, so let them go when the scan stops

// A number and its unit on one line. "in" alone is left out: stray marks read as it too often.
const MEASUREMENT = /\d+(\.\d+)?[ \t]*(cm|mm|inch(es)?)(?![a-z])/i;
export const hasMeasurement = (text) => MEASUREMENT.test(text);

let pool = null;
let idleTimer = null;
let active = 0;

async function startPool() {
  const scheduler = createScheduler();
  const workers = await Promise.all(Array.from({ length: WORKERS }, async () => {
    const worker = await createWorker('eng', 1, { langPath: LANG_PATH, cacheMethod: 'none' });
    await worker.setParameters({ tessedit_pageseg_mode: SPARSE_TEXT, user_defined_dpi: '150' });
    return worker;
  }));
  workers.forEach((worker) => scheduler.addWorker(worker));
  return scheduler;
}

function releaseWhenIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    const closing = pool;
    pool = null;
    await (await closing)?.terminate();
  }, IDLE_MS);
  idleTimer.unref?.();
}

/** `image` is an encoded picture (PNG/JPEG). */
export async function hasSizeText(image) {
  clearTimeout(idleTimer);
  active += 1;
  try {
    pool ??= startPool().catch((error) => {
      pool = null;
      throw error;
    });
    const { data } = await (await pool).addJob('recognize', image);
    return hasMeasurement(data.text);
  } finally {
    active -= 1;
    if (active === 0) releaseWhenIdle();
  }
}
