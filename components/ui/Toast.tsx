'use client';

import { useEffect, useRef } from 'react';

export interface ToastState {
  /** A new id restarts the auto-dismiss timer. */
  id: number;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

type Props = {
  toast: ToastState | null;
  onClose: () => void;
  /** How long it stays before dismissing itself. */
  durationMs?: number;
};

/** A small notice at the bottom of the screen, with an optional action such as Undo. */
export function Toast({ toast, onClose, durationMs = 8000 }: Props) {
  const id = toast?.id;
  // The latest onClose without restarting the timer every time the parent re-renders.
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (id === undefined) return undefined;
    const timer = setTimeout(() => close.current(), durationMs);
    return () => clearTimeout(timer);
  }, [id, durationMs]);

  if (!toast) return null;
  return (
    <div className="toast" role="status" aria-live="polite" key={toast.id}>
      <span className="toast__message">{toast.message}</span>
      {toast.actionLabel && <button type="button" className="toast__action" onClick={toast.onAction}>{toast.actionLabel}</button>}
      <button type="button" className="toast__close" aria-label="Dismiss" onClick={onClose}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
      </button>
    </div>
  );
}
