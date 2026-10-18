#!/usr/bin/env node
import { crawlShopifyStore, CrawlerError } from './index.js';

const url = process.argv[2];
if (!url) {
  console.error('Usage: npm run inventory-crawl -- <store-or-collection-url>');
  console.error('Example: npm run inventory-crawl -- https://bhunes.com/collections/brass-pooja-articles');
  process.exit(1);
}

try {
  const result = await crawlShopifyStore(url);
  console.log(JSON.stringify(result, null, 2));
  if (result.errors.length > 0) process.exitCode = 1;
} catch (error) {
  if (error instanceof CrawlerError) {
    console.error(`[${error.code}] ${error.message}`);
  } else {
    console.error(error.message);
  }
  process.exitCode = 1;
}
