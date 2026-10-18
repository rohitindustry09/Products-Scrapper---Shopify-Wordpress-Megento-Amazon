import { RateLimiter, sleep } from './rateLimiter.js';
import { RequestQueue } from './queue.js';
import { CrawlerError, ErrorCode } from '../errors.js';

const MAX_BACKOFF_MS = 20_000;
const BASE_BACKOFF_MS = 500;

/**
 * A polite HTTP client: per-domain rate limiting, bounded concurrency,
 * response caching/dedup, and retry-with-backoff on 429/5xx that honors
 * `Retry-After` when the server sends one. This is the ONLY thing in this
 * module that talks to the network — every other module goes through it, so
 * every request everywhere gets the same politeness guarantees.
 *
 * What this deliberately does NOT do: retry through a proxy, rotate IPs or
 * user agents to dodge a block, solve CAPTCHAs, or treat a 401/403 as
 * anything other than "stop, we're not authorized here".
 */
export class HttpClient {
  constructor({ config, cache }) {
    this.config = config;
    this.cache = cache ?? null;
    this.rateLimiter = new RateLimiter({ requestsPerSecond: config.requestsPerSecond });
    this.queue = new RequestQueue({ concurrency: config.concurrency });
  }

  async getText(url) {
    const response = await this._get(url);
    return response.body;
  }

  async getJson(url) {
    const response = await this._get(url);
    try {
      return JSON.parse(response.body);
    } catch (error) {
      throw new CrawlerError(ErrorCode.NETWORK_ERROR, `Response from ${url} was not valid JSON`, { url, cause: error });
    }
  }

  async _get(url) {
    const cached = this.cache?.getResponse(url);
    if (cached) return cached;

    const response = await this.queue.add(() => this._fetchWithRetry(url));
    this.cache?.setResponse(url, response);
    return response;
  }

  async _fetchWithRetry(url) {
    const host = new URL(url).host;
    let lastError = null;

    for (let attempt = 1; attempt <= this.config.maxRetries; attempt += 1) {
      await this.rateLimiter.wait(host);

      try {
        const response = await this._fetchOnce(url);
        return response;
      } catch (error) {
        lastError = error;
        const retryable = error instanceof CrawlerError
          && [ErrorCode.RATE_LIMITED, ErrorCode.SERVER_ERROR, ErrorCode.REQUEST_TIMEOUT, ErrorCode.NETWORK_ERROR].includes(error.code);
        if (!retryable || attempt === this.config.maxRetries) throw error;
        await sleep(this._backoffDelay(error, attempt));
      }
    }

    throw lastError;
  }

  async _fetchOnce(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeout);

    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': this.config.userAgent,
          Accept: 'text/html,application/xhtml+xml,application/json',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });

      if (response.status === 404) {
        throw new CrawlerError(ErrorCode.PRODUCT_NOT_FOUND, `404 for ${url}`, { url, status: 404 });
      }
      if (response.status === 429) {
        const err = new CrawlerError(ErrorCode.RATE_LIMITED, `429 from ${new URL(url).host}`, { url, status: 429 });
        err.retryAfterHeader = response.headers.get('retry-after');
        throw err;
      }
      if (response.status === 401 || response.status === 403) {
        throw new CrawlerError(ErrorCode.BLOCKED, `${response.status} from ${new URL(url).host} — access not authorized`, { url, status: response.status });
      }
      if (response.status >= 500) {
        throw new CrawlerError(ErrorCode.SERVER_ERROR, `${response.status} from ${new URL(url).host}`, { url, status: response.status });
      }
      if (!response.ok) {
        throw new CrawlerError(ErrorCode.NETWORK_ERROR, `HTTP ${response.status} for ${url}`, { url, status: response.status });
      }

      const body = await response.text();
      return { status: response.status, retryAfterHeader: response.headers.get('retry-after'), body };
    } catch (error) {
      if (error instanceof CrawlerError) throw error;
      if (error.name === 'AbortError') {
        throw new CrawlerError(ErrorCode.REQUEST_TIMEOUT, `Timed out after ${this.config.timeout}ms: ${url}`, { url });
      }
      throw new CrawlerError(ErrorCode.NETWORK_ERROR, error.message, { url, cause: error });
    } finally {
      clearTimeout(timer);
    }
  }

  _backoffDelay(error, attempt) {
    const retryAfterSeconds = Number(error.retryAfterHeader);
    if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
      return Math.min(retryAfterSeconds * 1000, MAX_BACKOFF_MS);
    }
    return Math.min(BASE_BACKOFF_MS * 2 ** (attempt - 1), MAX_BACKOFF_MS);
  }
}
