import * as cheerio from 'cheerio';
import { fetchHtml, sleep } from '../lib/http.js';

/**
 * Amazon has no public product API, so this reads the same HTML pages a
 * shopper's browser gets: search results (title, price, rating, image) and,
 * optionally, each product's own page (bullets, all images, spec table).
 *
 * Amazon rate-limits and shows a "robot check" page to anything that looks
 * automated. This engine does NOT try to get past that: it goes slowly, and
 * the moment it sees a block it raises AmazonBlockedError so the job can stop
 * cleanly and keep what it already has.
 */

const DEFAULT_ORIGIN = 'https://www.amazon.in';
export const MAX_SEARCH_PAGES = 7;

export class AmazonBlockedError extends Error {
  constructor(message = 'Amazon showed a robot check / blocked this request.') {
    super(message);
    this.name = 'AmazonBlockedError';
  }
}

const BLOCK_MARKERS = /validateCaptcha|Robot Check|Enter the characters you see below|api-services-support@amazon|automated access/i;

const CURRENCY_BY_HOST = [
  [/amazon\.in$/, 'INR'], [/amazon\.com$/, 'USD'], [/amazon\.co\.uk$/, 'GBP'],
  [/amazon\.de$|amazon\.fr$|amazon\.it$|amazon\.es$/, 'EUR'], [/amazon\.ca$/, 'CAD'],
  [/amazon\.com\.au$/, 'AUD'], [/amazon\.co\.jp$/, 'JPY'],
];

const currencyFor = (origin) => {
  const host = new URL(origin).hostname;
  return CURRENCY_BY_HOST.find(([pattern]) => pattern.test(host))?.[1] ?? null;
};

