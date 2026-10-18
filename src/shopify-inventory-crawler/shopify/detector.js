import { CrawlerError, ErrorCode } from '../errors.js';

export function resolveOrigin(input) {
  const withProtocol = /^https?:\/\//i.test(input) ? input : `https://${input}`;
  return new URL(withProtocol).origin;
}

/**
 * Confirms this is a Shopify storefront using only the public, unauthenticated
 * `/products.json` endpoint every Shopify store serves by default — no admin
 * credentials, no private APIs. Throws STORE_NOT_SHOPIFY if it doesn't look
 * like one (a real rate-limit or network error still propagates as itself,
 * so a busy Shopify store isn't misreported as "not Shopify").
 */
export async function detectShopify(inputUrl, httpClient) {
  const origin = resolveOrigin(inputUrl);

  let payload;
  try {
    payload = await httpClient.getJson(`${origin}/products.json?limit=1`);
  } catch (error) {
    if (error instanceof CrawlerError && error.code !== ErrorCode.PRODUCT_NOT_FOUND) throw error;
    payload = null;
  }

  if (!payload || !Array.isArray(payload.products)) {
    throw new CrawlerError(
      ErrorCode.STORE_NOT_SHOPIFY,
      `${origin} does not expose a public Shopify /products.json storefront endpoint`,
      { url: origin },
    );
  }

  return { isShopify: true, origin };
}

/** Extracts a /collections/<handle> from any URL under the store, or null. */
export function parseCollectionHandle(inputUrl) {
  const origin = resolveOrigin(inputUrl);
  const url = new URL(inputUrl.startsWith('http') ? inputUrl : `${origin}${inputUrl}`);
  const match = url.pathname.match(/\/collections\/([^/]+)/);
  return match ? match[1] : null;
}
