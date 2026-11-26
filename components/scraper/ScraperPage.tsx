'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, getErrorMessage, post } from '@/lib/api';
import { storage, useItemsPerLoad } from '@/lib/hooks';
import { FINISHED_STATUSES, RUNNING_STATUSES, type JobSummary, type Page, type Product } from '@/lib/types';
import { FailuresPanel } from './FailuresPanel';
import { HistoryCard } from './HistoryCard';
import { JobPanel } from './JobPanel';
import { NewScrapeCard } from './NewScrapeCard';
import { ResultsPanel } from './ResultsPanel';
import { JobSkeleton } from '../ui/Skeleton';
import { Toast, type ToastState } from '../ui/Toast';

const ACTIVE_JOB_KEY = 'scraper.activeJobId';
const POLL_MS = 1500;
const EMPTY_RESULTS: Page<Product> = { total: 0, items: [] };

export function ScraperPage() {
  const pageSize = useItemsPerLoad();
  const [jobId, setJobId] = useState<string | null>(null);
  const [job, setJob] = useState<JobSummary | null>(null);
  const [results, setResults] = useState<Page<Product>>(EMPTY_RESULTS);
  const [page, setPage] = useState(0);
  const [failuresOpen, setFailuresOpen] = useState(false);
  const [recentJobs, setRecentJobs] = useState<JobSummary[]>([]);
  const [loadError, setLoadError] = useState('');
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [resultsReady, setResultsReady] = useState(false);
  const [pageLoading, setPageLoading] = useState(false);
  const [removing, setRemoving] = useState<ReadonlySet<Product>>(new Set());
  const [toast, setToast] = useState<ToastState | null>(null);
  // Bumped after a product is removed or restored, so the finished job's list is read again.
  const [refreshNonce, setRefreshNonce] = useState(0);
  const scrollOnLoad = useRef(false);

  const loadHistory = useCallback(async () => {
    try {
      const { jobs } = await api<{ jobs: JobSummary[] }>('/jobs');
      setRecentJobs(jobs);
    } catch {
      /* the list just stays as it was */
    } finally {
      setHistoryLoaded(true);
    }
  }, []);

  const watchJob = useCallback((id: string, options: { scroll?: boolean } = {}) => {
    storage.set(ACTIVE_JOB_KEY, id);
    scrollOnLoad.current = Boolean(options.scroll);
    setJob(null);
    setResults(EMPTY_RESULTS);
    setResultsReady(false);
    setPageLoading(false);
    setPage(0);
    setFailuresOpen(false);
    setLoadError('');
    setJobId(id);
  }, []);

  const forgetActiveJob = useCallback(() => {
    storage.remove(ACTIVE_JOB_KEY);
    setJobId(null);
    setJob(null);
    setResults(EMPTY_RESULTS);
  }, []);

  // Poll the active job (and the visible results page) until it settles.
  useEffect(() => {
    if (!jobId) return undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      try {
        const summary = await api<JobSummary>(`/jobs/${jobId}`);
        if (stopped) return;
        setJob(summary);
        if (summary.scrapedCount > 0) {
          const next = await api<Page<Product>>(`/jobs/${jobId}/results?offset=${page * pageSize}&limit=${pageSize}`);
          if (stopped) return;
          // Removing the last product on a page leaves it empty: step back to the previous page.
          if (next.items.length === 0 && page > 0) {
            setPage(page - 1);
            return;
          }
          setResults(next);
          setResultsReady(true);
          setPageLoading(false);
        } else {
          setResults((current) => (current.total > 0 ? EMPTY_RESULTS : current));
        }
        if (FINISHED_STATUSES.includes(summary.status)) {
          void loadHistory();
          return;
        }
      } catch (error) {
        if (!stopped) setLoadError(getErrorMessage(error));
        return;
      }
      timer = setTimeout(tick, POLL_MS);
    };
    void tick();

    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [jobId, page, pageSize, loadHistory, refreshNonce]);

  // The job card sits below the forms: bring it into view when the user starts, resumes or opens a job.
  useEffect(() => {
    if (job && scrollOnLoad.current) {
      scrollOnLoad.current = false;
      const smooth = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--motion')) > 0;
      document.getElementById('job-panel')?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    }
  }, [job]);

  // Reattach after a refresh. The browser extension opens the dashboard as /?job=<id> right after it starts a scrape.
  useEffect(() => {
    void loadHistory();
    let id = new URLSearchParams(location.search).get('job');
    if (id) history.replaceState(null, '', location.pathname);
    id ??= storage.get(ACTIVE_JOB_KEY);
    if (!id) return;
    const candidate = id;
    api(`/jobs/${candidate}`)
      .then(() => watchJob(candidate))
      .catch(() => storage.remove(ACTIVE_JOB_KEY));
  }, [loadHistory, watchJob]);

  const deleteJob = async (target: JobSummary) => {
    if (RUNNING_STATUSES.includes(target.status)) {
      alert('This job is still running. Cancel it first, then delete it.');
      return;
    }
    if (!confirm('Delete this job and its saved results? (Products already cached stay cached.)')) return;
    try {
      await api(`/jobs/${target.id}`, { method: 'DELETE' });
      if (jobId === target.id) forgetActiveJob();
      await loadHistory();
    } catch (error) {
      alert(`Couldn't delete: ${getErrorMessage(error)}`);
    }
  };

  const deleteAllJobs = async () => {
    if (!confirm('Delete ALL jobs and their saved results? Running jobs are kept. (Products already cached stay cached.)')) return;
    try {
      const { deleted, skippedRunning } = await api<{ deleted: number; skippedRunning: number }>('/jobs', { method: 'DELETE' });
      if (jobId) {
        try {
          await api(`/jobs/${jobId}`);
        } catch {
          forgetActiveJob();
        }
      }
      await loadHistory();
      if (skippedRunning > 0) alert(`Deleted ${deleted} job(s). ${skippedRunning} running job(s) were kept — cancel them to delete.`);
    } catch (error) {
      alert(`Couldn't delete: ${getErrorMessage(error)}`);
    }
  };

  const openJob = (id: string) => watchJob(id, { scroll: true });

  const restoreProduct = async (id: string, product: Product, index: number) => {
    try {
      await post(`/jobs/${id}/products`, { product, index });
      setToast(null);
      setRefreshNonce((value) => value + 1);
      void loadHistory();
    } catch (error) {
      alert(`Couldn't undo: ${getErrorMessage(error)}`);
    }
  };

  /** Removes an accidentally scraped product from the job. The card plays its exit animation while the server saves it. */
  const removeProduct = async (product: Product) => {
    if (!job) return;
    const id = job.id;
    // Position in the whole job, so products that share a page URL are told apart.
    const position = page * pageSize + results.items.indexOf(product);
    const motion = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--motion')) > 0;
    setRemoving((current) => new Set(current).add(product));
    try {
      const [{ index }] = await Promise.all([
        api<{ index: number }>(`/jobs/${id}/products`, { method: 'DELETE', body: JSON.stringify({ url: product.url, position }) }),
        new Promise((resolve) => setTimeout(resolve, motion ? 260 : 0)),
      ]);
      setResults((current) => ({ total: Math.max(0, current.total - 1), items: current.items.filter((item) => item !== product) }));
      setRefreshNonce((value) => value + 1);
      void loadHistory();
      setToast({ id: Date.now(), message: `Removed "${product.name}".`, actionLabel: 'Undo', onAction: () => void restoreProduct(id, product, index) });
    } catch (error) {
      alert(`Couldn't remove: ${getErrorMessage(error)}`);
    } finally {
      setRemoving((current) => {
        const next = new Set(current);
        next.delete(product);
        return next;
      });
    }
  };

  return (
    <>
      <div className="page-head">
        <h1 data-text-reveal="">Product Scraper</h1>
        <p>Pull every product — name, price, images, SKU and custom spec fields — from Shopify, WordPress, Magento or Amazon.</p>
      </div>

      <div className="bento">
        <NewScrapeCard onStart={openJob} />
        <HistoryCard jobs={recentJobs} loading={!historyLoaded} onOpen={openJob} onDelete={deleteJob} onDeleteAll={deleteAllJobs} />

        {jobId && !job && !loadError && <JobSkeleton />}
        {job && <JobPanel key={job.id} job={job} onFailuresToggle={() => setFailuresOpen((open) => !open)} onResumed={openJob} />}
        {loadError && <p className="probe-result fail span-12">Error: {loadError}</p>}
        {job && failuresOpen && (
          <FailuresPanel jobId={job.id} failedCount={job.failedCount} onClose={() => setFailuresOpen(false)} onRetry={openJob} />
        )}
        <ResultsPanel
          loading={Boolean(job && job.scrapedCount > 0 && !resultsReady)}
          refreshing={pageLoading}
          total={results.total}
          totalImages={job?.totalImages ?? 0}
          items={results.items}
          page={page}
          pageSize={pageSize}
          onPage={(next) => { setPageLoading(true); setPage(next); }}
          removing={removing}
          onRemove={removeProduct}
        />
      </div>
      <Toast toast={toast} onClose={() => setToast(null)} />
    </>
  );
}
