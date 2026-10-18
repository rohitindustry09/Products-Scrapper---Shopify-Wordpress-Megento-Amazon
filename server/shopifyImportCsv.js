/**
 * Converts scraped products — from any of the three engines (Shopify,
 * WordPress/WooCommerce, Magento) — into a Shopify "products_export"-format
 * CSV, matching the real column layout Shopify's own importer expects (see
 * the reference file this was built against: products_export (29).csv).
 *
 * Column values fall into four buckets:
 *  - Mapped from scraped data: Handle, Title, Body (HTML), Vendor, Tags,
 *    Variant SKU/Price/Compare At Price, Image Src/Position.
 *  - Constants matching every row of the reference file: Published,
 *    Option1 Name/Value, Variant Grams, Inventory Tracker/Policy,
 *    Fulfillment Service, Requires Shipping/Taxable, Gift Card, Weight
 *    Unit, Status.
 *  - The custom-fields metafield: every scraped spec/feature field
 *    ("Label: value" per line) goes into ONE column formatted as a Shopify
 *    metafield import column. To make it actually import, create a
 *    matching metafield definition in the Shopify admin first — Settings →
 *    Custom data → Products → Add definition → namespace "custom", key
 *    "additional_details", type "Multi-line text".
 *  - Left blank: everything Shopify's format has that scraped data can't
 *    supply (Product Category taxonomy, SEO fields, barcodes, cost, the
 *    store-specific metafields a particular Shopify catalog happens to use
 *    like "Bat material" or "Age group") — not guessed.
 */

const METAFIELD_COLUMN = 'Additional Details (product.metafields.custom.additional_details)';

const HEADER = [
  'Handle', 'Title', 'Body (HTML)', 'Vendor', 'Product Category', 'Type', 'Tags',
  'Published', 'Option1 Name', 'Option1 Value', 'Option1 Linked To',
  'Option2 Name', 'Option2 Value', 'Option2 Linked To',
  'Option3 Name', 'Option3 Value', 'Option3 Linked To',
  'Variant SKU', 'Variant Grams', 'Variant Inventory Tracker', 'Variant Inventory Qty',
  'Variant Inventory Policy', 'Variant Fulfillment Service',
  'Variant Price', 'Variant Compare At Price',
  'Variant Requires Shipping', 'Variant Taxable',
  'Unit Price Total Measure', 'Unit Price Total Measure Unit',
  'Unit Price Base Measure', 'Unit Price Base Measure Unit',
  'Variant Barcodes', 'Image Src', 'Image Position', 'Image Alt Text', 'Gift Card',
  'SEO Title', 'SEO Description',
  METAFIELD_COLUMN,
  'Variant Image', 'Variant Weight Unit', 'Variant Tax Code', 'Cost per item', 'Status',
];

const csvField = (value) => {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const emptyRow = () => new Array(HEADER.length).fill('');
const colIndex = (name) => HEADER.indexOf(name);

const slugify = (text) =>
  (text ?? '')
    .toString()
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'product';

/**
 * Every engine's scraped-product shape differs slightly: Shopify has
 * `handle`, WordPress has `slug`, Magento has neither. Falls back to
 * parsing the last path segment out of the product URL, then to
 * slugifying the title — always produces something usable.
 */
function deriveHandle(product) {
  if (product.handle) return product.handle;
  if (product.slug) return product.slug;

  if (product.url) {
    try {
      const path = new URL(product.url).pathname.replace(/\/+$/, '');
      const lastSegment = path.split('/').pop()?.replace(/\.html?$/i, '');
      if (lastSegment) return slugify(lastSegment);
    } catch {
      // fall through to name-based slug
    }
  }
  return slugify(product.name);
}

/** Real tags if present; otherwise the scraped categories, comma-separated and lowercased. */
function deriveTags(product) {
  if (product.tags?.length > 0) return product.tags.join(', ');
  if (product.categories?.length > 0) return product.categories.map((c) => c.toLowerCase()).join(', ');
  return '';
}

const money = (value) => (typeof value === 'number' ? value.toFixed(2) : '');

const formatMetafieldCell = (product) =>
  (product.customFields ?? []).map((f) => `${f.label}: ${f.value}`).join('\n');

function buildMainRow(product) {
  const row = emptyRow();
  row[colIndex('Handle')] = deriveHandle(product);
  row[colIndex('Title')] = product.name;
  row[colIndex('Body (HTML)')] = product.descriptionHtml ?? '';
  row[colIndex('Vendor')] = product.vendor ?? '';
  row[colIndex('Tags')] = deriveTags(product);
  row[colIndex('Published')] = 'true';
  row[colIndex('Option1 Name')] = 'Title';
  row[colIndex('Option1 Value')] = 'Default Title';
  row[colIndex('Variant SKU')] = product.sku ?? '';
  row[colIndex('Variant Grams')] = '0.0';
  row[colIndex('Variant Inventory Tracker')] = 'shopify';
  row[colIndex('Variant Inventory Policy')] = 'deny';
  row[colIndex('Variant Fulfillment Service')] = 'manual';
  row[colIndex('Variant Price')] = money(product.price);
  row[colIndex('Variant Compare At Price')] = money(product.compareAtPrice);
  row[colIndex('Variant Requires Shipping')] = 'true';
  row[colIndex('Variant Taxable')] = 'true';
  row[colIndex('Image Src')] = product.images?.[0] ?? '';
  row[colIndex('Image Position')] = product.images?.length > 0 ? '1' : '';
  row[colIndex('Gift Card')] = 'false';
  row[colIndex(METAFIELD_COLUMN)] = formatMetafieldCell(product);
  row[colIndex('Variant Weight Unit')] = 'kg';
  row[colIndex('Status')] = 'active';
  return row;
}

function buildImageRow(handle, imageUrl, position) {
  const row = emptyRow();
  row[colIndex('Handle')] = handle;
  row[colIndex('Image Src')] = imageUrl;
  row[colIndex('Image Position')] = String(position);
  return row;
}

// Shopify hard-rejects the whole product row range once a Handle carries
// more than this many media rows ("Limit of 250 media per product
// reached") — confirmed against a real import. This is Shopify's own
// platform limit, not something to raise; scraped data can legitimately
// have more (some merchants upload a full distinct photo set per color
// variant), so this only trims what actually goes into THIS Shopify-import
// file — the generic CSV export still carries every image found.
const MAX_IMAGES_PER_PRODUCT = 250;

function buildProductRows(product, cappedProducts) {
  const handle = deriveHandle(product);
  const allImages = product.images ?? [];

  if (allImages.length > MAX_IMAGES_PER_PRODUCT) {
    cappedProducts.push({ handle, name: product.name, totalFound: allImages.length });
  }
  const images = allImages.slice(0, MAX_IMAGES_PER_PRODUCT);

  const [, ...extraImages] = images;
  const imageRows = extraImages.map((url, i) => buildImageRow(handle, url, i + 2));
  return [buildMainRow({ ...product, images }), ...imageRows];
}

/**
 * Produces a UTF-8 (BOM) Shopify-import-format CSV string for a job's
 * scraped products, plus the list of any products whose image count had to
 * be capped at 250 to stay importable (empty when none did).
 */
export function buildShopifyImportCsv(job) {
  const cappedProducts = [];
  const rows = job.products.flatMap((product) => buildProductRows(product, cappedProducts));

  const lines = [
    HEADER.map(csvField).join(','),
    ...rows.map((row) => row.map(csvField).join(',')),
  ];

  return { csv: `﻿${lines.join('\r\n')}\r\n`, cappedProducts };
}
