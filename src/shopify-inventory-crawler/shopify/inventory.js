import * as cheerio from 'cheerio';

/**
 * Determines whether a product's exact stock quantity is publicly exposed,
 * checking every legitimate surface a browser actually receives:
 *
 *   1. Catalog/variant JSON (`/products.json`, `/products/{handle}.js`)
 *   2. JSON-LD (`<script type="application/ld+json">`)
 *   3. Embedded structured data (`<script type="application/json">` blocks
 *      some themes use for cart/product widgets)
 *   4. Inline `window.X = {...}` / `var product = {...}` assignments
 *   5. Rendered text near the buy box ("Only 3 left in stock")
 *
 * Verified against a real store (bhunes.com) while building this. Results
 * vary per product, which is the whole point of checking all five surfaces
 * rather than assuming one:
 *   - `/products.json` and `/products/{handle}.js` never go past
 *     `inventory_management`/`inventory_policy` (whether/how stock is
 *     tracked, not the number) — true on every product checked.
 *   - JSON-LD and embedded `<script type="application/json">` blocks DO
 *     exist on most product pages (Shopify's own analytics/Product schema
 *     blocks), but their `offers` object only carries `availability`
 *     ("InStock"/"OutOfStock"), never a quantity — so these sources still
 *     resolve to nothing on every product checked, just not because the
 *     blocks are absent.
 *   - Rendered text is the one surface that DOES vary: most products have
 *     no such text, but a product with Shopify's built-in low-stock
 *     countdown enabled renders a real, Liquid-templated
 *     `variant__countdown` block ("Hurry, Only 1 Left!") elsewhere in the
 *     page — confirmed live on handcrafted-brass-kamandalu. That number
 *     comes from the same `inventory_quantity` the JSON API withholds; the
 *     theme just chooses to print it below a threshold. This is why the
 *     rendered-text scan covers the whole product-content area rather than
 *     being scoped to just the buy-box form (an earlier, narrower version
 *     of this scan missed that exact widget).
 * Bottom line: Shopify's Admin API is the only source of
 * `inventory_quantity`, gated behind merchant auth, and the storefront
 * never receives it directly — but a theme *can* choose to render it as
 * plain text once available drops low, and that text is genuinely public.
 * This module's job is to check for that per product, not to assume either
 * way.
 *
 * Field names it recognizes as a genuine count (case-insensitive, and only
 * when the value is a non-negative integer): inventory_quantity,
 * inventoryQuantity, quantity, inventory, stock. `available`,
 * `inventory_policy`, and `inventory_management` are read too, but only as
 * *metadata* about tracking — never treated as a count.
 */

const QUANTITY_KEY_PATTERN = /^(inventory_quantity|inventoryquantity|quantity|inventory|stock)$/i;
const MAX_JSON_WALK_DEPTH = 6;

const isPlainNonNegativeInt = (value) => Number.isInteger(value) && value >= 0;

/** Recursively searches a parsed JSON value for the first quantity-shaped key. */
function findQuantityKey(value, depth = 0) {
  if (depth > MAX_JSON_WALK_DEPTH || value === null || typeof value !== 'object') return null;

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findQuantityKey(item, depth + 1);
      if (found !== null) return found;
    }
    return null;
  }

  for (const [key, val] of Object.entries(value)) {
    if (QUANTITY_KEY_PATTERN.test(key) && isPlainNonNegativeInt(val)) {
      return { key, value: val };
    }
  }
  for (const val of Object.values(value)) {
    const found = findQuantityKey(val, depth + 1);
    if (found !== null) return found;
  }
  return null;
}

function tryParseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** `<script type="application/ld+json">` and any `<script type="application/json">` blocks. */
function scanScriptJsonBlocks($) {
  const candidates = $('script[type="application/ld+json"], script[type="application/json"]');
  for (const el of candidates.toArray()) {
    const parsed = tryParseJson($(el).contents().text());
    if (!parsed) continue;
    const found = findQuantityKey(parsed);
    if (found) return { ...found, source: 'embedded_json' };
  }
  return null;
}

