import {
  MAX_RETRIES,
  REQUEST_TIMEOUT_MS,
  RETRY_BASE_DELAY_MS,
  USER_AGENT,
} from './config.js';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isRetryableStatus = (status) => status === 429 || status >= 500;

/**
 * Fetch a URL as text with a timeout and exponential-backoff retries.
 * Throws with a descriptive message when every attempt fails.
 */
export async function fetchHtml(url) {
  let lastError = null;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });

      if (!response.ok) {
        const error = new Error(`HTTP ${response.status} ${response.statusText} for ${url}`);
        if (!isRetryableStatus(response.status)) throw error;
        lastError = error;
      } else {
        return await response.text();
      }
    } catch (error) {
      lastError = error;
      // A non-retryable HTTP error should surface immediately.
      if (error.message?.startsWith('HTTP 4') && !error.message.includes('429')) {
        throw error;
      }
    } finally {
      clearTimeout(timer);
    }

    if (attempt < MAX_RETRIES) {
      const backoffMs = RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
      console.warn(`  retry ${attempt}/${MAX_RETRIES - 1} in ${backoffMs}ms — ${lastError.message}`);
      await sleep(backoffMs);
    }
  }

  throw new Error(`Failed to fetch ${url} after ${MAX_RETRIES} attempts: ${lastError?.message}`);
}
