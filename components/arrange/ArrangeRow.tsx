'use client';

import { memo } from 'react';
import { moveItem, siteOrder, thumbnailUrl } from '@/lib/arrange';

export interface ArrangeProduct {
  key: string;
  name: string;
  sku: string;
  url: string;
  /** The site's photos first (`siteCount` of them), then any the user added. */
  images: string[];
  siteCount: number;
  order: number[] | null;
}

type Props = {
  product: ArrangeProduct;
  number: number;
  top: number;
  height: number;
  columns: number;
  cell: number;
  tile: number;
  order: number[] | undefined;
  /** Site indexes of this product's size photos, once checked. */
  sizes: number[] | undefined;
  adding: boolean;
  /** Set only on the row being dragged: the slot picked up and the slot it would drop into. */
  dragFrom: number | null;
  dragTo: number | null;
};

/** Scraped and imported addresses are untrusted: only real web links become clickable. */
const isWebAddress = (url: string) => /^https?:\/\//i.test(url);

/**
 * One product: its number and SKU on the left, its photos on the right. Tiles stay in site order in the DOM and are
 * placed with transforms, so reordering glides and no image is ever re-created. Memoised so a drag only redraws its row.
 */
export const ArrangeRow = memo(function ArrangeRow({ product, number, top, height, columns, cell, tile, order, sizes, adding, dragFrom, dragTo }: Props) {
  const base = order ?? siteOrder(product.siteCount);
  const shown = dragFrom !== null && dragTo !== null ? moveItem(base, dragFrom, dragTo) : base;
  const slotOf = new Array<number | undefined>(product.images.length);
  shown.forEach((siteIndex, slot) => { slotOf[siteIndex] = slot; });
  const lifted = dragFrom === null ? null : base[dragFrom];
  const label = product.sku || product.name || `product ${number}`;
  const position = (slot: number) => `translate(${(slot % columns) * cell}px, ${Math.floor(slot / columns) * cell}px)`;

  return (
    <section className="arr-row" style={{ transform: `translateY(${top}px)`, height: height - 12 }} data-row={product.key} aria-label={`Product ${number}: ${label}`}>
      <div className="arr-id">
        <span className="arr-id__num">{number}</span>
        <span className="arr-id__sku" title={product.name}>{product.sku || 'No SKU'}</span>
        <span className="arr-id__name" title={product.name}>{product.name}</span>
        <span className="arr-id__actions">
          {isWebAddress(product.url) && (
            <a className="arr-id__link" href={product.url} target="_blank" rel="noopener noreferrer" title="Open this product on the site" aria-label={`View ${label} on the site (opens in a new tab)`}>View ↗</a>
          )}
          {order && <button type="button" className="arr-id__reset" data-reset={product.key} title="Back to the site's photos and order">Reset</button>}
        </span>
      </div>
      <div className="arr-strip" style={{ height: Math.ceil((shown.length + 1) / columns) * cell }}>
        {product.images.map((src, siteIndex) => {
          const slot = slotOf[siteIndex];
          if (slot === undefined) return null; // deleted
          const isAdded = siteIndex >= product.siteCount;
          const moved = !isAdded && slot !== siteIndex;
          const isSize = sizes?.includes(siteIndex) ?? false;
          return (
            <div
              key={src}
              className={`arr-tile${lifted === siteIndex ? ' is-lifted' : ''}${moved ? ' is-moved' : ''}${isSize ? ' is-size' : ''}${isAdded ? ' is-added' : ''}`}
              style={{ width: tile, height: tile, transform: position(slot) }}
              data-slot={slot}
              tabIndex={0}
              role="button"
              aria-label={`${label}, photo at position ${slot + 1} of ${shown.length}${isAdded ? ', added by you' : ''}${isSize ? ', size photo' : ''}${moved ? `, site position ${siteIndex + 1}` : ''}. Arrow keys move it, Delete removes it.`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- images come from arbitrary scraped stores */}
              <img src={thumbnailUrl(src)} alt="" loading="lazy" decoding="async" draggable={false} referrerPolicy="no-referrer" />
              <span className="arr-tile__pos">{slot + 1}</span>
              {isSize && <span className="arr-tile__size">Size</span>}
              {isAdded && <span className="arr-tile__was">added</span>}
              {moved && <span className="arr-tile__was" title="Position on the site">site {siteIndex + 1}</span>}
              <button type="button" className="arr-tile__eye" data-preview={slot} aria-label={`Preview photo ${slot + 1}`} title="Preview">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>
              </button>
              <button type="button" className="arr-tile__eye arr-tile__bin" data-delete={slot} aria-label={`Delete photo ${slot + 1}`} title="Delete">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M5 7l1 13h12l1-13M9 7V4h6v3" /></svg>
              </button>
            </div>
          );
        })}
        <button type="button" className="arr-add" style={{ width: tile, height: tile, transform: position(shown.length) }} data-add={product.key} disabled={adding} aria-label={`Add photos to ${label}`}>
          <span className="arr-add__plus" aria-hidden="true">{adding ? '…' : '+'}</span>
          <span>{adding ? 'Adding' : 'Add photo'}</span>
        </button>
      </div>
    </section>
  );
});
