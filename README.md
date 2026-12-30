# Blesskin Product Scraper

Scrapes every product in a blesskin.in WooCommerce category and extracts name,
descriptions, price, compare-at price and all gallery image links.

This repo also has a general-purpose **[scraping dashboard](#dashboard)** that
works against *any* Shopify or WooCommerce store, not just blesskin.in —
see below.

## Usage

```bash
npm install
npm start
```

Scrape a different category, or write elsewhere:

```bash
node src/index.js https://blesskin.in/product-category/sunscreens/ --out=output/sunscreens
```

## Shopify export

Convert the scraped data into a Shopify-import-ready CSV — same 58-column
layout as a real `products_export` file (one row per product, plus one
continuation row per extra image):

```bash
npm run shopify-export
```

Reads `output/products.json` (run `npm start` first) and writes
`output/shopify-products-export.csv`.

Not everything in a Shopify export exists on the WooCommerce site, so these
columns are intentionally left blank rather than guessed: Variant SKU,
Variant Inventory Qty, Cost per item, SEO Title/Description, Badges, Product
rating count, and all `shopify.*` metafields (ingredients, cosmetic function,
PA rating, material, etc.). `Product Category` is inferred from the scraped
WooCommerce categories (Sunscreens > Moisturizer > Cleanser priority) since
WooCommerce has no equivalent of Shopify's taxonomy tree — spot-check it
before import.

## Output (`output/`)

| File | Contents |
|------|----------|
| `products.json` | Full structured data + any failures |
| `products.csv` | Flat spreadsheet view (UTF-8 BOM, opens in Excel) |
| `image-urls.txt` | De-duplicated list of every image URL |

## Fields per product

`productId`, `name`, `url`, `slug`, `shortDescription`, `description`,
`descriptionHtml`, `currency`, `price`, `compareAtPrice`, `discountPercent`,
`onSale`, `availability`, `categories`, `tags`, `images`, `scrapedAt`.

Products not on sale have `compareAtPrice: null` — WooCommerce renders the
strikethrough `<del>` only when a sale price exists.

## Layout

| File | Role |
|------|------|
| `src/config.js` | URLs, timeouts, concurrency, politeness delay |
| `src/http.js` | Fetch with timeout + exponential-backoff retries |
| `src/category.js` | Walks category pages, collects unique product URLs |
| `src/product.js` | Parses a product page into a data object |
| `src/parse-price.js` | Normalises `<del>`/`<ins>` price markup |
| `src/output.js` | Writes JSON / CSV / image list |
| `src/index.js` | CLI entry point |

## Dashboard

A local web UI for scraping **any** Shopify or WooCommerce store — not just
blesskin.in. Two panels, one per platform:

```bash
npm run dashboard      # Next.js dev server
npm run build && npm start   # production build
```

Opens at `http://localhost:4173` (the browser extension is pointed at that port).

**Whole Shopify store through your browser:** if a store answers the server with `429`, open the store in your browser, click the extension and choose **Scrape the entire store**. It reads the store's public product list from your tab and sends it to the dashboard as a finished job (up to 20,000 products).

**Arrange photos** (button on a finished job, opens in a new tab): one row per product with its number and SKU.
Drag photos to reorder them within their row (arrow keys also work), preview with the eye button, undo / redo,
and Save (Ctrl+S). Download ZIP gives `<site>.zip` with `SKU or title/1.jpg, 2.jpg ...` in the order on screen.
The order is stored in `output/arrangements/`. **Add photo** at the end of a row picks pictures from your computer (JPG, PNG, WebP, GIF or AVIF, up to 20 MB); they are stored in `output/uploads/`. The bin button on a photo leaves it out, after a confirmation, and the numbers close up. Both can be undone, and both apply to the Arrange page's ZIP only.

**Find size photos** (on the Arrange page) marks photos that show measurements in green. Each photo is checked on the server for ruler lines, then for a printed size such as `14CM`; nothing is sent to an outside service. Results are remembered in `output/size-photos/`.

**Media from CSV** (sidebar, or the extension's results page): pick a products CSV (the extension's or the
dashboard's *Export CSV*, or a Shopify import file) and download every product's images as one ZIP, optionally converted
(format, quality, size cap, resize, rename). There is no limit on products or images: the ZIP streams to disk through a
plain form post to `POST /api/media/convert`; `POST /api/media/preview` checks the file first.

The dashboard is a **Next.js (App Router) + React + TypeScript** app. The previous
Express + vanilla-JS version is kept in `legacy/` and still runs with `npm run legacy`.

**Per panel you choose:**
- **Entire store** — every product (Shopify: paginates `/products.json`;
  WooCommerce: tries the REST API first, falls back to crawling `/shop/`).
- **Specific URL** — a single collection (Shopify, e.g.
  `/collections/brass-pooja-articles`) or category/shop archive page
  (WooCommerce, e.g. `/product-category/combo/`).
- **Custom data fields** — a plain-text box, one field name per line (e.g.
  `Dimension`, `Material`, `Weight`, `Package Contents`). The scraper
  generically detects "Label: Value" pairs on each product page — `<li>`
  spec lists, WooCommerce attribute tables, `<dl>` definition lists — and
  pulls out whichever of your requested names it finds. Leave it blank to
  capture every such pair it can find instead of filtering to a list.
- **Custom field container classes** *(optional)* — if the generic detector
  is missing fields on a particular theme, type the class name of the block
  that wraps them (e.g. `internal-features-list`), one per line or
  comma-separated. Every `<li>` inside any element with that class is then
  read in full — no item is skipped, and repeated labels (two `Material:`
  entries, etc.) are numbered (`Material`, `Material (2)`) instead of one
  overwriting the other. This is the fix for "7-8 fields exist on the page
  but only 2-5 show up": the generic detector was silently dropping
  duplicate-labeled and colon-less `<li>` items; pointing it at the exact
  container class bypasses that.

**Always captured** regardless of the textarea: product name, full
description, price, compare-at price, SKU, stock status, categories/tags,
every gallery image URL, and any `<video>`/YouTube/Vimeo embeds on the page.

**Results** show as a paginated card grid in buckets of 50 (1–50, 51–100,
…), with live progress while a job runs, a history of past jobs, and a
**CSV export** per job (standard columns + one column per custom field
actually found).

**Cached results** — click **Test URL** and, if that exact platform +
mode + URL was already scraped successfully before, a banner offers
**"Load cached results"** instead of re-scraping from scratch (a trivial
`www.`/trailing-slash difference still matches the same cache entry).
Finished jobs are persisted to `output/jobs/*.json` and reloaded back into
memory on server startup (`server/store.js#loadPersistedJobs`), so the
cache survives a restart — a 3280-product whole-store job doesn't have to
be re-run just because the dashboard process restarted. Backed by `GET
/api/jobs/cache-check?platform=&mode=&url=`.

A **"Use cached results if available"** checkbox on every panel (checked
by default) makes this automatic on **Start scraping** itself, not just on
Test URL — the same cache-check runs on submit, and a hit loads the cached
job directly without ever calling `/api/scrape`. Untick it to always force
a fresh scrape, ignoring any cache. Verified with a real request-spy: with
the box checked, submitting a URL that was already scraped never issues an
`/api/scrape` call at all; unchecked, it does every time.

## Per-product cache (`server/productCache.js`)

A second, independent cache layer — the one above skips re-running an
*entire finished job*; this one skips re-fetching *individual products*,
even inside a brand-new job, and even one that was only partially
completed because it hit a rate limit last time (exactly the "474/3280
scraped, 1 failed on a 429" scenario). Every product is written to disk
the moment it's successfully scraped (batched every 25 products, plus
always at job end — not just on completion, since a job that dies from a
fatal error or a server crash still keeps everything flushed so far). A
product that fails is never cached, so it's always retried; nothing is
silently treated as "known" just because a sibling product succeeded.

One JSON file per platform+site (`output/product-cache/<platform>__<site>.json`),
loaded from disk on first access and never cleared by a restart. Verified
with a real simulated crash: a Shopify job killed abruptly at 87/596
scraped had already flushed 75 to disk; a fresh job for the same
collection afterward resolved all previously-cached products with zero
new requests, then continued fetching only what was still missing.

**A real bug found and fixed while verifying this:** the concurrency
runner's politeness delay (meant to space out real requests to the target
site) was firing after cache hits too, throttling a fully-cached resume
down to roughly the same pace as a cold run — 13 products in 3 seconds
measured before the fix, **280 in 3 seconds** after it. Each worker now
reports whether it actually made a network request; the delay only
applies when one did.

**Stock status badge** — each card shows a colored badge in the top-right
corner of the image: green for in stock, red for out of stock. When a store
also happens to print a real number ("7 in stock", "Only 3 left"), the badge
shows that too (e.g. "7 in stock"); otherwise it just says "In stock".

> **Why quantities are sometimes missing:** Shopify's public `/products.json`
> API deliberately never exposes inventory counts — that's private business
> data, only visible to the store owner. But a theme can still choose to
> *render* a real, Liquid-templated low-stock widget once a variant drops
> below a threshold (e.g. bhunes.com's "Hurry, Only 1 Left!" block) —
> `extractStockQuantityHint` in [server/engines/shopify.js](server/engines/shopify.js)
> catches that text anywhere in the product's content area (confirmed live:
> ~38% of a real 173-product sample had a real number this way). Products
> with plenty of stock simply don't trigger that widget, so `stockQuantity`
> stays `null` for those — that's genuinely no number being shown, not a
> missed one. WooCommerce only prints a number when the store owner turns on
> "display stock quantity" in settings; blesskin.in doesn't. Either way, the
> badge always shows in-stock/out-of-stock.

**Failed products** — if any products fail to scrape (rate limits, 404s,
timeouts), the red "N failed — view" stat next to the progress bar becomes
clickable. It opens a list of every failed product with its exact error
message (e.g. `HTTP 429 Too Many Requests for .../products/x.json`), scrollable
and updating live as the job keeps running. The job history list also flags
jobs with failures inline (`3 failed`) so you don't have to reopen a job to
notice. Backed by `GET /api/jobs/:id/failures`.

Besides the generic CSV above, every job also has an **"Export as Shopify
Import"** button — [`server/shopifyImportCsv.js`](server/shopifyImportCsv.js)
reshapes that same job's products (from *any* of the three platforms) into
Shopify's real `products_export` column layout, so it can be imported
straight into a Shopify store's product catalog:

| Column | Source |
|---|---|
| `Handle` | The platform's own handle/slug when present (Shopify, WordPress); parsed from the product URL for Magento (which has neither), slugified from the title as a last resort |
| `Title`, `Body (HTML)`, `Vendor` | Scraped name / description / vendor |
| `Tags` | Scraped tags if any exist; otherwise the scraped **categories, comma-separated and lowercased** |
| `Image Src` / `Image Position` | One row per image, matching Shopify's own multi-row-per-image import format |
| `Variant Price` / `Variant Compare At Price` | Scraped price / compare-at price |
| `Additional Details (product.metafields.custom.additional_details)` | Every scraped custom/spec field, one `Label: value` per line, in **one column** — formatted as a Shopify metafield import column. To make it actually import, create a matching metafield definition first: Shopify admin → Settings → Custom data → Products → Add definition → namespace `custom`, key `additional_details`, type **Multi-line text**. |
| Everything else (Product Category taxonomy, SEO fields, barcodes, cost, store-specific metafields like "Bat material") | Left blank — not guessed |

Constants matching every row of a real Shopify export (`Published: true`,
`Option1 Name/Value: Title`/`Default Title`, `Variant Grams: 0.0`,
`Inventory Tracker: shopify`, `Status: active`, etc.) are filled the same
way as the dedicated blesskin.in exporter above. Verified against all three
platforms live: WordPress (handle from slug, real tags), Magento (handle
parsed from URL, tags correctly fell back to `gear, accessories, bat grips`
since that store has no tag data, all 7 custom fields landed in one cell),
and Shopify (native handle, real tags).

**250-image cap:** Shopify hard-rejects any product row range past 250
media rows ("Limit of 250 media per product reached") — confirmed against
a real import, where 5 of 633 products failed for exactly this reason (all
cricket helmets whose merchant uploaded a full, genuinely distinct photo
set per color, some past 300 images). The Shopify-import file now caps
each product at its first 250 images; the regular CSV export is
unaffected and still carries every image found. Which products (if any)
got capped shows as a warning banner under the export buttons once a job
finishes, and is also available at `GET
/api/jobs/:id/export-shopify/capped-products`.

## Media export (`server/mediaExport.js`)

A third export button, **"Export Media (ZIP)"**, downloads every scraped
product's images as a ZIP — works for any platform's job, not just
Shopify. Layout:

```
<site-domain>/
  <SKU (or productId/handle/slug/name if no SKU)>/
    image-1.jpg
    image-2.jpg
    ...
```

Downloads run with bounded concurrency (24 at a time — raised from an
initial 6 after it was reported as slow; see below) rather than one giant
burst, and a failed image doesn't fail the whole export — it's recorded in
a `_failed-downloads.txt` manifest at the ZIP root instead, so nothing
silently goes missing without a trace. Verified live: a 60-product Magento
category (658 images, real SKU folder names) produced a 64MB ZIP with only
2 transient network failures, both correctly logged rather than aborting
the export; a 10-product WordPress job (no SKU data on that theme)
correctly fell back to productId-named folders.

**A real bug found and fixed while building this:** the response stream
crashed the whole dashboard server when a client disconnected mid-download
(an unhandled `res`/`archive` stream error) — every other in-progress job
would have died with it. Fixed with explicit `res.on('error'/'close', ...)`
handling that cancels in-flight downloads instead of writing to a dead
connection, plus a process-level `uncaughtException`/`unhandledRejection`
safety net in `server/app.js` so a bug in one request can no longer take
the whole server down for everyone else using it.

**Cover-image filtering:** some stores publish an unsuffixed "cover" photo
alongside numbered gallery variants of the same base name — e.g.
`BHU5661A.jpg` plus `BHU5661A_1.jpg`, `BHU5661A_2.jpg`, ... — confirmed
live on bhunes.com, where both turned out to be genuinely different real
photos (a lifestyle shot vs. a plain studio shot), not a duplicate. By
request, the ZIP export drops the bare cover whenever numbered siblings
exist for it, keeping only the counted ones. This only fires when that
exact grouping is present for a product — a product with a single
un-suffixed photo and no numbered siblings, or one from a store that
doesn't use this naming convention at all, is left completely untouched,
so the filter can never empty a product's image list outright. Verified
directly against the real product: input `BHU5661A.jpg` + `_1`…`_5` →
output `_1`, `_2`, `_5` in the ZIP (`_3`/`_4` hit an unrelated slow-CDN
timeout on Shopify's side, correctly caught by the existing failure
manifest rather than breaking the run).

### How it works

| File | Role |
|------|------|
| `app/` | Next.js App Router: `page.tsx` (scraper), `inventory/page.tsx`, `api/**/route.ts` (one-line wrappers), `styles/` |
| `components/` | React UI: `AppShell`, `scraper/*`, `inventory/*` |
| `lib/` | `runtime.ts` (single shared server instance), `route.ts` (route wrapper), API client, hooks, types |
| `server/handlers.js` | Every `/api` endpoint (`scrape`, `jobs/:id`, `results`, `export*`, `probe`, `import`, inventory…) |
| `server/routes.js`, `server/app.js` | Legacy Express router/server (only used by `npm run legacy`) |
| `server/jobRunner.js` | Runs a scrape job with bounded concurrency, tracks progress |
| `server/store.js` | In-memory job registry + persists finished jobs to `output/jobs/*.json` |
| `server/engines/shopify.js` | `/products.json` + `/collections/*/products.json` discovery, per-product JSON + HTML fetch |
| `server/engines/wordpress.js` | WP REST API + generic WooCommerce archive/product-page crawling |
| `server/engines/customFields.js` | Generic "Label: Value" detector (`<li>`, attribute tables, `<dl>`) with popup/dialog noise stripped out |
| `server/csvExport.js` | Builds the per-job CSV, standard columns + discovered custom-field columns |
| `public/` | Static assets: favicon and the `js/` enhancement scripts (Appearance panel, sliding tabs) |

### Notes on the scraping approach

- **Shopify** uses the storefront's public `/products.json` JSON API for
  structured data (reliable name/price/SKU/images) plus a page-HTML fetch
  per product for theme-injected content (custom spec lists, videos) that
  never appears in that JSON.
- **WooCommerce** has no equivalent public JSON API by default, so it tries
  the WordPress REST API (`/wp-json/wp/v2/product`) — this is what
  blesskin.in exposes — and falls back to crawling the paginated shop/category
  archive when that's unavailable or blocked. Before doing either, it now
  fingerprints the site (WordPress markers, or Shopify/Magento/PrestaShop/
  BigCommerce/Wix/Squarespace/Shopware/OpenCart signals) and fails
  immediately with a clear "this looks like **X** instead" message rather
  than guessing shop paths that 404 on a platform it was never going to be
  able to scrape.
- **Custom WooCommerce themes** sometimes drop the standard WooCommerce
  classes entirely (title, gallery, description) — confirmed live on the
  CiYaShop/WPBakery theme (`rnslarsonscricket.com`), whose product `<h1>`
  had no class at all, gallery images sat under `.ciyashop-product-gallery__image`
  instead of `.woocommerce-product-gallery__image`, and the description
  lived in a WPBakery tab under `.woocommerce_product_description`. Each
  extractor now falls back through known theme variants and, for the
  title, to any bare `<h1>` as a last resort — a product page has exactly
  one.
- **"Ignore invalid SSL certificate"** — an opt-in checkbox on the
  WordPress panel only, off by default. Confirmed on a real broken site: a
  shared-hosting AutoSSL misconfiguration where the certificate served for
  the main domain was actually issued for `mail.<domain>`, so every
  standard client (including this scraper) refused the TLS handshake. With
  the checkbox unchecked, that site correctly fails with an explanation;
  checked, it explicitly skips certificate validation *for that one scrape
  run only* via a scoped `undici` dispatcher — never a global change to
  how the scraper trusts every other site.
- **Magento** uses the storefront's public `/graphql` API — the same
  unauthenticated endpoint the store's own frontend calls to render pages.
  One query returns the full product record (name, description, pricing
  with compare-at, every image, categories) in pages of 50, so a 633-product
  store's entire catalog comes back with barely a dozen requests total; a
  live product page is only fetched when a custom container class is given
  and isn't already covered by the description HTML. It also probes which
  stock fields (`stock_status`, `only_x_left_in_stock`) a given store's
  GraphQL schema actually exposes before querying them, since that varies
  by Magento version/install — verified live: dsc-cricket.com's schema
  exposes neither, so `availability`/`stockQuantity` correctly come back
  `null` there rather than a guess.
  **Image gotcha found and fixed:** GraphQL's `image`/`media_gallery` URLs
  point at a specific pre-resized cache variant
  (`.../product/cache/<hash>/e/x/file.jpg`); when a store hasn't "warmed"
  that exact size for a given photo, Magento's image server silently
  returns its branded placeholder instead of erroring — confirmed live,
  where every affected product resolved to the exact same 3.6KB placeholder
  under one shared cache hash, despite each returning `HTTP 200`. The fix
  strips the `/cache/<hash>/` segment to hit the always-present original
  file directly; verified across a full 633-product scrape with zero
  remaining placeholder paths afterward.
- All three engines retry on `429`/5xx with backoff (honoring `Retry-After`
  when the server sends one) and run a handful of requests concurrently
  rather than hammering the target site — verified against a 596-product
  live Shopify collection and a 633-product live Magento store, both with
  zero failures.

## Shopify inventory-quantity crawler (`src/shopify-inventory-crawler/`)

A standalone, reusable module set that answers one specific question per
product: **does this Shopify storefront publicly expose the exact stock
count, or only in-stock/out-of-stock?** It's separate from the dashboard
above so it can be dropped into another Node.js project on its own.

```bash
npm run inventory-crawl -- https://bhunes.com/collections/brass-pooja-articles
```

### The honest answer on quantities

Shopify's public storefront (the only thing this module ever touches) does
not include `inventory_quantity` — that's private merchant data, visible
only through the authenticated Admin API, which this module never calls.
Verified directly against a live store while building this: no quantity
field in `/products.json`, none in `/products/{handle}.js`, no JSON-LD
block, zero embedded `<script type="application/json">` blocks, and no
"N left"/"N in stock" text anywhere in the rendered page. So on the large
majority of stores, every result correctly comes back as:

```json
{ "available": true, "quantity": null, "quantitySource": "not_publicly_exposed" }
```

A confirmed **out-of-stock** variant is the one case with a genuinely known
quantity — Shopify does tell you that — so it's honestly reported as:

```json
{ "available": false, "quantity": 0, "quantitySource": "public_storefront" }
```

If a store's theme *does* embed a real count somewhere (JSON-LD, an
embedded script block, or literal "Only N left" text near the buy button),
[`shopify/inventory.js`](src/shopify-inventory-crawler/shopify/inventory.js)
detects it from all five surfaces and reports `quantitySource:
"public_storefront"` with the real number.

