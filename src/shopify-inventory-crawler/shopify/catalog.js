/**
 * Discovers products via Shopify's public catalog JSON endpoints. Each page
 * already contains the FULL product object — title, handle, body_html,
 * vendor, tags, every variant (price/compare_at_price/sku/available), and
 * every image URL — so this alone satisfies most of the output contract in
 * as few as 1 request per 250 products. Nothing here needs a per-product
 * fetch; that only happens later, in product.js, and only for inventory
 * detection (which genuinely requires the rendered page).
 */

const MAX_PAGES = 400; // guards against an infinite loop if pagination ever misbehaves

async function paginate(buildPageUrl, pageSize, httpClient, onProgress) {
  const products = [];

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const data = await httpClient.getJson(buildPageUrl(page));
    const batch = data.products ?? [];
    if (batch.length === 0) break;

    products.push(...batch);
    onProgress?.(products.length);
    if (batch.length < pageSize) break;
  }

  return products;
}

/** Every product in the whole store. */
export function fetchAllStoreProducts(origin, { pageSize, httpClient, onProgress }) {
  return paginate(
    (page) => `${origin}/products.json?limit=${pageSize}&page=${page}`,
    pageSize,
    httpClient,
    onProgress,
  );
}

/** Every product in one collection. */
export function fetchCollectionProducts(origin, collectionHandle, { pageSize, httpClient, onProgress }) {
  return paginate(
    (page) => `${origin}/collections/${collectionHandle}/products.json?limit=${pageSize}&page=${page}`,
    pageSize,
    httpClient,
    onProgress,
  );
}
