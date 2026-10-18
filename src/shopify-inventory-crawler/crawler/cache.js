import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Two jobs:
 *  1. Response cache (in-memory, TTL-based) — dedupes identical URL fetches
 *     within one run so nothing is requested twice ("avoid requesting the
 *     same URL repeatedly").
 *  2. Incremental-crawl ledger (optionally persisted to disk) — remembers
 *     each product's last-seen `updated_at` so a re-run can skip re-fetching
 *     a product page when the catalog says nothing changed.
 */
export class CrawlCache {
  constructor({ enabled = true, ttlMs = 15 * 60 * 1000, cacheDir = null } = {}) {
    this.enabled = enabled;
    this.ttlMs = ttlMs;
    this.cacheDir = cacheDir;
    this.responses = new Map(); // url -> { value, expiresAt }
    this.ledger = new Map(); // productKey -> { updatedAt, record }
  }

  getResponse(url) {
    if (!this.enabled) return undefined;
    const hit = this.responses.get(url);
    if (!hit) return undefined;
    if (Date.now() > hit.expiresAt) {
      this.responses.delete(url);
      return undefined;
    }
    return hit.value;
  }

  setResponse(url, value) {
    if (!this.enabled) return;
    this.responses.set(url, { value, expiresAt: Date.now() + this.ttlMs });
  }

  /** True when this product's catalog `updated_at` matches what we saw last time. */
  isUnchanged(productKey, updatedAt) {
    const prior = this.ledger.get(productKey);
    return Boolean(prior && updatedAt && prior.updatedAt === updatedAt);
  }

  getLedgerRecord(productKey) {
    return this.ledger.get(productKey)?.record ?? null;
  }

  remember(productKey, updatedAt, record) {
    this.ledger.set(productKey, { updatedAt, record });
  }

  _ledgerFilePath(storeKey) {
    return this.cacheDir ? path.join(this.cacheDir, `${storeKey}.ledger.json`) : null;
  }

  /** Loads the on-disk ledger for a store, if `cacheDir` is configured. */
  async load(storeKey) {
    const filePath = this._ledgerFilePath(storeKey);
    if (!filePath) return;

    try {
      const raw = await readFile(filePath, 'utf8');
      const entries = JSON.parse(raw);
      this.ledger = new Map(Object.entries(entries));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error; // no prior run for this store is fine
    }
  }

  /** Persists the ledger for a store, if `cacheDir` is configured. */
  async save(storeKey) {
    const filePath = this._ledgerFilePath(storeKey);
    if (!filePath) return;

    await mkdir(this.cacheDir, { recursive: true });
    const entries = Object.fromEntries(this.ledger);
    await writeFile(filePath, JSON.stringify(entries, null, 2), 'utf8');
  }
}
