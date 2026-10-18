import * as cheerio from 'cheerio';
import { fetchHtml } from './http.js';
import { parsePrice } from './parse-price.js';

const collapseWhitespace = (text) => text.replace(/\s+/g, ' ').trim();

const textOf = ($el) => collapseWhitespace($el.first().text() ?? '');

const absoluteUrl = (src, pageUrl) => {
  if (!src) return null;
  try {
    return new URL(src, pageUrl).toString();
  } catch {
    return null;
  }
};

/**
 * Gallery images only — scoped to the gallery block so related-product and
 * sticky-bar thumbnails never leak in. Main image is kept first.
 */
const extractImages = ($, pageUrl) => {
  const $gallery = $('.singleproduct-checkout-gallery');

  const mainImage = absoluteUrl($gallery.find('#mainImage').attr('src'), pageUrl);
  const thumbnails = $gallery
    .find('.singleproduct-thumbnail')
    .map((_, el) => absoluteUrl($(el).attr('src'), pageUrl))
    .get();

  const ordered = [mainImage, ...thumbnails].filter((url) => url !== null);
  return [...new Set(ordered)];
};

/** The <h3>Product Description</h3> heading is chrome, not content. */
const extractFullDescription = ($) => {
  const $block = $('.singleproduct-full-description').first().clone();
  $block.find('h3').first().remove();

  return {
    html: $block.html()?.trim() ?? '',
    text: collapseWhitespace($block.text()),
  };
};

const extractList = ($, selector) =>
  $(selector)
    .map((_, el) => collapseWhitespace($(el).text()))
    .get()
    .filter((value) => value.length > 0);

const extractProductId = ($) => {
  const fromWishlist = $('.singleproduct-wishlist-btn').first().attr('data-product-id');
  const fromCart = $('button[name="add-to-cart"]').first().attr('value');
  return fromWishlist ?? fromCart ?? null;
};

const extractAvailability = ($) => {
  const stockText = textOf($('.singleproduct-meta .in-stock, .singleproduct-meta .out-of-stock'));
  return stockText || null;
};

/** Parse an already-downloaded product page into a plain data object. */
export function parseProductHtml(html, pageUrl) {
  const $ = cheerio.load(html);

  const name = textOf($('h1.singleproduct-product-title'));
  if (!name) {
    throw new Error(`No product title found — page layout may have changed: ${pageUrl}`);
  }

  const pricing = parsePrice($, $('.singleproduct-price-reviews .singleproduct-product-price').first());
  const description = extractFullDescription($);

  return {
    productId: extractProductId($),
    name,
    url: pageUrl,
    slug: pageUrl.replace(/\/$/, '').split('/').pop(),
    shortDescription: textOf($('p.singleproduct-product-subtitle')),
    description: description.text,
    descriptionHtml: description.html,
    currency: 'INR',
    price: pricing.price,
    compareAtPrice: pricing.compareAtPrice,
    discountPercent: pricing.discountPercent,
    onSale: pricing.onSale,
    availability: extractAvailability($),
    categories: extractList($, '.singleproduct-product-category a'),
    tags: extractList($, '.singleproduct-tags span'),
    images: extractImages($, pageUrl),
    scrapedAt: new Date().toISOString(),
  };
}

export async function scrapeProduct(pageUrl) {
  const html = await fetchHtml(pageUrl);
  return parseProductHtml(html, pageUrl);
}
