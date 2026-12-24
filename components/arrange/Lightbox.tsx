'use client';

import { useEffect, useRef } from 'react';

type Props = {
  title: string;
  /** The product's photos in their current order. */
  images: string[];
  slot: number;
  onSlot: (slot: number) => void;
  onClose: () => void;
};

/** Full-size preview of one photo, with previous / next inside the same product. */
export function Lightbox({ title, images, slot, onSlot, onClose }: Props) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const count = images.length;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    return () => opener?.focus?.({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      else if (event.key === 'ArrowLeft') onSlot((slot - 1 + count) % count);
      else if (event.key === 'ArrowRight') onSlot((slot + 1) % count);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [slot, count, onSlot, onClose]);

  return (
    <div className="arr-light" role="dialog" aria-modal="true" aria-label={`Preview: ${title}`} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="arr-light__bar">
        <span className="arr-light__title">{title}</span>
        <span>{slot + 1} / {count}</span>
        <a className="btn btn--ghost btn--small" href={images[slot]} target="_blank" rel="noopener noreferrer">Original ↗</a>
        <button type="button" ref={closeButton} className="btn btn--primary btn--small" onClick={onClose}>Close</button>
      </div>
      <button type="button" className="arr-light__nav arr-light__nav--prev" aria-label="Previous photo" disabled={count < 2} onClick={() => onSlot((slot - 1 + count) % count)}>‹</button>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img key={images[slot]} className="arr-light__img" src={images[slot]} alt={`${title}, photo ${slot + 1}`} referrerPolicy="no-referrer" />
      <button type="button" className="arr-light__nav arr-light__nav--next" aria-label="Next photo" disabled={count < 2} onClick={() => onSlot((slot + 1) % count)}>›</button>
    </div>
  );
}