const clean = (text) => (text ?? '').replace(/[‎‏ ]/g, ' ').replace(/\s+/g, ' ').trim();
const toNumber = (text) => {
  const n = Number.parseFloat(String(text ?? '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? n : null;
};

/** "46.6K" -> 46600, "1.2M" -> 1200000, "223" -> 223 */
const toCount = (text) => {
  const match = String(text ?? '').replace(/,/g, '').match(/([0-9]+(?:\.[0-9]+)?)\s*([KkMm])?/);
  if (!match) return null;
  const multiplier = { k: 1_000, m: 1_000_000 }[(match[2] ?? '').toLowerCase()] ?? 1;
  return Math.round(Number.parseFloat(match[1]) * multiplier);
};

const isAmazonHost = (host) => /(^|\.)amazon\.[a-z.]+$/i.test(host);

/**
 * Accepts a keyword list typed as "keyboard, mouse" (commas and/or new lines)
 * and also pasted Amazon search URLs — for those the keyword is read from
 * their `k=` parameter and the marketplace from their host.
 * @returns {{ origin: string, keywords: string[] }}
 */
export function parseKeywordInput(text, marketplaceInput) {
  let origin = DEFAULT_ORIGIN;
  const marketplace = String(marketplaceInput ?? '').trim();
  if (marketplace) {
    try {
      const url = new URL(/^https?:\/\//i.test(marketplace) ? marketplace : `https://${marketplace}`);
      if (isAmazonHost(url.hostname)) origin = url.origin;
    } catch { /* keep default */ }
  }

  const keywords = [];
  for (const token of String(text ?? '').split(/[,\n]/).map((t) => t.trim()).filter(Boolean)) {
    if (/^https?:\/\//i.test(token)) {
      try {
        const url = new URL(token);
        if (!isAmazonHost(url.hostname)) continue;
        const k = url.searchParams.get('k');
        if (k) {
          keywords.push(k.trim());
          if (!marketplace) origin = url.origin;
        }
      } catch { /* not a URL — ignore */ }
    } else {
      keywords.push(token);
    }
  }

  const seen = new Set();
  const unique = keywords.filter((k) => {
    const key = k.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { origin, keywords: unique };
}

async function fetchAmazonHtml(url) {
  let html;
  try {
    html = await fetchHtml(url);
  } catch (error) {
    // Amazon answers its bot filter with 503 — after the shared retries
    // are used up, treat it as a block rather than a generic failure.
    if (/HTTP 503|HTTP 429|HTTP 403/.test(error.message)) throw new AmazonBlockedError();
    throw error;
  }
  if (BLOCK_MARKERS.test(html.slice(0, 80_000))) throw new AmazonBlockedError();
  return html;
}

export const searchPageUrl = (origin, keyword, page) =>
  `${origin}/s?k=${encodeURIComponent(keyword)}${page > 1 ? `&page=${page}` : ''}`;

/** Strips Amazon's size suffix (._AC_UY218_.) so the full-size original is used. */
const fullSizeImage = (src) => (src ?? '').replace(/\._[^/]*_\.(jpe?g|png|webp)$/i, '.$1');

export function parseSearchPage(html, origin, keyword) {
  const $ = cheerio.load(html);
  const currency = currencyFor(origin);
  const products = [];

  $('div[data-component-type="s-search-result"][data-asin]').each((_, el) => {
    const card = $(el);
    const asin = card.attr('data-asin');
    if (!asin) return;
    // Sponsored placements are ads, often unrelated to the search.
    if (card.find('.puis-sponsored-label-text, [aria-label="Sponsored"]').length > 0) return;

    // Newer layout: first <h2> is the brand, the last <h2> (inside the title
    // link) is the product title without the brand. Older layout: one <h2>
    // with the full title and no separate brand.
    const headings = card.find('h2').map((_, h) => clean($(h).text())).get().filter(Boolean);
    if (headings.length === 0) return;
    const brand = headings.length >= 2 ? headings[0] : null;
    const title = headings[headings.length - 1];
    const name = brand && !normalizeBrand(title).startsWith(normalizeBrand(brand)) ? `${brand} ${title}` : title;

    const price = toNumber(card.find('.a-price:not(.a-text-price) .a-offscreen').first().text());
    const mrp = toNumber(card.find('.a-price.a-text-price .a-offscreen').first().text());
    const rating = toNumber(card.find('.a-icon-alt').first().text());
    const reviews = toCount(card.find('a[href*="customerReviews"] span, span.a-size-base.s-underline-text').first().text());

    const customFields = [];
    if (rating != null) customFields.push({ label: 'Rating', value: `${rating} out of 5` });
    if (reviews != null) customFields.push({ label: 'Reviews', value: String(reviews) });

    const image = fullSizeImage(card.find('img.s-image').first().attr('src'));

    products.push({
      platform: 'amazon',
      productId: asin,
      name,
      url: `${origin}/dp/${asin}`,
      sku: asin,
      descriptionHtml: '',
      shortDescription: '',
      currency,
      price,
      compareAtPrice: price != null && mrp != null && mrp > price ? mrp : null,
      availability: price == null ? 'See product page' : null,
      isOutOfStock: null,
      stockQuantity: null,
      vendor: brand,
      categories: [keyword],
      tags: [keyword],
      images: image ? [image] : [],
      videos: [],
      customFields,
      searchKeyword: keyword,
      scrapedAt: new Date().toISOString(),
    });
  });

  return products;
}

/** "ProDot" / "pro-dot" / "PRODOT" all compare equal. */
export const normalizeBrand = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * One keyword entry -> what to search and which brand (if any) to keep.
 *   "keyboard | Logitech G"  explicit: category "keyboard", brand "Logitech G"
 *   "keyboard Prodot"        auto: the last word MAY be a brand — confirmed against the
 *                            real results (see detectAutoBrand) before filtering
 *   "wireless mouse"         plain keyword (no brand filter unless results prove one)
 */
export function parseSearchTerm(entry) {
  const raw = clean(entry);
  if (raw.includes('|')) {
    const [category, ...rest] = raw.split('|');
    const brand = clean(rest.join(' '));
    const cat = clean(category);
    if (cat && brand) return { raw, query: `${cat} ${brand}`, category: cat, explicitBrand: brand, candidates: [] };
  }
  const words = raw.split(' ').filter(Boolean);
  const candidates = [];
  if (words.length >= 2) {
    candidates.push({ brand: words[words.length - 1], category: words.slice(0, -1).join(' ') });
  }
  if (words.length >= 3) {
    candidates.push({ brand: words.slice(-2).join(' '), category: words.slice(0, -2).join(' ') });
  }
  return { raw, query: raw, category: raw, explicitBrand: null, candidates };
}

const AUTO_BRAND_MIN_SHARE = 0.35;

/** Picks the trailing word(s) as a brand only if enough real results carry that brand. */
export function detectAutoBrand(term, products) {
  const withBrand = products.filter((p) => p.vendor);
  if (withBrand.length < 4) return null;
  for (const candidate of [...term.candidates].reverse()) {
    const wanted = normalizeBrand(candidate.brand);
    const share = withBrand.filter((p) => normalizeBrand(p.vendor) === wanted).length / withBrand.length;
    if (share >= AUTO_BRAND_MIN_SHARE) return candidate;
  }
  return null;
}

export function matchesBrand(product, brand) {
  const wanted = normalizeBrand(brand);
  if (!wanted) return true;
  if (product.vendor) return normalizeBrand(product.vendor) === wanted;
  return normalizeBrand(product.name).startsWith(wanted); // older-layout cards carry no separate brand
}

const GENUINE_NO_RESULTS = /did not match any products|No results for/i;

export async function fetchSearchPage(origin, keyword, page) {
  const html = await fetchAmazonHtml(searchPageUrl(origin, keyword, page));
  const products = parseSearchPage(html, origin, keyword);
  // A first page with no results and no "no results" message is Amazon quietly
  // throttling us, not an empty search — report it as a block, not "nothing found".
  if (products.length === 0 && page === 1 && !GENUINE_NO_RESULTS.test(html)) throw new AmazonBlockedError();
  return products;
}

const SPEC_ROW_SELECTORS = [
  '#productDetails_techSpec_section_1 tr',
  '#productDetails_techSpec_section_2 tr',
  '#productDetails_detailBullets_sections1 tr',
  'table.prodDetTable tr',
  '#productOverview_feature_div tr',
];
const SKIPPED_SPEC_LABELS = /customer reviews|best sellers rank|date first available|asin|manufacturer\s*$/i;

function extractSpecs($) {
  const specs = [];
  const seen = new Set();
  const add = (label, value) => {
    const l = clean(label).replace(/:$/, '');
    const v = clean(value);
    if (!l || !v || v.length > 400 || SKIPPED_SPEC_LABELS.test(l)) return;
    const key = l.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    specs.push({ label: l, value: v });
  };

  for (const selector of SPEC_ROW_SELECTORS) {
    $(selector).each((_, row) => {
      const cells = $(row).find('th, td');
      if (cells.length >= 2) add($(cells[0]).text(), $(cells[1]).text());
    });
  }
  $('#detailBullets_feature_div li').each((_, li) => {
    const label = $(li).find('span.a-text-bold').first().text();
    const whole = clean($(li).text());
    const labelText = clean(label).replace(/[:\s]+$/, '');
    if (labelText) add(labelText, whole.slice(clean(label).length).replace(/^[:\s]+/, ''));
  });
  return specs;
}

function extractDetailImages($, html) {
  const urls = [];
  for (const match of html.matchAll(/"hiRes":"(https:[^"]+?)"/g)) urls.push(match[1]);
  if (urls.length === 0) for (const match of html.matchAll(/"large":"(https:[^"]+?)"/g)) urls.push(match[1]);
  if (urls.length === 0) {
    const landing = $('#landingImage').attr('data-old-hires') || $('#landingImage').attr('src');
    if (landing) urls.push(landing);
  }
  return [...new Set(urls.map(fullSizeImage))];
}

/** Fetches one product's own page and merges its richer data over the search-card product. */
export async function fetchProductDetail(cardProduct) {
  const html = await fetchAmazonHtml(cardProduct.url);
  const $ = cheerio.load(html);

  const bullets = $('#feature-bullets li span.a-list-item, #feature-bullets li')
    .map((_, el) => clean($(el).text())).get()
    .filter((text, index, all) => text && all.indexOf(text) === index);
  const longDescription = clean($('#productDescription').text());
  const descriptionHtml = [
    bullets.length ? `<ul>${bullets.map((b) => `<li>${b}</li>`).join('')}</ul>` : '',
    longDescription ? `<p>${longDescription}</p>` : '',
  ].join('');

  const byline = clean($('#bylineInfo').text()).replace(/^(Visit the |Brand:\s*)/i, '').replace(/\s+Store$/i, '');
  const specs = extractSpecs($);
  const brand = byline || specs.find((s) => /^brand$/i.test(s.label))?.value || cardProduct.vendor || null;

  const breadcrumbs = $('#wayfinding-breadcrumbs_feature_div li a').map((_, el) => clean($(el).text())).get().filter(Boolean);
  const images = extractDetailImages($, html);
  const title = clean($('#productTitle').text());
  const detailPrice = toNumber($('#corePrice_feature_div .a-price:not(.a-text-price) .a-offscreen').first().text());
  const detailMrp = toNumber($('#corePrice_feature_div .a-price.a-text-price .a-offscreen').first().text());
  const price = detailPrice ?? cardProduct.price;
  const mrp = detailMrp ?? cardProduct.compareAtPrice;

  const existingLabels = new Set(cardProduct.customFields.map((f) => f.label.toLowerCase()));
  const extraFields = specs.filter((s) => !existingLabels.has(s.label.toLowerCase()));

  const availabilityText = clean($('#availability').text());
  const unavailable = /currently unavailable/i.test(availabilityText);

  return {
    ...cardProduct,
    name: title || cardProduct.name,
    descriptionHtml,
    shortDescription: bullets.slice(0, 2).join(' '),
    price,
    compareAtPrice: price != null && mrp != null && mrp > price ? mrp : null,
    availability: availabilityText ? availabilityText.slice(0, 80) : cardProduct.availability,
    isOutOfStock: availabilityText ? unavailable : null,
    vendor: brand,
    categories: [...new Set([...breadcrumbs, ...cardProduct.categories])],
    images: images.length > 0 ? images : cardProduct.images,
    customFields: [...cardProduct.customFields, ...extraFields],
    hasDetail: true,
    scrapedAt: new Date().toISOString(),
  };
}

/** Polite, slightly randomised pause between Amazon requests. */
export const amazonPause = (baseMs = 1800) => sleep(baseMs + Math.floor(Math.random() * 1200));


const ASIN_FROM_PATH = /\/(?:dp|product|aw\/d)\/([A-Z0-9]{10})(?:[/?#]|$)/i;

/** "https://www.amazon.in/Some-Title/dp/B0ABC12345/ref=..." -> "B0ABC12345" (or null). */
export function asinFromUrl(url) {
  try {
    return new URL(url).pathname.match(ASIN_FROM_PATH)?.[1]?.toUpperCase() ?? null;
  } catch {
    return null;
  }
}

/** A bare product the detail fetch can fill in: used when only the product link is known (no search-card data). */
export function cardFromAsin(origin, asin) {
  return {
    platform: 'amazon',
    productId: asin,
    name: '',
    url: `${origin}/dp/${asin}`,
    sku: asin,
    descriptionHtml: '',
    shortDescription: '',
    currency: currencyFor(origin),
    price: null,
    compareAtPrice: null,
    availability: null,
    isOutOfStock: null,
    stockQuantity: null,
    vendor: null,
    categories: [],
    tags: [],
    images: [],
    videos: [],
    customFields: [],
    scrapedAt: new Date().toISOString(),
  };
}
