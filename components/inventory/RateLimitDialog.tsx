'use client';

import { useEffect, useState } from 'react';
import type { InventoryJobSummary } from '@/lib/types';

const TICK_MS = 250;

type Props = {
  job: InventoryJobSummary | null;
};

/** Shown while Shopify is throttling: counts down the wait Shopify asked for. Esc hides it; the run keeps going. */
export function RateLimitDialog({ job }: Props) {
  const rateLimited = Boolean(job?.rateLimited);
  const resumesAt = job?.rateLimitResumesAt ? new Date(job.rateLimitResumesAt).getTime() : 0;
  const [dismissed, setDismissed] = useState(false);
  const [remaining, setRemaining] = useState(0);

  // It reappears only for the next rate limit.
  useEffect(() => {
    if (!rateLimited) setDismissed(false);
  }, [rateLimited]);

  useEffect(() => {
    if (!rateLimited || !resumesAt) return undefined;
    const tick = () => setRemaining(Math.max(0, Math.ceil((resumesAt - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, TICK_MS);
    return () => clearInterval(id);
  }, [rateLimited, resumesAt]);

  useEffect(() => {
    if (!rateLimited || dismissed) return undefined;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setDismissed(true); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [rateLimited, dismissed]);

  return (
    <div className="inv-modal-backdrop" data-dialog="" role="dialog" aria-modal="true" aria-labelledby="rate-title" hidden={!rateLimited || dismissed}>
      <div className="inv-modal">
        <div className="inv-modal__icon" aria-hidden="true">&#9203;</div>
        <h2 id="rate-title">Rate limit exceeded</h2>
        <p>Shopify is throttling requests. Waiting the interval Shopify asked for, then resuming automatically — nothing is lost.</p>
        <div className="inv-countdown"><span>{remaining}</span><small>seconds until retry</small></div>
        <p className="inv-modal__meta">Shopify asked us to wait {job?.rateLimitRetryAfterSeconds}s · rate limit hit {job?.rateLimitHits}× this run</p>
        <p className="inv-modal__esc">Press Esc to hide this — the run keeps going.</p>
      </div>
    </div>
  );
}
