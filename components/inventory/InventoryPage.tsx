'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, getErrorMessage, post } from '@/lib/api';
import { storage, useItemsPerLoad } from '@/lib/hooks';
import type { InventoryJobSummary, InventoryRow, Page } from '@/lib/types';
import { JobSkeleton, ListSkeleton } from '../ui/Skeleton';
import { InventoryResults, type InventoryFilter } from './InventoryResults';
import { RateLimitDialog } from './RateLimitDialog';

const ACTIVE_RUN_KEY = 'inventory.activeJobId';
const POLL_MS = 1200;
const RUNNING = ['queued', 'detecting', 'fetching', 'resolving'];
const FINISHED = ['done', 'error', 'cancelled', 'interrupted'];
const RESUMABLE = ['cancelled', 'interrupted', 'error'];
const VISIBLE_RUNS = 8;
const EMPTY_ROWS: Page<InventoryRow> = { total: 0, items: [] };

export function InventoryPage() {
  const pageSize = useItemsPerLoad();
  const [url, setUrl] = useState('');
  const [workers, setWorkers] = useState(20);
  const [skus, setSkus] = useState('');
  const [runError, setRunError] = useState('');
  const [starting, setStarting] = useState(false);

  const [jobId, setJobId] = useState<string | null>(null);
  const [job, setJob] = useState<InventoryJobSummary | null>(null);
  const [rows, setRows] = useState<Page<InventoryRow>>(EMPTY_ROWS);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState<InventoryFilter>('all');
  const [history, setHistory] = useState<InventoryJobSummary[]>([]);
  const [resuming, setResuming] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [rowsReady, setRowsReady] = useState(false);
  const [rowsRefreshing, setRowsRefreshing] = useState(false);
  // Bumped whenever a run is (re)opened, so polling restarts even for the same id (resume).
  const [watchNonce, setWatchNonce] = useState(0);

  const loadHistory = useCallback(async () => {
    try {
      const { jobs } = await api<{ jobs: InventoryJobSummary[] }>('/inventory/jobs');
      setHistory(jobs);
    } catch {
      /* the list just stays as it was */
    } finally {
      setHistoryLoaded(true);
    }
  }, []);

  const watchJob = useCallback((id: string) => {
    storage.set(ACTIVE_RUN_KEY, id);
    setJob(null);
    setRows(EMPTY_ROWS);
    setRowsReady(false);
    setRowsRefreshing(false);
    setPage(0);
    setJobId(id);
    setWatchNonce((value) => value + 1);
  }, []);

  const forgetActiveRun = useCallback(() => {
    storage.remove(ACTIVE_RUN_KEY);
    setJobId(null);
    setJob(null);
    setRows(EMPTY_ROWS);
  }, []);

  useEffect(() => {
    if (!jobId) return undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      try {
        const summary = await api<InventoryJobSummary>(`/inventory/jobs/${jobId}`);
        if (stopped) return;
        setJob(summary);
        if ((summary.totalProducts ?? 0) > 0 || summary.withExactQuantity + summary.withoutQuantity > 0) {
          const query = `offset=${page * pageSize}&limit=${pageSize}&filter=${filter}`;
          const next = await api<Page<InventoryRow>>(`/inventory/jobs/${jobId}/results?${query}`).catch(() => null);
          if (stopped) return;
          if (next) {
            setRows(next);
            setRowsReady(true);
            setRowsRefreshing(false);
          }
        }
        if (FINISHED.includes(summary.status)) {
          void loadHistory();
          return;
        }
      } catch (error) {
        if (!stopped) setRunError(getErrorMessage(error));
        return;
      }
      timer = setTimeout(tick, POLL_MS);
    };
    void tick();

    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [jobId, watchNonce, page, pageSize, filter, loadHistory]);

  // Reattach after a refresh.
  useEffect(() => {
    void loadHistory();
    const saved = storage.get(ACTIVE_RUN_KEY);
    if (!saved) return;
    api(`/inventory/jobs/${saved}`)
      .then(() => watchJob(saved))
      .catch(() => storage.remove(ACTIVE_RUN_KEY));
  }, [loadHistory, watchJob]);

  const start = async () => {
    const target = url.trim();
    if (!target) {
      setRunError('Enter a store URL first.');
      return;
    }
    setRunError('');
    setStarting(true);
    try {
      const { jobId: id } = await post<{ jobId: string }>('/inventory/scrape', { url: target, workers, skus });
      watchJob(id);
    } catch (error) {
      setRunError(getErrorMessage(error));
    } finally {
      setStarting(false);
    }
  };

  const cancel = async () => {
    if (!jobId) return;
    try {
      await post(`/inventory/jobs/${jobId}/cancel`);
    } catch (error) {
      alert(`Couldn't cancel: ${getErrorMessage(error)}`);
    }
  };

  const resume = async () => {
    if (!jobId) return;
    setResuming(true);
    try {
      await post(`/inventory/jobs/${jobId}/resume`);
      watchJob(jobId);
    } catch (error) {
      alert(`Couldn't resume: ${getErrorMessage(error)}`);
    } finally {
      setResuming(false);
    }
  };

  const deleteRun = async (run: InventoryJobSummary) => {
    if (RUNNING.includes(run.status)) {
      alert('This run is still going. Cancel it first, then delete it.');
      return;
    }
    if (!confirm('Delete this run and its saved results?')) return;
    try {
      await api(`/inventory/jobs/${run.id}`, { method: 'DELETE' });
      if (jobId === run.id) forgetActiveRun();
      await loadHistory();
    } catch (error) {
      alert(`Couldn't delete: ${getErrorMessage(error)}`);
    }
  };

  const deleteAllRuns = async () => {
    if (!confirm('Delete ALL runs and their saved results? Running ones are kept.')) return;
    try {
      const { deleted, skippedRunning } = await api<{ deleted: number; skippedRunning: number }>('/inventory/jobs', { method: 'DELETE' });
      if (jobId) {
        try {
          await api(`/inventory/jobs/${jobId}`);
        } catch {
          forgetActiveRun();
        }
      }
      await loadHistory();
      if (skippedRunning > 0) alert(`Deleted ${deleted} run(s). ${skippedRunning} running run(s) were kept — cancel them to delete.`);
    } catch (error) {
      alert(`Couldn't delete: ${getErrorMessage(error)}`);
    }
  };

  const exact = job?.withExactQuantity ?? 0;
  const none = job?.withoutQuantity ?? 0;
  const counted = exact + none;
  const pct = counted > 0 ? Math.round((exact / counted) * 100) : 0;
  const running = job ? RUNNING.includes(job.status) : false;
  const missing = job?.missingSkus ?? [];

  return (
    <>
      <div className="page-head">
        <h1 data-text-reveal="">Exact Inventory</h1>
        <p>Per-variant stock quantities from a Shopify store, and exactly which products have a number and why.</p>
      </div>

      <div className="bento">
        {jobId && !job && !runError && <JobSkeleton />}
        {job && (
          <section className={`tile is-main span-12 job${running ? ' is-live' : ''}`} id="job-header">
            <div className="job__head">
              <div>
                <h2 id="job-title">{job.skus?.length ? `${job.origin} · ${job.skus.length} SKU${job.skus.length === 1 ? '' : 's'}` : job.origin}</h2>
                <p className="job__status"><span className="spinner" aria-hidden="true" /><span role="status" key={job.status} className="swap">{job.error ? `Error: ${job.error}` : job.statusMessage}</span></p>
              </div>
              <div className="export-group">
                <button type="button" className="btn btn--danger" hidden={!running} disabled={Boolean(job.cancelRequested)} onClick={cancel}>Cancel</button>
                <button type="button" className="btn btn--primary" hidden={!RESUMABLE.includes(job.status)} disabled={resuming} onClick={resume}>Resume</button>
                <a className="btn btn--primary" hidden={counted === 0} href={`/api/inventory/jobs/${job.id}/export.csv`}>Export CSV</a>
              </div>
            </div>
            <div className="stats">
              <div className="stat"><span>{job.products?.length ?? job.totalProducts ?? 0}</span><label>products</label></div>
              <div className="stat"><span>{exact}</span><label>exact qty</label></div>
              <div className="stat"><span>{none}</span><label>no count</label></div>
            </div>
            <p className="capped-warning" hidden={missing.length === 0}>
              {missing.length} SKU{missing.length === 1 ? '' : 's'} not found on this store: {missing.join(', ')}
            </p>
            <div className="progress-bar"><div className="progress-bar__fill" style={{ width: `${job.status === 'done' ? 100 : Math.min(95, pct || 10)}%` }} /></div>
          </section>
        )}

        <section className="tile tile--run span-5">
          <h2 className="tile__title">Run extraction</h2>
          <label className="field">
            <span className="field__label">Shopify store URL</span>
            <input type="text" placeholder="https://bhunes.com" value={url} onChange={(event) => setUrl(event.target.value)} />
          </label>
          <label className="field">
            <span className="field__label">Workers <em>(parallel lookups, 1–40)</em></span>
            <input type="number" min={1} max={40} inputMode="numeric" value={workers} onChange={(event) => setWorkers(Number(event.target.value))} />
          </label>
          <label className="field">
            <span className="field__label">SKUs to fetch <em>(optional — one per line. When filled, ONLY these SKUs are checked, which is much faster than the whole store.)</em></span>
            <textarea rows={4} placeholder={'BHU5759A\nBHU5766A\nBHU5767A'} value={skus} onChange={(event) => setSkus(event.target.value)} />
          </label>
          <div className="panel__actions">
            <button type="button" className="btn btn--primary" disabled={starting} onClick={start}>Extract inventory</button>
          </div>
          <p className={`probe-result${runError ? ' fail' : ''}`}>{runError}</p>
        </section>

        <section className="tile span-7" id="empty-state" hidden={job !== null || jobId !== null}>
          <h2 className="tile__title">What this page does</h2>
          <ul className="inv-features">
            <li><strong>Asks the Storefront API</strong> for <code>quantityAvailable</code> — exact counts, in bulk (250 products/request)</li>
            <li><strong>Detects the store&apos;s permission</strong> via the <code>unauthenticated_read_product_inventory</code> scope</li>
            <li><strong>Falls back per product</strong> to the store&apos;s own low-stock display, only where a count is still missing</li>
            <li><strong>Handles rate limits</strong> by waiting out Shopify&apos;s stated <code>Retry-After</code>, then resuming automatically</li>
            <li><strong>Exports CSV</strong> with one row per variant</li>
          </ul>
        </section>

        {job && job.scopeGranted !== null && (
          <section className="tile span-4" id="source-panel">
            <h2 className="tile__title">Inventory source</h2>
            {job.scopeGranted ? (
              <div className="inv-source granted">
                <div className="inv-source__title">✓ Storefront API — inventory permitted</div>
                <div className="inv-source__body">This store grants <code>unauthenticated_read_product_inventory</code>, so exact quantities come straight from Shopify for every variant.</div>
              </div>
            ) : (
              <div className="inv-source denied">
                <div className="inv-source__title">⚠ Store does not publish quantities</div>
                <div className="inv-source__body">
                  Shopify returned:<br /><code>{job.scopeReason ?? ''}</code><br /><br />
                  Exact counts are only available where the store displays them itself (its low-stock message).
                </div>
              </div>
            )}
          </section>
        )}

        {job && counted > 0 && (
          <section className="tile span-4" id="coverage-panel">
            <h2 className="tile__title">Coverage</h2>
            <div className="inv-coverage">
              <div className="inv-coverage__row"><span className="inv-dot inv-dot--exact" /><span>Exact quantity</span><strong>{exact}</strong></div>
              <div className="inv-coverage__row"><span className="inv-dot inv-dot--none" /><span>No count published</span><strong>{none}</strong></div>
              <div className="inv-coverage__bar"><div style={{ width: `${pct}%` }} /></div>
              <p className="inv-coverage__note">
                {job.scopeGranted
                  ? `${pct}% of variants have an exact quantity, direct from the Storefront API.`
                  : `${pct}% of variants have an exact quantity (from the store's own low-stock display). The rest are in stock, but this store publishes no number for them.`}
              </p>
            </div>
          </section>
        )}

        <InventoryResults
          visible={counted > 0}
          loading={Boolean(job && counted > 0 && !rowsReady)}
          refreshing={rowsRefreshing}
          rows={rows.items}
          total={rows.total}
          page={page}
          pageSize={pageSize}
          filter={filter}
          onFilter={(next) => { setRowsRefreshing(true); setFilter(next); setPage(0); }}
          onPage={(next) => { setRowsRefreshing(true); setPage(next); }}
        />

        <section className="tile span-12 history">
          <div className="history__head">
            <h2>Recent runs</h2>
            <button type="button" className="btn btn--danger btn--small" hidden={!historyLoaded || history.length === 0} onClick={deleteAllRuns}>Delete all</button>
          </div>
          <div className="inv-history" data-list="">
            {!historyLoaded && <ListSkeleton />}
            {historyLoaded && history.length === 0 && <p style={{ color: 'var(--text-faint)', fontSize: '0.76rem', margin: 0 }}>No runs yet.</p>}
            {history.slice(0, VISIBLE_RUNS).map((run) => (
              <div className="inv-history__item" key={run.id} onClick={() => watchJob(run.id)}>
                {run.origin.replace(/^https?:\/\//, '')} — {run.withExactQuantity} exact
                <button
                  type="button"
                  className="inv-history__delete"
                  title="Delete this run"
                  aria-label="Delete this run"
                  onClick={(event) => { event.stopPropagation(); void deleteRun(run); }}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        </section>
      </div>

      <RateLimitDialog job={job} />
    </>
  );
}
