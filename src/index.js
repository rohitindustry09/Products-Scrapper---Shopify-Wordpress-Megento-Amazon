import path from 'node:path';
import {
  CONCURRENCY,
  DEFAULT_CATEGORY_URL,
  DELAY_BETWEEN_REQUESTS_MS,
  OUTPUT_DIR,
} from './config.js';
import { collectProductUrls } from './category.js';
import { sleep } from './http.js';
import { scrapeProduct } from './product.js';
import { writeResults } from './output.js';

const parseArgs = (argv) => {
  const categoryArg = argv.find((arg) => !arg.startsWith('--'));
  const outArg = argv.find((arg) => arg.startsWith('--out='));

  return {
    categoryUrl: categoryArg ?? DEFAULT_CATEGORY_URL,
    outputDir: outArg ? outArg.slice('--out='.length) : OUTPUT_DIR,
  };
};

/** Run `worker` over `items` with a fixed number of lanes, preserving input order. */
async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  const lane = async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
      await sleep(DELAY_BETWEEN_REQUESTS_MS);
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return results;
}

const formatPrice = (product) =>
  product.compareAtPrice
    ? `₹${product.price} (was ₹${product.compareAtPrice}, -${product.discountPercent}%)`
    : `₹${product.price}`;

async function main() {
  const { categoryUrl, outputDir } = parseArgs(process.argv.slice(2));

  console.log(`\nBlesskin product scraper`);
  console.log(`Category: ${categoryUrl}\n`);

  const productUrls = await collectProductUrls(categoryUrl);

  console.log(`\n=======================================`);
  console.log(`TOTAL PRODUCTS FOUND: ${productUrls.length}`);
  console.log(`=======================================\n`);

  if (productUrls.length === 0) {
    console.error('No products found. The category URL or page markup may have changed.');
    process.exitCode = 1;
    return;
  }

  const outcomes = await runWithConcurrency(productUrls, CONCURRENCY, async (url, index) => {
    const label = `[${index + 1}/${productUrls.length}]`;
    try {
      const product = await scrapeProduct(url);
      console.log(`${label} OK  ${product.name} — ${formatPrice(product)} — ${product.images.length} image(s)`);
      return { status: 'ok', product };
    } catch (error) {
      console.error(`${label} FAIL ${url} — ${error.message}`);
      return { status: 'failed', failure: { url, error: error.message } };
    }
  });

  const products = outcomes.filter((o) => o.status === 'ok').map((o) => o.product);
  const failures = outcomes.filter((o) => o.status === 'failed').map((o) => o.failure);

  const written = await writeResults({ outputDir, categoryUrl, products, failures });

  console.log(`\n---------------------------------------`);
  console.log(`Scraped : ${products.length}/${productUrls.length}`);
  console.log(`Failed  : ${failures.length}`);
  console.log(`Images  : ${written.uniqueImageCount} unique URLs`);
  console.log(`JSON    : ${path.resolve(written.jsonPath)}`);
  console.log(`CSV     : ${path.resolve(written.csvPath)}`);
  console.log(`Images  : ${path.resolve(written.imagesPath)}`);
  console.log(`---------------------------------------\n`);

  if (failures.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`\nFatal error: ${error.message}`);
  process.exitCode = 1;
});
