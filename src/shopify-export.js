import { pathToFileURL } from 'node:url';
import { readFile, writeFile } from 'node:fs/promises';

/**
 * Converts our scraped output/products.json into a Shopify "products_export"
 * CSV — same 58 columns, same layout as a real Shopify export: one full row
 * per product followed by one continuation row per additional image.
 *
 * Column values fall into three buckets:
 *  - Scraped:   taken directly from the WooCommerce page (name, price, images...)
 *  - Constant:  fixed defaults that match every row in the reference export
 *               (Vendor, Option1 Name, Variant Grams, Status, ...)
 *  - Unsourced: Shopify-only data WooCommerce never exposed (SKU, inventory
 *               qty, cost per item, ingredient/skin-type metafields, SEO
 *               fields) — left blank rather than invented.
 */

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
  'Badges Values (product.metafields.custom.badges_values)',
  'Badges Values2 (product.metafields.custom.badges_values2)',
  'Short Description (product.metafields.custom.short_description)',
  'Product rating count (product.metafields.reviews.rating_count)',
  'Constitutive ingredients (product.metafields.shopify.constitutive-ingredients)',
  'Cosmetic function (product.metafields.shopify.cosmetic-function)',
  'Dispenser type (product.metafields.shopify.dispenser-type)',
  'Material (product.metafields.shopify.material)',
  'PA rating (product.metafields.shopify.pa-rating)',
  'Package type (product.metafields.shopify.package-type)',
  'Product form (product.metafields.shopify.product-form)',
  'Skin care effect (product.metafields.shopify.skin-care-effect)',
  'Skin care features (product.metafields.shopify.skin-care-features)',
  'Suitable for skin type (product.metafields.shopify.suitable-for-skin-type)',
  'UVA protection grade (product.metafields.shopify.uva-protection-grade)',
  'Variant Image', 'Variant Weight Unit', 'Variant Tax Code', 'Cost per item', 'Status',
];

const VENDOR = 'Blesskin';

/**
 * WooCommerce has no equivalent of Shopify's standardized Product Category
 * taxonomy, so this is inferred from the scraped WooCommerce category tags.
 * Priority mirrors the one confirmed example (a sunscreen+cleanser combo was
 * filed under Sunscreen): Sunscreens > Moisturizer > Cleanser > generic.
 */
const CATEGORY_TAXONOMY = [
  ['Sunscreens', 'Health & Beauty > Personal Care > Cosmetics > Skin Care > Sunscreen'],
  ['Moisturizer', 'Health & Beauty > Personal Care > Cosmetics > Skin Care > Moisturizers'],
  ['Cleanser', 'Health & Beauty > Personal Care > Cosmetics > Skin Care > Face Cleansers'],
];
const FALLBACK_CATEGORY = 'Health & Beauty > Personal Care > Cosmetics > Skin Care';

const inferProductCategory = (categories) => {
  const match = CATEGORY_TAXONOMY.find(([tag]) => categories.includes(tag));
  return match ? match[1] : FALLBACK_CATEGORY;
};

const csvField = (value) => {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const money = (value) => (typeof value === 'number' ? value.toFixed(2) : '');

/** First row: every column. Continuation rows: just Handle + image. */
const emptyRow = () => new Array(HEADER.length).fill('');

/** Handle must end in "-blesskin" so it never collides with an existing Shopify handle. */
const shopifyHandle = (product) => `${product.slug}-blesskin`;

const buildMainRow = (product) => {
  const row = emptyRow();
  row[0] = shopifyHandle(product);
  row[1] = product.name;
  row[2] = product.descriptionHtml;
  row[3] = VENDOR;
  row[4] = inferProductCategory(product.categories);
  row[5] = ''; // Type — blank in the reference export
  row[6] = 'Combo'; // Tags — reference export used the category-page tag only
  row[7] = 'true'; // Published
  row[8] = 'Title'; // Option1 Name
  row[9] = 'Default Title'; // Option1 Value
  row[18] = '0.0'; // Variant Grams
  row[19] = 'shopify'; // Variant Inventory Tracker
  row[21] = 'deny'; // Variant Inventory Policy
  row[22] = 'manual'; // Variant Fulfillment Service
  row[23] = money(product.price); // Variant Price
  row[24] = money(product.compareAtPrice); // Variant Compare At Price
  row[25] = 'true'; // Variant Requires Shipping
  row[26] = 'true'; // Variant Taxable
  row[32] = product.images[0] ?? ''; // Image Src
  row[33] = product.images.length > 0 ? '1' : ''; // Image Position
  row[35] = 'false'; // Gift Card
  row[40] = product.shortDescription; // Short Description metafield
  row[54] = 'kg'; // Variant Weight Unit
  row[57] = 'draft'; // Status
  return row;
};

const buildImageRow = (product, imageUrl, position) => {
  const row = emptyRow();
  row[0] = shopifyHandle(product);
  row[32] = imageUrl;
  row[33] = String(position);
  return row;
};

const buildProductRows = (product) => {
  const [, ...extraImages] = product.images;
  const imageRows = extraImages.map((url, i) => buildImageRow(product, url, i + 2));
  return [buildMainRow(product), ...imageRows];
};

export async function generateShopifyCsv(productsJsonPath, outputCsvPath) {
  const { products } = JSON.parse(await readFile(productsJsonPath, 'utf8'));

  const lines = [
    HEADER.map(csvField).join(','),
    ...products.flatMap(buildProductRows).map((row) => row.map(csvField).join(',')),
  ];

  await writeFile(outputCsvPath, `\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');
  return { productCount: products.length, rowCount: lines.length - 1 };
}

const isMainModule = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  const [, , inPath = 'output/products.json', outPath = 'output/shopify-products-export.csv'] = process.argv;
  generateShopifyCsv(inPath, outPath).then(({ productCount, rowCount }) => {
    console.log(`Wrote ${rowCount} rows for ${productCount} products -> ${outPath}`);
  }).catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