### What it does NOT do

No Admin API, no API keys/credentials, no IP or proxy rotation, no CAPTCHA
or auth bypass — only requests a normal browser makes to the public
storefront, at a deliberately polite rate.

### Efficiency

The catalog endpoint (`/products.json` or `/collections/<handle>/products.json`)
already returns the full product record — title, description, every
variant's price/compare-at-price/SKU, every image — so discovering **596
products took exactly 3 requests** (250+250+96, paginated) in live testing.
A product page is only fetched at all when a variant might be in stock
(a confirmed out-of-stock variant is already known to be quantity 0, no
fetch needed) and only when its catalog `updated_at` has changed since the
last run (incremental crawling, on by default).

### Architecture

| Path | Role |
|------|------|
| `config.js` | All knobs (concurrency, rate limit, retries, cache) — env-var or programmatic overrides |
| `errors.js` | `CrawlerError` + the 8 error codes (`STORE_NOT_SHOPIFY`, `RATE_LIMITED`, `QUANTITY_NOT_EXPOSED`, …) |
| `crawler/httpClient.js` | The only thing that calls `fetch` — retries, `Retry-After`, 429/5xx/404/403 classification |
| `crawler/rateLimiter.js` | Per-host minimum-interval throttle |
| `crawler/queue.js` | Bounded-concurrency task queue |
| `crawler/cache.js` | In-run response dedup + optional on-disk incremental-crawl ledger |
| `shopify/detector.js` | Confirms a URL is a Shopify store via the public `/products.json` only |
| `shopify/catalog.js` | Paginated product discovery (whole store or one collection) |
| `shopify/inventory.js` | The core detection logic across all 5 public surfaces |
| `shopify/product.js` | Per-product orchestration — fetches the page only when actually needed |
| `shopify/parser.js` | Normalizes into the output contract |
| `browser/playwright.js` | Opt-in, lazy-loaded (never imported unless enabled); `npm install playwright` yourself if you turn it on |
| `output/json.js` | Final `{ store, products, errors }` assembly |
| `cli.js` | `npm run inventory-crawl -- <url>` entry point |

All verified live against bhunes.com: correct `STORE_NOT_SHOPIFY` rejection
on a WordPress site, correct empty-array handling for a nonexistent
collection, `Retry-After`/backoff/retry-classification confirmed with a
mocked-fetch test, response dedup confirmed (2 identical requests → 1
network call), and incremental skip confirmed (unchanged `updated_at` →
zero extra requests on re-run).

## Notes

- Requests run 3 at a time with a 400 ms gap — polite to the server.
- Gallery images are scoped to `.singleproduct-checkout-gallery`, so
  related-product and sticky-bar thumbnails are excluded.
- A product that fails to parse is recorded in `failures` and the run exits
  non-zero; the other products are still written.

**If the server runs out of memory:** when memory runs high, `output/memory-warnings.log` records which requests, scrapes and downloads were active. Look there after a crash.
