'use client';

import { useEffect, useState } from 'react';
import { api, getErrorMessage, post } from '@/lib/api';
import { PLATFORM_LABELS, jobTarget } from '@/lib/format';
import { useCountUp } from '@/lib/hooks';
import { RESUMABLE_STATUSES, RUNNING_STATUSES, type JobSummary } from '@/lib/types';
import { MediaExportOptions, useMediaExport } from './MediaExport';

const TOP_CAPPED_NAMES = 3;

interface CappedProduct {
  name: string;
  totalFound: number;
}

type Props = {
  job: JobSummary;
  onFailuresToggle: () => void;
  onResumed: (jobId: string) => void;
};

function cappedMessage(capped: CappedProduct[]): string {
  const names = capped.slice(0, TOP_CAPPED_NAMES).map((p) => `${p.name} (${p.totalFound} images)`).join(', ');
  const more = capped.length > TOP_CAPPED_NAMES ? ` and ${capped.length - TOP_CAPPED_NAMES} more` : '';
  return `⚠ ${capped.length} product(s) have more than 250 images — Shopify's per-product limit. The Shopify import file keeps only the first 250 for: ${names}${more}. (The regular CSV export still has all of them.)`;
}

/** The active job: live counts, progress, cancel / resume, the exports and the media-export options. */
export function JobPanel({ job, onFailuresToggle, onResumed }: Props) {
  const media = useMediaExport(job.id, job.maxImages ?? 0);
  const [cappedWarning, setCappedWarning] = useState('');
  const [resuming, setResuming] = useState(false);

  const running = RUNNING_STATUSES.includes(job.status);
  const done = job.status === 'done';
  const scraped = useCountUp(job.scrapedCount, done);
  const total = useCountUp(job.totalDiscovered, done);

  // Tells you up front which products will have their image count trimmed to 250 in the Shopify import file.
  useEffect(() => {
    setCappedWarning('');
    if (!done) return undefined;
    let stale = false;
    api<{ cappedProducts: CappedProduct[] }>(`/jobs/${job.id}/export-shopify/capped-products`)
      .then(({ cappedProducts }) => { if (!stale && cappedProducts.length > 0) setCappedWarning(cappedMessage(cappedProducts)); })
      .catch(() => { /* non-critical: leave the warning hidden */ });
    return () => { stale = true; };
  }, [job.id, done]);

  const cancel = async () => {
    try {
      await post(`/jobs/${job.id}/cancel`);
    } catch (error) {
      alert(`Couldn't cancel: ${getErrorMessage(error)}`);
    }
  };

  const resume = async () => {
    setResuming(true);
    try {
      const { jobId } = await post<{ jobId: string }>(`/jobs/${job.id}/resume`);
      onResumed(jobId);
    } catch (error) {
      alert(`Couldn't resume: ${getErrorMessage(error)}`);
    } finally {
      setResuming(false);
    }
  };

  const progress = job.totalDiscovered > 0
    ? Math.min(100, Math.round(((job.scrapedCount + job.failedCount) / job.totalDiscovered) * 100))
    : (done ? 100 : 8);
  const hasResults = job.scrapedCount > 0;
  const mediaDisabled = media.href === null;

  return (
    <section className={`tile is-main span-12 job${running ? ' is-live' : ''}`} id="job-panel">
      <div className="job__head">
        <div>
          <h2 id="job-title">{PLATFORM_LABELS[job.platform] ?? job.platform} — {jobTarget(job)}</h2>
          <p className="job__status">
            <span className="spinner" aria-hidden="true" />
            <span role="status" key={job.status} className="swap">{job.status === 'error' ? `Error: ${job.error}` : job.statusMessage}</span>
          </p>
        </div>
        <div className="export-group">
          <button type="button" className="btn btn--danger" hidden={!running} disabled={Boolean(job.cancelRequested)} onClick={cancel}>Cancel</button>
          <button type="button" className="btn btn--primary" hidden={!RESUMABLE_STATUSES.includes(job.status)} disabled={resuming} onClick={resume}>Resume</button>
          <a className="btn btn--primary" hidden={!hasResults || running} href={`/arrange/${job.id}`} target="_blank" rel="noopener" title="Open the photo grid in a new tab: drag to reorder each product's photos, then download">Arrange photos ↗</a>
          <a className="btn btn--primary" hidden={!hasResults} href={`/api/jobs/${job.id}/export.csv`}>Export CSV</a>
          <a
            className="btn btn--ghost"
            hidden={!hasResults}
            href={`/api/jobs/${job.id}/export-shopify.csv`}
            title="Shopify products_export format — Handle/Title/Body (HTML)/Tags/Image Src+Position/Variant Price+Compare At Price, plus one metafield column for every scraped custom field"
          >
            Export as Shopify Import
          </a>
          <a
            className="btn btn--ghost"
            hidden={!hasResults}
            href={media.href ?? undefined}
            aria-disabled={mediaDisabled ? 'true' : undefined}
            onClick={(event) => { if (mediaDisabled) event.preventDefault(); }}
            title={media.title}
          >
            Export Media (ZIP)
          </a>
        </div>
      </div>
      <div className="stats">
        <div className="stat"><span>{scraped}</span><label>products</label></div>
        <div className="stat"><span>{(job.totalImages ?? 0).toLocaleString()}</span><label>images</label></div>
        <button type="button" className="stat stat--warn stat--clickable" hidden={job.failedCount === 0} onClick={onFailuresToggle}>
          <span>{job.failedCount}</span><label>failed — view</label>
        </button>
        <div className="stat"><span>{total}</span><label>found</label></div>
      </div>
      <div className="progress-bar"><div className="progress-bar__fill" style={{ width: `${progress}%` }} /></div>
      <p className="capped-warning" hidden={!cappedWarning}>{cappedWarning}</p>
      {hasResults && <MediaExportOptions model={media} />}
    </section>
  );
}
