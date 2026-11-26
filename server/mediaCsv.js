/**
 * Reads a products CSV (the extension's or the dashboard's "Export CSV", or a Shopify import file) and returns the
 * products with their image links, ready for the media export. Pure functions, no I/O.
 */

/** RFC 4180 parser: quoted cells, doubled quotes, line breaks inside quotes, CRLF or LF, optional BOM. */
export function parseCsv(text) {
  const source = String(text ?? '').replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
      } else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i += 1;
      row.push(cell); cell = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else cell += char;
  }
  row.push(cell);
  if (row.length > 1 || row[0] !== '') rows.push(row);
  return rows;
}

const normalise = (header) => String(header ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

const COLUMN_NAMES = {
  name: ['name', 'title', 'productname', 'producttitle', 'product'],
  sku: ['sku', 'variantsku', 'code', 'itemcode'],
  url: ['url', 'link', 'producturl', 'productlink'],
  id: ['productid', 'id'],
  handle: ['handle', 'slug'],
  images: ['images', 'imageurls', 'imagelinks', 'imagesrc', 'imageurl', 'image', 'imagesource', 'photos'],
};

const IMAGE_SEPARATOR = /\s*\|\s*|[\r\n]+|,\s*(?=https?:\/\/)|\s+(?=https?:\/\/)/;

/** Every http(s) link in an "images" cell, in order, exact duplicates removed. */
export function splitImageCell(cell) {
  const seen = new Set();
  const links = [];
  for (const part of String(cell ?? '').split(IMAGE_SEPARATOR)) {
    const link = part.trim();
    if (!/^https?:\/\//i.test(link) || seen.has(link)) continue;
    seen.add(link);
    links.push(link);
  }
  return links;
}

/** "https://shop.com/products/brass-lamp?x=1" -> "brass-lamp" (used to name folders when there is no SKU). */
function handleFromUrl(url) {
  try {
    const segments = new URL(url).pathname.split('/').filter(Boolean);
    return segments.length ? decodeURIComponent(segments[segments.length - 1]) : '';
  } catch {
    return '';
  }
}

const hostOf = (link) => {
  try {
    return new URL(link).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/**
 * @returns {{ error: string } | { products: Array<{name:string, sku:string, productId:string, slug:string, url:string, images:string[]}>,
 *   url: string, rows: number, skipped: number }}
 */
export function productsFromCsv(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) return { error: 'The CSV has no product rows.' };

  const header = rows[0].map(normalise);
  const find = (names) => header.findIndex((column) => names.includes(column));
  const columns = Object.fromEntries(Object.entries(COLUMN_NAMES).map(([key, names]) => [key, find(names)]));
  if (columns.images === -1) {
    return { error: 'No image column found. Use the Export CSV from the extension or dashboard (it has an "images" column), or a Shopify import file (it has "Image Src").' };
  }

  const cellOf = (row, index) => (index >= 0 ? String(row[index] ?? '').trim() : '');
  const byGroup = new Map();
  const products = [];
  let skipped = 0;

  for (const row of rows.slice(1)) {
    const images = splitImageCell(cellOf(row, columns.images));
    const handle = cellOf(row, columns.handle);
    const name = cellOf(row, columns.name);
    // A Shopify import file lists one image per row; rows without a title continue the previous handle.
    const group = columns.handle >= 0 && handle ? byGroup.get(handle) : undefined;

    if (group) {
      for (const link of images) if (!group.images.includes(link)) group.images.push(link);
      if (!group.sku) group.sku = cellOf(row, columns.sku);
      continue;
    }
    if (images.length === 0) {
      skipped += 1;
      continue;
    }
    const url = cellOf(row, columns.url);
    const id = cellOf(row, columns.id);
    const product = {
      name: name || handle || handleFromUrl(url),
      sku: cellOf(row, columns.sku),
      // A URL is not a usable folder name, so only a plain id is kept.
      productId: /[/:]/.test(id) ? '' : id,
      slug: handle || handleFromUrl(url),
      url,
      images,
    };
    products.push(product);
    if (handle) byGroup.set(handle, product);
  }

  if (products.length === 0) return { error: 'None of the rows has an image link.' };
  const first = products[0];
  return { products, url: first.url || first.images[0], rows: rows.length - 1, skipped };
}

/** The site name used for the ZIP's top-level folder. */
export const siteOf = (url) => hostOf(url) || 'store';
