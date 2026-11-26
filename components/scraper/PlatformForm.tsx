'use client';

import { useState, type FormEvent } from 'react';
import { api, getErrorMessage, post } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { SKU_PLACEHOLDER, STORE_FORMS, type StorePlatform } from '@/lib/platforms';
import type { CachedJob } from '@/lib/types';

type Props = {
  platform: StorePlatform;
  hidden: boolean;
  onStart: (jobId: string) => void;
};

type ProbeMessage = { text: string; kind: '' | 'ok' | 'fail' };
type Mode = 'url' | 'store';

/** Shopify / WooCommerce / Magento: pick a collection or a whole store, optionally filter by SKU or custom fields. */
export function PlatformForm({ platform, hidden, onStart }: Props) {
  const config = STORE_FORMS[platform];
  const [mode, setMode] = useState<Mode>('url');
  const [url, setUrl] = useState('');
  const [customFields, setCustomFields] = useState('');
  const [skus, setSkus] = useState('');
  const [containerClasses, setContainerClasses] = useState('');
  const [workers, setWorkers] = useState(20);
  const [quick, setQuick] = useState(false);
  const [useCache, setUseCache] = useState(true);
  const [allowInsecureTls, setAllowInsecureTls] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<ProbeMessage>({ text: '', kind: '' });
  const [cached, setCached] = useState<CachedJob | null>(null);

  /** Also returns the cache hit (or null) so submit can act on it directly. */
  const checkCache = async (target: string): Promise<CachedJob | null> => {
    try {
      const params = new URLSearchParams({ platform, mode, url: target, quick: quick ? '1' : '0' });
      const result = await api<{ cached: CachedJob | null }>(`/jobs/cache-check?${params}`);
      setCached(result.cached);
      return result.cached;
    } catch {
      setCached(null);
      return null;
    }
  };

  const changeMode = (next: Mode) => {
    setMode(next);
    setMessage({ text: '', kind: '' });
    setCached(null);
  };

  const probe = async () => {
    const target = url.trim();
    if (!target) return;
    setMessage({ text: 'Checking…', kind: '' });
    void checkCache(target); // runs alongside the reachability probe, not blocking on it
    try {
      const result = await post<{ ok: boolean; detail: string }>('/probe', { platform, url: target, allowInsecureTls });
      setMessage({ text: result.detail, kind: result.ok ? 'ok' : 'fail' });
    } catch (error) {
      setMessage({ text: getErrorMessage(error), kind: 'fail' });
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const target = url.trim();
    try {
      // A SKU search is always fresh: it must never be answered by a cached whole-store run.
      if (useCache && !skus.trim()) {
        const hit = await checkCache(target);
        if (hit) {
          onStart(hit.jobId);
          return;
        }
      }
      const { jobId } = await post<{ jobId: string }>('/scrape', {
        platform, mode, url: target, customFields, containerClasses, allowInsecureTls, workers, quick, skus,
      });
      onStart(jobId);
    } catch (error) {
      setMessage({ text: getErrorMessage(error), kind: 'fail' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`panel panel--${platform}`} id={`panel-${platform}`} role="tabpanel" data-platform={platform} hidden={hidden}>
      <p className="panel__note">{config.note}</p>
      <form className="panel__form" onSubmit={submit}>
        <div className="mode-toggle">
          <button type="button" className={`mode-toggle__opt${mode === 'url' ? ' is-active' : ''}`} onClick={() => changeMode('url')}>{config.urlModeLabel}</button>
          <button type="button" className={`mode-toggle__opt${mode === 'store' ? ' is-active' : ''}`} onClick={() => changeMode('store')}>Entire store</button>
        </div>

        <label className="field">
          <span className="field__label">{mode === 'store' ? 'Store URL (home page or domain)' : config.urlLabel}</span>
          <input
            type="text"
            name="url"
            placeholder={mode === 'store' ? config.storePlaceholder : config.urlPlaceholder}
            required
            value={url}
            onChange={(event) => { setUrl(event.target.value); setCached(null); }}
          />
        </label>

        <div className="fgrid">
          <label className="field">
            <span className="field__label">Custom data fields <em>(one per line — blank captures everything found)</em></span>
            <textarea name="customFields" rows={4} placeholder={config.fieldsPlaceholder} disabled={quick} value={customFields} onChange={(event) => setCustomFields(event.target.value)} />
          </label>
          <label className="field">
            <span className="field__label">SKUs to fetch <em>(one per line — only these are returned)</em></span>
            <textarea name="skus" rows={4} placeholder={SKU_PLACEHOLDER} value={skus} onChange={(event) => setSkus(event.target.value)} />
          </label>
        </div>

        <div className="opts">
          <label className="opt">
            <input type="checkbox" name="quick" checked={quick} onChange={(event) => setQuick(event.target.checked)} />
            <span><span className="opt__t">Quick media mode</span><span className="opt__d">Images, titles, prices and descriptions only. Much faster; custom-field boxes are ignored.</span></span>
          </label>
          <label className="opt">
            <input type="checkbox" name="useCache" checked={useCache} onChange={(event) => setUseCache(event.target.checked)} />
            <span><span className="opt__t">Use cached results</span><span className="opt__d">Skip re-scraping a URL that was already scraped successfully.</span></span>
          </label>
        </div>

        <details className="adv">
          <summary>Advanced options</summary>
          <div className="adv__body">
            <label className="field">
              <span className="field__label">Custom field container classes <em>(optional — class name(s) of a block to read in full)</em></span>
              <textarea name="containerClasses" rows={2} placeholder={config.classesPlaceholder} disabled={quick} value={containerClasses} onChange={(event) => setContainerClasses(event.target.value)} />
            </label>
            <label className="field field--workers">
              <span className="field__label">Workers <em>(parallel requests, 1–40 — lower it if you see 429 errors)</em></span>
              <input type="number" name="workers" min={1} max={40} inputMode="numeric" value={workers} onChange={(event) => setWorkers(Number(event.target.value))} />
            </label>
            {config.hasInsecureTls && (
              <label className="opt opt--flat">
                <input type="checkbox" name="allowInsecureTls" checked={allowInsecureTls} onChange={(event) => setAllowInsecureTls(event.target.checked)} />
                <span><span className="opt__t">Ignore invalid SSL certificate</span><span className="opt__d">Only for a site you are sure is legitimate but has a broken certificate. Applies to this scrape only.</span></span>
              </label>
            )}
          </div>
        </details>

        <div className="panel__actions">
          <button type="button" className="btn btn--ghost" onClick={probe}>Test URL</button>
          <button type="submit" className="btn btn--primary" disabled={busy}>Start scraping</button>
        </div>
        <p className={`probe-result${message.kind ? ` ${message.kind}` : ''}`}>{message.text}</p>
        <div className="cache-banner" hidden={!cached}>
          {cached && <span>📦 Cached: {cached.scrapedCount}/{cached.totalDiscovered} products, scraped {relativeTime(cached.finishedAt)}.</span>}
          <div className="cache-banner__actions">
            <button type="button" className="btn btn--ghost btn--small" onClick={() => cached && onStart(cached.jobId)}>Load cached results</button>
            <button type="button" className="btn btn--ghost btn--small" onClick={() => setCached(null)}>Re-scrape instead</button>
          </div>
        </div>
      </form>
    </div>
  );
}
