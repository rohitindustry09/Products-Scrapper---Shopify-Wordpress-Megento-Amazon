/** Central configuration. Override via CLI flags in index.js. */

export const BASE_URL = 'https://blesskin.in';

export const DEFAULT_CATEGORY_URL = `${BASE_URL}/product-category/combo/`;

export const OUTPUT_DIR = 'output';

/** Network behaviour. */
export const REQUEST_TIMEOUT_MS = 30_000;
export const MAX_RETRIES = 3;
export const RETRY_BASE_DELAY_MS = 1_000;

/** Politeness: gap between product page requests and parallel request cap. */
export const DELAY_BETWEEN_REQUESTS_MS = 400;
export const CONCURRENCY = 3;

/** Guard against a broken pagination selector looping forever. */
export const MAX_PAGES = 50;

export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
