/**
 * Error codes the crawler can surface. `QUANTITY_NOT_EXPOSED` is not an
 * error condition (the crawl still succeeds) — it's a classification you
 * can check on a product's inventory result to distinguish "we looked and
 * confirmed nothing is published" from "we couldn't look".
 */
export const ErrorCode = Object.freeze({
  PRODUCT_NOT_FOUND: 'PRODUCT_NOT_FOUND',
  STORE_NOT_SHOPIFY: 'STORE_NOT_SHOPIFY',
  RATE_LIMITED: 'RATE_LIMITED',
  REQUEST_TIMEOUT: 'REQUEST_TIMEOUT',
  SERVER_ERROR: 'SERVER_ERROR',
  BLOCKED: 'BLOCKED',
  QUANTITY_NOT_EXPOSED: 'QUANTITY_NOT_EXPOSED',
  NETWORK_ERROR: 'NETWORK_ERROR',
});

export class CrawlerError extends Error {
  /**
   * @param {string} code - one of ErrorCode
   * @param {string} message
   * @param {{ url?: string, status?: number, cause?: unknown }} [details]
   */
  constructor(code, message, { url, status, cause } = {}) {
    super(message);
    this.name = 'CrawlerError';
    this.code = code;
    this.url = url ?? null;
    this.status = status ?? null;
    if (cause !== undefined) this.cause = cause;
  }
}
