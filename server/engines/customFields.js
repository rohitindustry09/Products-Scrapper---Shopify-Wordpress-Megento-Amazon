/**
 * Two ways to pull spec/feature fields off a product page:
 *
 * 1. Generic auto-detect (default, no config needed) — looks for the common
 *    "Label: Value" shapes stores use:
 *      <li>Dimension: Length:7cm, Width:49cm, Depth:7cm</li>
 *      <tr><th>Material</th><td>Brass</td></tr>   (WooCommerce attributes table)
 *      <dl><dt>Weight</dt><dd>750 Grams</dd></dl>
 *
 * 2. Explicit container classes (what you type in the dashboard's "Custom
 *    field container classes" box) — e.g. "internal-features-list". Every
 *    <li> inside ANY element matching that class is read in full, with no
 *    dropped items: this is what fixes "7-8 fields exist but only 2-5 show
 *    up", which generic auto-detect was doing for two reasons —
 *      a) it silently skipped any <li> that wasn't "Label: value" shaped
 *      b) it deduplicated by label only, so a second "Material:" entry (or
 *         any repeated label) silently overwrote/discarded the first
 *    Explicit mode keeps every <li>, in order, and only disambiguates
 *    identical labels by numbering them (Material, Material (2), ...) so
 *    they still line up as distinct CSV columns.
 */

const collapseWhitespace = (text) => text.replace(/\s+/g, ' ').trim();

// "Label: value" / "Label : value" (note the space-before-colon case from
// the reference markup: "Weight : 750 Grams").
const LABEL_VALUE_LINE = /^([A-Za-z][A-Za-z0-9 /&()+.'-]{1,40}?)\s*:\s*(.+)$/;

const looksLikeLabel = (label) =>
  label.length > 1 && label.length <= 40 && !/^https?:/i.test(label);

// Shipping/returns/size-guide popups reuse the same "Label: value" shape as
// real specs (e.g. "Estimated delivery time: 3-7 business days") and live
// inside these wrappers on most themes — strip them before scanning.
const NOISE_BLOCK_SELECTOR = 'dialog, .drawer, popup-component dialog, [data-popup], .modal, script, style';

const resolveScope = ($, selectors) => {
  const selector = selectors.find((s) => $(s).length > 0);
  const $scope = (selector ? $(selector) : $('body')).clone();
  $scope.find(NOISE_BLOCK_SELECTOR).remove();
  return $scope;
};

/** Appends a de-duplicating {label, value} pair, numbering repeats of the same label. */
function pushField(fields, label, value) {
  const cleanLabel = collapseWhitespace(label);
  const cleanValue = collapseWhitespace(value);
  if (!cleanLabel || !cleanValue) return;

  const priorCount = fields.filter((f) => f.baseLabel === cleanLabel).length;
  fields.push({
    baseLabel: cleanLabel,
    label: priorCount === 0 ? cleanLabel : `${cleanLabel} (${priorCount + 1})`,
    value: cleanValue,
  });
}

function scanListItemsGeneric($, $scope, fields) {
  $scope.find('li').each((_, el) => {
    const text = collapseWhitespace($(el).text());
    const match = text.match(LABEL_VALUE_LINE);
    if (match && looksLikeLabel(match[1])) pushField(fields, match[1], match[2]);
  });
}

function scanAttributeTables($, $scope, fields) {
  $scope.find('table tr').each((_, row) => {
    const $row = $(row);
    const label = $row.find('th').first().text();
    const value = $row.find('td').first().text();
    if (label && value) pushField(fields, label, value);
  });
}

function scanDefinitionLists($, $scope, fields) {
  $scope.find('dl').each((_, dl) => {
    const $dl = $(dl);
    const labels = $dl.find('dt').toArray();
    const values = $dl.find('dd').toArray();
    labels.forEach((dt, i) => {
      if (values[i]) pushField(fields, $(dt).text(), $(values[i]).text());
    });
  });
}

/** Splits "Dimension: 7cm" -> {label, value}; keeps the whole line as the
 *  value (with a positional label) when there's no colon to split on. */
function readEveryListItem($, $container, fields, positionalPrefix) {
  $container.find('li').each((_, el) => {
    const text = collapseWhitespace($(el).text());
    if (!text) return;

    const match = text.match(LABEL_VALUE_LINE);
    if (match && looksLikeLabel(match[1])) {
      pushField(fields, match[1], match[2]);
    } else {
      const position = fields.filter((f) => f.baseLabel.startsWith(positionalPrefix)).length + 1;
      pushField(fields, `${positionalPrefix} ${position}`, text);
    }
  });
}

const toClassSelector = (name) => {
  const trimmed = name.trim().replace(/^\./, '');
  return trimmed ? `.${trimmed}` : null;
};

/**
 * @param {import('cheerio').CheerioAPI} $
 * @param {object} options
 * @param {string[]} options.autoScopeSelectors - fallback scope for generic
 *   auto-detect, tried in order (first match wins). Ignored once
 *   containerClasses finds at least one real match on the page.
 * @param {string[]} options.containerClasses - class names (with or without
 *   a leading ".") typed into the dashboard. When any of these actually
 *   exist on the page, every <li> inside them is captured in full and
 *   generic auto-detect is skipped for those same elements (still runs
 *   elsewhere on the page as a supplement).
 */
export function extractCustomFields($, { autoScopeSelectors = [], containerClasses = [] } = {}) {
  const fields = [];

  const containerSelectors = containerClasses.map(toClassSelector).filter(Boolean);
  const $matchedContainers = containerSelectors.length > 0 ? $(containerSelectors.join(', ')) : $();

  if ($matchedContainers.length > 0) {
    $matchedContainers.each((_, el) => {
      const $container = $(el).clone();
      $container.find(NOISE_BLOCK_SELECTOR).remove();
      readEveryListItem($, $container, fields, 'Feature');
    });
  }

  // Generic auto-detect still runs over the rest of the page — it supplies
  // attribute-table/definition-list fields the explicit classes don't cover,
  // and is the only source when no container classes were given at all.
  const $scope = resolveScope($, autoScopeSelectors);
  if ($matchedContainers.length > 0) $scope.find(containerSelectors.join(', ')).remove();
  scanListItemsGeneric($, $scope, fields);
  scanAttributeTables($, $scope, fields);
  scanDefinitionLists($, $scope, fields);

  return fields.map(({ label, value }) => ({ label, value }));
}

const VIDEO_HOST_PATTERN = /(youtube\.com\/embed|youtu\.be|vimeo\.com|player\.vimeo)/i;

/** Best-effort: <video>/<source> tags plus embedded YouTube/Vimeo iframes. */
export function extractVideoUrls($, scopeSelectors = []) {
  const scopeSelector = scopeSelectors.find((selector) => $(selector).length > 0);
  const $scope = scopeSelector ? $(scopeSelector) : $('body');

  const urls = new Set();

  $scope.find('video[src]').each((_, el) => urls.add($(el).attr('src')));
  $scope.find('video source[src]').each((_, el) => urls.add($(el).attr('src')));
  $scope.find('iframe[src]').each((_, el) => {
    const src = $(el).attr('src');
    if (src && VIDEO_HOST_PATTERN.test(src)) urls.add(src);
  });

  return [...urls].filter(Boolean).map((url) => (url.startsWith('//') ? `https:${url}` : url));
}
