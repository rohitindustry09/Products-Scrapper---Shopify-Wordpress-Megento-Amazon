import * as cheerio from 'cheerio';
import { DELAY_BETWEEN_REQUESTS_MS, MAX_PAGES } from './config.js';
import { fetchHtml, sleep } from './http.js';

const PRODUCT_LINK_SELECTOR = [
  '.product-product-card a[href*="/product/"]',
  'li.product a[href*="/product/"]',
  'a.woocommerce-LoopProduct-link',
].join(', ');

/** Strip query strings and fragments so the same product is never fetched twice. */
const normalizeUrl = (href, baseUrl) => {
  try {
    const url = new URL(href, baseUrl);
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
};

const extractProductUrls = ($, pageUrl) =>
  $(PRODUCT_LINK_SELECTOR)
    .map((_, el) => normalizeUrl($(el).attr('href'), pageUrl))
    .get()
    .filter((url) => url !== null && url.includes('/product/'));

const extractNextPageUrl = ($, pageUrl) => {
  const href = $('a.next.page-numbers, .woocommerce-pagination a.next').first().attr('href');
  return href ? normalizeUrl(href, pageUrl) : null;
};

/**
 * Walk every page of a WooCommerce category archive and return the unique,
 * de-duplicated product URLs in the order they appear.
 */
export async function collectProductUrls(categoryUrl) {
  const seen = new Set();
  let pageUrl = categoryUrl;
  let pageNumber = 1;

  while (pageUrl && pageNumber <= MAX_PAGES) {
    console.log(`Reading category page ${pageNumber}: ${pageUrl}`);
    const html = await fetchHtml(pageUrl);
    const $ = cheerio.load(html);

    const urls = extractProductUrls($, pageUrl);
    urls.forEach((url) => seen.add(url));
    console.log(`  found ${urls.length} links (${seen.size} unique so far)`);

    const nextUrl = extractNextPageUrl($, pageUrl);
    if (!nextUrl || seen.size === 0) break;

    pageUrl = nextUrl;
    pageNumber += 1;
    await sleep(DELAY_BETWEEN_REQUESTS_MS);
  }

  return [...seen];
}
