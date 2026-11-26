'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';

const SETTINGS_KEY = 'ui.settings.v1';
const DEFAULT_ITEMS_PER_LOAD = 100;

function readItemsPerLoad(): number {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as { itemsPerLoad?: number };
    return Number(saved.itemsPerLoad) || DEFAULT_ITEMS_PER_LOAD;
  } catch {
    return DEFAULT_ITEMS_PER_LOAD;
  }
}

function subscribeToSettings(onChange: () => void): () => void {
  window.addEventListener('ui:change', onChange);
  return () => window.removeEventListener('ui:change', onChange);
}

/** "Items per load" from the Appearance panel (50 / 100 / 200). Only changes how much is shown, never the data. */
export function useItemsPerLoad(): number {
  return useSyncExternalStore(subscribeToSettings, readItemsPerLoad, () => DEFAULT_ITEMS_PER_LOAD);
}

/** localStorage that tolerates private mode (the value just is not remembered). */
export const storage = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* private mode: resume-on-refresh just won't work */
    }
  },
  remove(key: string): void {
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  },
};

function cssNumber(name: string): number {
  return Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;
}

/** Counts up to `target` once `enabled` turns true, honouring the Appearance motion setting. */
export function useCountUp(target: number, enabled: boolean): number {
  const [shown, setShown] = useState(target);

  useEffect(() => {
    if (!enabled) {
      setShown(target);
      return undefined;
    }
    const duration = cssNumber('--d-slow') * cssNumber('--motion');
    if (!duration || target < 2) {
      setShown(target);
      return undefined;
    }
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      setShown(Math.round(target * (1 - (1 - t) ** 3)));
      if (t < 1 && !document.hidden) frame = requestAnimationFrame(tick);
      else setShown(target);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, enabled]);

  return shown;
}

/** Calls `callback` every `intervalMs` while `active`. */
export function useInterval(callback: () => void, intervalMs: number, active: boolean): void {
  useEffect(() => {
    if (!active) return undefined;
    const id = setInterval(callback, intervalMs);
    return () => clearInterval(id);
  }, [callback, intervalMs, active]);
}
