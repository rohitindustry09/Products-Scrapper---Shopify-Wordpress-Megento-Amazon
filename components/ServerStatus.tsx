'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useInterval } from '@/lib/hooks';
import { Skeleton } from './ui/Skeleton';

const STATUS_REFRESH_MS = 30_000;

interface Status {
  state: 'checking' | 'ok' | 'down';
  text: string;
}

/** The sidebar footer chip: whether the dashboard server answers, and how many runs are saved. */
export function ServerStatus() {
  const [status, setStatus] = useState<Status>({ state: 'checking', text: 'Checking…' });

  const check = useCallback(() => {
    api<{ jobs?: unknown[] }>('/jobs', { cache: 'no-store' })
      .then((data) => {
        const count = data.jobs?.length ?? 0;
        setStatus({ state: 'ok', text: `Online · ${count} saved run${count === 1 ? '' : 's'}` });
      })
      .catch(() => setStatus({ state: 'down', text: 'Server not reachable' }));
  }, []);

  useEffect(check, [check]);
  useInterval(() => { if (!document.hidden) check(); }, STATUS_REFRESH_MS, true);

  return (
    <div className="side__foot" id="server-status" data-state={status.state}>
      <span className="status-dot" aria-hidden="true" />
      <span className="side__foot-text"><strong>Local dashboard</strong>{status.state === 'checking' ? <Skeleton className="skel--line" style={{ width: 96, marginTop: 4 }} /> : <small key={status.state} className="swap">{status.text}</small>}</span>
    </div>
  );
}
