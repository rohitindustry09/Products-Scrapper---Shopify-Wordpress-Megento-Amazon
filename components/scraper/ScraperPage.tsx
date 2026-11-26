'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, getErrorMessage } from '@/lib/api';
import { storage, useItemsPerLoad } from '@/lib/hooks';
import { FINISHED_STATUSES, RUNNING_STATUSES, type JobSummary, type Page, type Product } from '@/lib/types';
import { FailuresPanel } from './FailuresPanel';
import { HistoryCard } from './HistoryCard';
import { JobPanel } from './JobPanel';
import { NewScrapeCard } from './NewScrapeCard';
import { ResultsPanel } from './ResultsPanel';
import { JobSkeleton } from '../ui/Skeleton';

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
          setResults(next);
          setResultsReady(true);
          setPageLoading(false);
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
  }, [jobId, page, pageSize, loadHistory]);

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
          items={results.items}
          page={page}
          pageSize={pageSize}
          onPage={(next) => { setPageLoading(true); setPage(next); }}
        />
      </div>
    </>
  );
}
