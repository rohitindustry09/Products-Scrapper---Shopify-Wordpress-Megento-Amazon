import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const CSV_COLUMNS = [
  'productId',
  'name',
  'url',
  'price',
  'compareAtPrice',
  'discountPercent',
  'currency',
  'availability',
  'shortDescription',
  'description',
  'categories',
  'tags',
  'imageCount',
  'images',
];

const escapeCsvValue = (value) => {
  if (value === null || value === undefined) return '';
  const text = Array.isArray(value) ? value.join(' | ') : String(value);
  return `"${text.replace(/"/g, '""')}"`;
};

const toCsvRow = (product) =>
  CSV_COLUMNS.map((column) =>
    column === 'imageCount'
      ? escapeCsvValue(product.images.length)
      : escapeCsvValue(product[column]),
  ).join(',');

/** Excel needs the BOM to read ₹ and other UTF-8 characters correctly. */
const toCsv = (products) =>
  `\uFEFF${[CSV_COLUMNS.join(','), ...products.map(toCsvRow)].join('\r\n')}\r\n`;

export async function writeResults({ outputDir, categoryUrl, products, failures }) {
  await mkdir(outputDir, { recursive: true });

  const payload = {
    categoryUrl,
    productCount: products.length,
    failedCount: failures.length,
    scrapedAt: new Date().toISOString(),
    products,
    failures,
  };

  const jsonPath = path.join(outputDir, 'products.json');
  const csvPath = path.join(outputDir, 'products.csv');
  const imagesPath = path.join(outputDir, 'image-urls.txt');

  const imageLines = products.flatMap((product) => product.images);

  await Promise.all([
    writeFile(jsonPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8'),
    writeFile(csvPath, toCsv(products), 'utf8'),
    writeFile(imagesPath, `${[...new Set(imageLines)].join('\n')}\n`, 'utf8'),
  ]);

  return { jsonPath, csvPath, imagesPath, uniqueImageCount: new Set(imageLines).size };
}