// Matches "var product = {...};" / "window.product = {...};" style assignments —
// deliberately requires the object literal to start right after `=` and be
// terminated by `;` on otherwise-plain script text, so we don't try to parse
// arbitrary JS as JSON.
const INLINE_ASSIGNMENT_PATTERN = /(?:window\.\w+|var\s+\w+|let\s+\w+|const\s+\w+)\s*=\s*(\{[\s\S]*?\});/g;

function scanInlineScriptAssignments($) {
  const scripts = $('script:not([src])');
  for (const el of scripts.toArray()) {
    const text = $(el).contents().text();
    if (!text.includes('product')) continue; // cheap pre-filter before regex/parse work

    let match;
    // eslint-disable-next-line no-cond-assign
    while ((match = INLINE_ASSIGNMENT_PATTERN.exec(text)) !== null) {
      const parsed = tryParseJson(match[1]);
      if (!parsed) continue;
      const found = findQuantityKey(parsed);
      if (found) return { ...found, source: 'embedded_script_variable' };
    }
  }
  return null;
}

// Covers the whole product-content area, not just the buy-box form: a
// store's real, Liquid-rendered low-stock widget (e.g. a `variant__countdown`
// block saying "Hurry, Only 1 Left!") commonly sits as its own block
// elsewhere on the page, not nested inside the add-to-cart form — confirmed
// against a live product (bhunes.com/products/handcrafted-brass-kamandalu)
// while building this. An earlier, buy-box-only version of this scan missed
// it entirely. Stripping <script>/<style>/<noscript> is the real defense
// against false positives (their raw text content leaks into cheerio's
// .text()); HTML comments are already excluded by .text() on their own, so
// no further scope-narrowing is needed to avoid matching library comments.
const PRODUCT_CONTENT_SELECTORS = ['.product__content', '.product-single', 'main'];
const RENDERED_TEXT_PATTERN = /\bonly\s+(\d+)\s+left\b|\b(\d+)\s+(?:item|unit)?s?\s*(?:left|available)\s*(?:in stock)?\b/i;

function scanRenderedText($) {
  const $scope = PRODUCT_CONTENT_SELECTORS.map((s) => $(s)).find(($el) => $el.length > 0) ?? $('body');

  const $clean = $scope.clone();
  $clean.find('script, style, noscript').remove();
  const match = $clean.text().match(RENDERED_TEXT_PATTERN);
  if (!match) return null;

  const value = Number.parseInt(match[1] ?? match[2], 10);
  return isPlainNonNegativeInt(value) ? { key: 'rendered_text', value, source: 'rendered_dom' } : null;
}

/** Fields present in the catalog/variant JSON — metadata only, never a count. */
function readInventoryMetadata(variant) {
  return {
    inventoryManagement: variant?.inventory_management ?? null,
    inventoryPolicy: variant?.inventory_policy ?? null,
    available: variant?.available ?? null,
  };
}

/**
 * @param {object} variant - a raw Shopify variant object (from catalog JSON)
 * @param {string|null} html - the product page's rendered HTML, if fetched
 * @returns {{ available: boolean|null, quantity: number|null, quantitySource: string, metadata: object }}
 */
export function detectInventory(variant, html) {
  const metadata = readInventoryMetadata(variant);
  const available = metadata.available;

  // A confirmed unavailable variant has a known quantity: zero. That's a
  // genuine fact from the storefront (available: false), not a guess.
  if (available === false) {
    return { available, quantity: 0, quantitySource: 'public_storefront', metadata };
  }

  if (!html) {
    return { available, quantity: null, quantitySource: 'not_checked', metadata };
  }

  const $ = cheerio.load(html);
  const found = scanScriptJsonBlocks($) ?? scanInlineScriptAssignments($) ?? scanRenderedText($);

  if (found) {
    return { available, quantity: found.value, quantitySource: 'public_storefront', metadata };
  }
  return { available, quantity: null, quantitySource: 'not_publicly_exposed', metadata };
}
