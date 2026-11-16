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
 *    field container classes" box) — e.g. "internal-features-list". EVERYTHING
 *    inside ANY element matching that class is read — <li>, <table> rows, <dl>,
 *    nested <div>/<span> label+value rows, or plain text lines — with no
 *    dropped items: this is what fixes "7-8 fields exist but only 2-5 show
 *    up", which generic auto-detect was doing for two reasons —
 *      a) it silently skipped any <li> that wasn't "Label: value" shaped
 *      b) it deduplicated by label only, so a second "Material:" entry (or
 *         any repeated label) silently overwrote/discarded the first
 *    Explicit mode keeps every <li>, in order, and only disambiguates
 *    identical labels by numbering them (Material, Material (2), ...) so
 *    they still line up as distinct CSV columns.
 */

import { detectMeasurementFields } from './specBlocks.js';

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

const cleanScope = ($, selector) => {
  const $scope = $(selector).first().clone();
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

// ---------- Explicit container classes: read EVERYTHING inside, whatever the tags are ----------
//
// A block can be a <ul>, a <table>, a <dl>, or just nested <div>/<span> "rows" (a label cell and a
// value cell) — themes use all of these. The reader below walks the block and turns each of:
//   <tr> / <dl> pairs          -> label + value
//   a "row" element            -> first cell is the label, the remaining cells are the value
//   any other line of text     -> "Label: value" when it has that shape, else "Feature N"
// Headings, buttons, images and scripts are ignored.

const SKIP_TAGS = new Set([
  'script', 'style', 'noscript', 'svg', 'img', 'picture', 'button', 'select', 'option', 'input', 'textarea',
  'nav', 'iframe', 'video', 'audio', 'canvas', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'thead',
]);
const COLLECTION_TAGS = new Set(['table', 'tbody', 'tfoot', 'ul', 'ol', 'dl', 'select']);
const MAX_ROW_CELLS = 4;
const MAX_LABEL_LENGTH = 60;

const textOf = ($, el) => collapseWhitespace($(el).text());
const elementChildren = ($, el) => $(el).children().toArray().filter((child) => !SKIP_TAGS.has(child.tagName));
const textChildren = ($, el) => elementChildren($, el).filter((child) => textOf($, child));
const ownText = ($, el) =>
  collapseWhitespace(
    $(el).contents().toArray().filter((node) => node.type === 'text').map((node) => node.data).join(' '),
  ).replace(/^[:\-\u2013\s]+|[:\-\u2013\s]+$/g, '');

/** 2-4 cells with text, no loose text of its own, and a short first cell — i.e. "label | value". */
function isRowShape($, el) {
  if (COLLECTION_TAGS.has(el.tagName)) return false;
  const cells = textChildren($, el);
  if (cells.length < 2 || cells.length > MAX_ROW_CELLS) return false;
  if (ownText($, el)) return false;
  const first = textOf($, cells[0]);
  if (/:\s*\S/.test(first)) return false; // "Height: 7 inches" is a whole line, not a label cell
  return first.length <= MAX_LABEL_LENGTH;
}

const containsRow = ($, el) =>
  $(el).find('*').toArray().some((node) => !SKIP_TAGS.has(node.tagName) && isRowShape($, node));

function pushTextLine(fields, text, positionalPrefix) {
  if (!text) return;
  const match = text.match(LABEL_VALUE_LINE);
  if (match && looksLikeLabel(match[1])) {
    pushField(fields, match[1], match[2]);
    return;
  }
  const position = fields.filter((f) => f.baseLabel.startsWith(positionalPrefix)).length + 1;
  pushField(fields, `${positionalPrefix} ${position}`, text);
}

function visitNode($, el, fields, positionalPrefix) {
  const tag = el.tagName;
  if (!tag || SKIP_TAGS.has(tag)) return;

  if (tag === 'tr') {
    const cells = $(el).children('th, td').toArray().filter((cell) => textOf($, cell));
    if (cells.length >= 2) pushField(fields, textOf($, cells[0]), cells.slice(1).map((cell) => textOf($, cell)).join(' '));
    else if (cells.length === 1) pushTextLine(fields, textOf($, cells[0]), positionalPrefix);
    return;
  }

  if (tag === 'dl') {
    const terms = $(el).children('dt').toArray();
    const defs = $(el).children('dd').toArray();
    terms.forEach((dt, i) => { if (defs[i]) pushField(fields, textOf($, dt), textOf($, defs[i])); });
    return;
  }

  if (isRowShape($, el) && !containsRow($, el)) {
    const cells = textChildren($, el);
    pushField(fields, textOf($, cells[0]), cells.slice(1).map((cell) => textOf($, cell)).join(' '));
    return;
  }

  const withText = textChildren($, el);
  const isLeaf = withText.length === 0 || (ownText($, el) && !withText.some((child) => !INLINE_TAGS.has(child.tagName)));
  if (isLeaf) {
    pushTextLine(fields, textOf($, el), positionalPrefix);
    return;
  }

  const loose = ownText($, el);
  if (loose) pushTextLine(fields, loose, positionalPrefix);
  elementChildren($, el).forEach((child) => visitNode($, child, fields, positionalPrefix));
}

const INLINE_TAGS = new Set([
  'a', 'abbr', 'b', 'bdi', 'br', 'cite', 'code', 'em', 'i', 'mark', 's', 'small', 'span', 'strong', 'sub', 'sup', 'u', 'time',
]);

function readContainerContent($, $container, fields, positionalPrefix) {
  $container.each((_, el) => visitNode($, el, fields, positionalPrefix));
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
    // A class repeated on nested elements would be read twice; keep only the outermost matches.
    const joined = containerSelectors.join(', ');
    $matchedContainers.filter((_, el) => $(el).parents(joined).length === 0).each((_, el) => {
      const $container = $(el).clone();
      $container.find(NOISE_BLOCK_SELECTOR).remove();
      readContainerContent($, $container, fields, 'Feature');
    });
  }

  // Generic auto-detect still runs over the rest of the page — it supplies
  // attribute-table/definition-list fields the explicit classes don't cover,
  // and is the only source when no container classes were given at all.
  //
  // EVERY scope that exists on the page is scanned, narrowest first, not just the first
  // one that matches. Themes often keep the "Specifications" table in its own section
  // (outside the main product box), so stopping at the first match missed it entirely.
  // A label+value pair already found in an earlier scope or list is not added twice.
  const scopes = autoScopeSelectors.filter((selector) => $(selector).length > 0);
  if (scopes.length === 0) scopes.push('body');

  const seen = new Set(fields.map((f) => `${f.baseLabel}\u0000${f.value}`));
  for (const selector of scopes) {
    const $scope = cleanScope($, selector);
    if ($matchedContainers.length > 0) $scope.find(containerSelectors.join(', ')).remove();

    const found = [];
    scanListItemsGeneric($, $scope, found);
    scanAttributeTables($, $scope, found);
    scanDefinitionLists($, $scope, found);

    for (const { baseLabel, value } of found) {
      const key = `${baseLabel}\u0000${value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pushField(fields, baseLabel, value);
    }
  }

  // Measurement block (Height / Width / Weight ...): found by pattern, so no class name is needed. It's read as a
  // whole, wherever on the page it sits, and anything already captured above isn't listed twice.
  const measurementFields = detectMeasurementFields($, (block) => {
    const read = [];
    const $block = $(block).clone();
    $block.find(NOISE_BLOCK_SELECTOR).remove();
    readContainerContent($, $block, read, 'Feature');
    return read.map(({ label, value }) => ({ label, value }));
  });
  for (const { label, value } of measurementFields) {
    if (fields.some((f) => f.baseLabel.toLowerCase() === label.toLowerCase())) continue; // already captured: first source wins
    pushField(fields, label, value);
  }

  return fields.map(({ label, value }) => ({ label, value }));
}

const VIDEO_HOST_PATTERN = /(youtube\.com\/embed|youtu\.be|vimeo\.com|player\.vimeo)/i;

/** Best-effort: <video>/<source> tags plus embedded YouTube/Vimeo iframes. */
export function extractVideoUrls($, scopeSelectors = []) {
  const selectors = scopeSelectors.filter((selector) => $(selector).length > 0);
  if (selectors.length === 0) selectors.push('body');

  const urls = new Set();
  for (const selector of selectors) {
    const $scope = $(selector).first();
    $scope.find('video[src]').each((_, el) => urls.add($(el).attr('src')));
    $scope.find('video source[src]').each((_, el) => urls.add($(el).attr('src')));
    $scope.find('iframe[src]').each((_, el) => {
      const src = $(el).attr('src');
      if (src && VIDEO_HOST_PATTERN.test(src)) urls.add(src);
    });
  }

  return [...urls].filter(Boolean).map((url) => (url.startsWith('//') ? `https:${url}` : url));
}
