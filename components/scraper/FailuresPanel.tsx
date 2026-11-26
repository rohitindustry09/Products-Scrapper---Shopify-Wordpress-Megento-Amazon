'use client';

import { useEffect, useState } from 'react';
import { api, getErrorMessage, post } from '@/lib/api';
import type { Failure } from '@/lib/types';

type Props = {
  jobId: string;
  failedCount: number;
  onClose: () => void;
  onRetry: (jobId: string) => void;
};

/** Products that could not be scraped, with a one-click retry (only those are fetched again; the rest come from the cache). */
export function FailuresPanel({ jobId, failedCount, onClose, onRetry }: Props) {
  const [failures, setFailures] = useState<Failure[]>([]);
  const [retrying, setRetrying] = useState(false);

  // Re-read as more failures arrive while the job is still scraping.
  useEffect(() => {
    let stale = false;
    api<{ failures: Failure[] }>(`/jobs/${jobId}/failures`)
      .then((data) => { if (!stale) setFailures(data.failures); })
      .catch(() => { /* keep what is shown */ });
    return () => { stale = true; };
  }, [jobId, failedCount]);

  const retry = async () => {
    setRetrying(true);
    try {
      const { jobId: nextId } = await post<{ jobId: string }>(`/jobs/${jobId}/retry-failed`);
      onRetry(nextId);
    } catch (error) {
      alert(`Couldn't start retry: ${getErrorMessage(error)}`);
    } finally {
      setRetrying(false);
    }
  };

  return (
    <section className="tile is-main span-12 failures" id="failures">
      <div className="failures__head">
        <h3>Failed products</h3>
        <div className="failures__actions">
          <button type="button" className="btn btn--primary btn--small" disabled={retrying} onClick={retry}>{retrying ? 'Retrying…' : 'Retry Failed'}</button>
          <button type="button" className="btn btn--ghost btn--small" onClick={onClose}>Close</button>
        </div>
      </div>
      <div className="failures__list">
        {failures.length === 0 && <p style={{ color: 'var(--text-faint)', fontSize: '0.85rem' }}>No failures.</p>}
        {failures.map((failure, index) => (
          <div className="failure-row" key={`${failure.input}-${index}`}>
            <div className="failure-row__input">{failure.input}</div>
            <div className="failure-row__error">{failure.error}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
