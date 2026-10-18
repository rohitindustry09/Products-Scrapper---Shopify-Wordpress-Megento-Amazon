import { fetchHtml } from '../lib/http.js';

/**
 * Shopify's public Storefront GraphQL API.
 *
 * Stores embed a storefront access token in their own pages for the browser
 * to use, and that API exposes `quantityAvailable` — the exact inventory
 * count — but ONLY when the merchant has granted the
 * `unauthenticated_read_product_inventory` access scope. Shopify enforces
 * that scope itself: ask without it and you get a clean ACCESS_DENIED.
 *
 * So this module asks properly and reports exactly what the store allows:
 *   - scope granted  -> exact quantities for every product, in bulk
 *   - scope denied   -> reported as such, with Shopify's own error text
 *
 * That boundary is Shopify's to enforce and the merchant's to set; this
 * module respects whichever answer comes back.
 */

const API_VERSION = '2025-01';
const PRODUCTS_PER_PAGE = 250;
const VARIANTS_PER_PRODUCT = 100;

export const storefrontEndpoint = (origin) => `${origin}/api/${API_VERSION}/graphql.json`;

/** Storefront tokens are 32 hex chars, published in the page for browser use. */
const TOKEN_PATTERNS = [
  /access-token="([a-f0-9]{32})"/i,
  /storefrontAccessToken["'\s:=]+([a-f0-9]{32})/i,
  /X-Shopify-Storefront-Access-Token["'\s:=]+([a-f0-9]{32})/i,
  /"accessToken"\s*:\s*"([a-f0-9]{32})"/i,
];

const extractToken = (html) => {
  for (const pattern of TOKEN_PATTERNS) {
    const match = html.match(pattern);
    if (match) return match[1];
  }
  return null;
};

/**
 * The token rides along with the accelerated-checkout ("Buy it now") button,
 * which only renders on product pages — not the homepage, cart, or collection
 * pages (verified on a live store). So this grabs a real product handle from
 * the public catalog first, then reads that product's page.
 */
export async function discoverStorefrontToken(origin) {
  const homepageToken = extractToken(await fetchHtml(origin));
  if (homepageToken) return homepageToken;

  const catalog = await fetch(`${origin}/products.json?limit=1`).then((r) => r.json()).catch(() => null);
  const handle = catalog?.products?.[0]?.handle;
  if (!handle) return null;

  return extractToken(await fetchHtml(`${origin}/products/${handle}`));
}

class StorefrontRateLimitError extends Error {
  constructor(retryAfterSeconds) {
    super(`Storefront API rate limited; retry after ${retryAfterSeconds}s`);
    this.name = 'StorefrontRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export { StorefrontRateLimitError };

const DEFAULT_RETRY_AFTER_SECONDS = 10;

async function graphql(origin, token, query, variables = {}) {
  const response = await fetch(storefrontEndpoint(origin), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Storefront-Access-Token': token,
    },
    body: JSON.stringify({ query, variables }),
  });

  // 430 is Shopify's own "shop throttled" status; 429 is standard rate limiting.
  if (response.status === 429 || response.status === 430) {
    const headerValue = Number(response.headers.get('retry-after'));
    const retryAfterSeconds = Number.isFinite(headerValue) && headerValue > 0
      ? headerValue
      : DEFAULT_RETRY_AFTER_SECONDS;
    throw new StorefrontRateLimitError(retryAfterSeconds);
  }

  if (!response.ok) {
    throw new Error(`Storefront API returned HTTP ${response.status}`);
  }

  return response.json();
}

const SCOPE_PROBE_QUERY = `{
  products(first: 1) {
    nodes { handle variants(first: 1) { nodes { quantityAvailable } } }
  }
}`;

/**
 * Asks the store whether it permits reading inventory quantities.
 * @returns {{ granted: boolean, reason: string }}
 */
export async function probeInventoryScope(origin, token) {
  const payload = await graphql(origin, token, SCOPE_PROBE_QUERY);
  const denial = payload.errors?.find((e) => e.extensions?.code === 'ACCESS_DENIED');

  if (denial) {
    return {
      granted: false,
      reason: denial.message,
      requiredScope: denial.extensions?.requiredAccess ?? 'unauthenticated_read_product_inventory',
    };
  }
  if (payload.errors?.length) {
    return { granted: false, reason: payload.errors[0].message };
  }
  return { granted: true, reason: 'Store grants unauthenticated_read_product_inventory.' };
}

const buildProductsQuery = (includeQuantity) => `
query Products($cursor: String) {
  products(first: ${PRODUCTS_PER_PAGE}, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id
      title
      handle
      vendor
      productType
      tags
      featuredImage { url }
      variants(first: ${VARIANTS_PER_PRODUCT}) {
        nodes {
          id
          title
          sku
          availableForSale
          ${includeQuantity ? 'quantityAvailable' : ''}
          price { amount currencyCode }
          compareAtPrice { amount }
        }
      }
    }
  }
}`;

const toNumber = (value) => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
};

function normalizeProduct(node, origin, quantityGranted) {
  return {
    id: node.id,
    title: node.title,
    handle: node.handle,
    url: `${origin}/products/${node.handle}`,
    vendor: node.vendor ?? null,
    productType: node.productType || null,
    tags: node.tags ?? [],
    image: node.featuredImage?.url ?? null,
    variants: (node.variants?.nodes ?? []).map((variant) => ({
      id: variant.id,
      title: variant.title,
      sku: variant.sku || null,
      available: variant.availableForSale,
      quantity: quantityGranted ? variant.quantityAvailable ?? null : null,
      quantitySource: quantityGranted && variant.quantityAvailable != null
        ? 'storefront_api'
        : 'scope_not_granted',
      price: toNumber(variant.price?.amount),
      compareAtPrice: toNumber(variant.compareAtPrice?.amount),
      currency: variant.price?.currencyCode ?? null,
    })),
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Pulls every product (and, when permitted, every exact quantity) in bulk —
 * 250 products per request rather than one request per product.
 *
 * @param {object} handlers
 * @param {(count:number)=>void} [handlers.onProgress]
 * @param {(info:{retryAfterSeconds:number, resumesAt:string})=>void} [handlers.onRateLimit]
 *   Called when Shopify throttles us, so the UI can surface a countdown.
 *   The crawl then waits out Shopify's own stated delay and resumes.
 * @param {()=>void} [handlers.onResume]
 */
export async function fetchAllProductsWithQuantity(origin, token, quantityGranted, handlers = {}) {
  const query = buildProductsQuery(quantityGranted);
  const products = [];
  let cursor = null;

  for (;;) {
    handlers.checkCancel?.();
    let payload;
    try {
      payload = await graphql(origin, token, query, { cursor });
    } catch (error) {
      if (error instanceof StorefrontRateLimitError) {
        const resumesAt = new Date(Date.now() + error.retryAfterSeconds * 1000).toISOString();
        handlers.onRateLimit?.({ retryAfterSeconds: error.retryAfterSeconds, resumesAt });
        await sleep(error.retryAfterSeconds * 1000);
        handlers.onResume?.();
        continue; // retry the same page after Shopify's stated wait
      }
      throw error;
    }

    if (payload.errors?.length && !payload.data?.products) {
      throw new Error(payload.errors[0].message);
    }

    const connection = payload.data.products;
    products.push(...connection.nodes.map((node) => normalizeProduct(node, origin, quantityGranted)));
    handlers.onProgress?.(products.length);

    if (!connection.pageInfo.hasNextPage) break;
    cursor = connection.pageInfo.endCursor;
  }

  return products;
}
