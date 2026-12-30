const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

const TIMEOUT_MS = 30_000;
const MAX_RETRIES = 6; // Shopify/WooCommerce both rate-limit bursty scraping; give 429s room to clear.
const RETRY_BASE_DELAY_MS = 800;
const MAX_RETRY_DELAY_MS = 20_000;
// A job that shows its wait on screen can afford to wait as long as the store asks (Shopify often says 60s).
const MAX_ASKED_DELAY_MS = 120_000;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// With many parallel workers, one 429 means every worker is about to get one
// too. A shared per-host cooldown makes them all wait out the same delay
// instead of each independently re-hammering a host that already said stop.
const hostCooldownUntil = new Map();
const hostOf = (url) => {
  try { return new URL(url).host; } catch { return ''; }
};
async function waitForHostCooldown(url) {
  const wait = (hostCooldownUntil.get(hostOf(url)) ?? 0) - Date.now();
  if (wait > 0) await sleep(wait);
}
const startHostCooldown = (url, ms) => {
  const host = hostOf(url);
  hostCooldownUntil.set(host, Math.max(hostCooldownUntil.get(host) ?? 0, Date.now() + ms));
};

const isRetryableStatus = (status) => status === 429 || status >= 500;

// Opt-in only — never used unless a caller explicitly passes `insecure:
// true` for a specific request. Skips certificate validation, which is
// appropriate only for a site you already know is legitimate but has a
// broken/misconfigured cert (e.g. a shared-hosting AutoSSL failure serving
// the wrong domain's certificate) — never a default, since it removes the
// protection that stops a spoofed site from impersonating a real one.
let insecureDispatcher = null;
export async function getInsecureDispatcher() {
  if (!insecureDispatcher) {
    const { Agent } = await import('undici');
    insecureDispatcher = new Agent({ connect: { rejectUnauthorized: false } });
  }
  return insecureDispatcher;
}

/** Prefers the server's own Retry-After (seconds) over our own backoff guess. */
export const retryDelayFor = (response, attempt, canWaitLong = false) => {
  const retryAfter = Number(response?.headers?.get?.('retry-after'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1000, canWaitLong ? MAX_ASKED_DELAY_MS : MAX_RETRY_DELAY_MS);
  return Math.min(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
};

/**
 * Shared fetch with timeout + backoff retries, used by every scrape engine.
 *
 * Only three things are retryable: 429, 5xx, and a request timeout/abort.
 * Everything else (404, 401, 403, DNS failure, etc.) throws immediately.
 * That distinction is made with an explicit `error.retryable` flag rather
 * than sniffing the error message — a prior version inferred "retryable"
 * from whether the message started with "HTTP", which meant a deliberately
 * non-retryable 404 got caught by this same function's own catch block and
 * silently retried for ~30s (MAX_RETRIES × TIMEOUT_MS-ish) before finally
 * surfacing the right error. Every "not found" case across the app paid
 * that tax; this fixes it at the one shared root, not per-caller.
 */
async function fetchWithRetry(url, { accept, insecure, onRetry } = {}) {
  let lastError = null;
  let lastResponse = null;
  const dispatcher = insecure ? await getInsecureDispatcher() : undefined;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    await waitForHostCooldown(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        signal: controller.signal,
        dispatcher,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: accept ?? 'text/html,application/xhtml+xml,application/json',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });

      if (response.ok) return response;

      const error = new Error(`HTTP ${response.status} ${response.statusText} for ${url}`);
      if (!isRetryableStatus(response.status)) {
        error.retryable = false;
        throw error;
      }
      lastError = error;
      lastResponse = response;
    } catch (error) {
      if (error.retryable === false) throw error; // deliberate, non-retryable — stop now
      lastError = error;
      if (error.name !== 'AbortError' && error.name !== 'TypeError') throw error; // unexpected error shape — don't mask it with retries
    } finally {
      clearTimeout(timer);
    }

    if (attempt < MAX_RETRIES) {
      const delay = retryDelayFor(lastResponse, attempt, Boolean(onRetry));
      if (lastResponse?.status === 429) startHostCooldown(url, delay);
      onRetry?.({ status: lastResponse?.status ?? null, delay, attempt: attempt + 1, attempts: MAX_RETRIES });
      await sleep(delay);
    }
  }

  if (lastResponse?.status === 429) {
    throw new Error(`${hostOf(url)} is refusing requests from this server (HTTP 429 Too Many Requests). `
      + 'It limits requests by network address: wait a while and try again, or run the dashboard on your own computer.');
  }
  throw new Error(`Failed to fetch ${url}: ${lastError?.message}`);
}

export async function fetchHtml(url, { insecure } = {}) {
  const response = await fetchWithRetry(url, { accept: 'text/html,application/xhtml+xml', insecure });
  return response.text();
}

export async function fetchJson(url, { insecure, onRetry } = {}) {
  const response = await fetchWithRetry(url, { accept: 'application/json', insecure, onRetry });
  return response.json();
}

/** Returns null instead of throwing — used for optional/probe requests. */
export async function tryFetchJson(url, { insecure } = {}) {
  try {
    return await fetchJson(url, { insecure });
  } catch {
    return null;
  }
}
