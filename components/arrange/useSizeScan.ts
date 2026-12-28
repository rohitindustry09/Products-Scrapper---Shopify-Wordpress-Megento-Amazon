'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, getErrorMessage } from '@/lib/api';

const BATCH = 10;

export interface ScanState {
  running: boolean;
  checked: number;
  total: number;
  failed: number;
  error: string;
}

interface BatchResult {
  found: Record<string, number[]>;
  failed: number;
}

const IDLE: ScanState = { running: false, checked: 0, total: 0, failed: 0, error: '' };

/** Checks products in small batches, so green marks appear as it goes and it can be stopped at any point. */
export function useSizeScan(jobId: string) {
  /** Site indexes of the size photos, per checked product (an empty list means it has none). */
  const [sizes, setSizes] = useState<Record<string, number[]>>({});
  const [scan, setScan] = useState<ScanState>(IDLE);
  const controller = useRef<AbortController | null>(null);

  const stop = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
    setScan((current) => ({ ...current, running: false }));
  }, []);

  useEffect(() => () => controller.current?.abort(), []);

  const start = useCallback(async (keys: string[]) => {
    controller.current?.abort();
    const own = new AbortController();
    controller.current = own;
    setScan({ ...IDLE, running: true, total: keys.length });
    try {
      for (let at = 0; at < keys.length; at += BATCH) {
        const batch = keys.slice(at, at + BATCH);
        const result = await api<BatchResult>(`/jobs/${jobId}/size-photos`, { method: 'POST', body: JSON.stringify({ keys: batch }), signal: own.signal });
        if (own.signal.aborted) return;
        setSizes((current) => ({ ...current, ...result.found }));
        setScan((current) => ({ ...current, checked: at + batch.length, failed: current.failed + result.failed }));
      }
      setScan((current) => ({ ...current, running: false }));
    } catch (failure) {
      if (!own.signal.aborted) setScan((current) => ({ ...current, running: false, error: getErrorMessage(failure) }));
    }
  }, [jobId]);

  return { sizes, scan, start, stop };
}
