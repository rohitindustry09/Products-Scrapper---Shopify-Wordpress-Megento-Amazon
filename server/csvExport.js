const STANDARD_COLUMNS = [
  'platform', 'productId', 'name', 'url', 'sku',
  'price', 'compareAtPrice', 'availability', 'stockQuantity', 'vendor',
  'categories', 'tags', 'shortDescription', 'description',
  'imageCount', 'images', 'videoCount', 'videos',
];

// All custom/spec fields land in this one column instead of one column per
// field \u2014 a product with 5 custom fields would otherwise force every other
// product's row to carry 5 mostly-empty cells too, and the column set shifts
// per job depending on what happened to be found. One column, one line per
// field, reads the same in Excel as the "Label: value" pills in the dashboard.
const CUSTOM_FIELDS_COLUMN = 'customFields';

const escapeCsv = (value) => {
  if (value === null || value === undefined) return '';
  const text = Array.isArray(value) ? value.join(' | ') : String(value);
  return `"${text.replace(/"/g, '""')}"`;
};

const stripHtml = (html) => (html ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

/** "LABEL: value" per line, one cell \u2014 optionally filtered to just the requested field names. */
function formatCustomFieldsCell(product, requestedFields) {
  const fields = product.customFields ?? [];
  const filtered = requestedFields?.length > 0
    ? fields.filter((f) => requestedFields.some((r) => r.toLowerCase() === f.label.toLowerCase()))
    : fields;
  return filtered.map((f) => `${f.label}: ${f.value}`).join('\n');
}

/** Produces a UTF-8 (BOM) CSV string for a job's scraped products. */
export function buildJobCsv(job) {
  const header = [...STANDARD_COLUMNS, CUSTOM_FIELDS_COLUMN];

  const rows = job.products.map((product) => {
    const standard = STANDARD_COLUMNS.map((column) => {
      if (column === 'imageCount') return product.images?.length ?? 0;
      if (column === 'videoCount') return product.videos?.length ?? 0;
      if (column === 'description') return stripHtml(product.descriptionHtml);
      return product[column];
    });
    const custom = formatCustomFieldsCell(product, job.requestedFields);
    return [...standard, custom].map(escapeCsv).join(',');
  });

  return `\uFEFF${[header.map(escapeCsv).join(','), ...rows].join('\r\n')}\r\n`;
}
