export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Per-host token-bucket-ish limiter: guarantees at least `1000/requestsPerSecond`
 * ms between two requests to the same host, without blocking requests to
 * other hosts. This is what "Per-domain rate limiting" means here — it
 * throttles our own request rate, it does not attempt to detect or evade
 * the target's throttling.
 */
export class RateLimiter {
  constructor({ requestsPerSecond = 1 } = {}) {
    this.minIntervalMs = 1000 / Math.max(requestsPerSecond, 0.001);
    this.nextAvailableAt = new Map(); // host -> epoch ms
  }

  async wait(host) {
    const now = Date.now();
    const scheduledAt = Math.max(now, this.nextAvailableAt.get(host) ?? now);
    this.nextAvailableAt.set(host, scheduledAt + this.minIntervalMs);

    const delay = scheduledAt - now;
    if (delay > 0) await sleep(delay);
  }
}
