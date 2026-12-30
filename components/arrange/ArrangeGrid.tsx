'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { rowOffsets, siteOrder, slotAt, thumbnailUrl, visibleRange, type Orders } from '@/lib/arrange';
import { ArrangeRow, type ArrangeProduct } from './ArrangeRow';

const GAP = 10;
const OVERSCAN_PX = 700;
const DRAG_START_PX = 6;
const LONG_PRESS_MS = 220;
const EDGE_PX = 90;
const MAX_SCROLL_STEP = 22;

export interface NumberedProduct {
  product: ArrangeProduct;
  number: number;
}

interface Drag {
  key: string;
  index: number;
  from: number;
  to: number;
  src: string;
}

interface Press {
  key: string;
  index: number;
  slot: number;
  src: string;
  x: number;
  y: number;
  pointerId: number;
  timer: number;
}

type Props = {
  rows: NumberedProduct[];
  orders: Orders;
  sizes: Record<string, number[]>;
  onMove: (key: string, from: number, to: number) => void;
  onReset: (key: string) => void;
  /** Products with an upload under way. */
  adding: ReadonlySet<string>;
  onAdd: (key: string) => void;
  onRemove: (key: string, slot: number) => void;
  onPreview: (key: string, slot: number) => void;
};

/**
 * The virtualised list of product rows. Row heights are computed (not measured), so only rows near the screen exist
 * in the page however many products there are. Dragging is pointer based and can never leave its own row.
 */
export function ArrangeGrid({ rows, orders, sizes, adding, onAdd, onRemove, onMove, onReset, onPreview }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const press = useRef<Press | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const [width, setWidth] = useState(0);
  const [range, setRange] = useState<[number, number]>([0, 0]);

  const narrow = width > 0 && width < 720;
  const tile = narrow ? 92 : 148;
  const cell = tile + GAP;
  const labelWidth = narrow ? 80 : 132;
  // row padding (12 each side) + the label column + the space between them
  const columns = Math.max(1, Math.floor((width - labelWidth - 36 + GAP) / cell));
  // one extra cell per row for the "Add photo" card
  const offsets = useMemo(() => rowOffsets(rows.map((r) => (orders[r.product.key]?.length ?? r.product.siteCount) + 1), columns, cell, 36 - GAP, 168), [rows, orders, columns, cell]);

  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const updateRange = useCallback(() => {
    const node = list.current;
    if (!node) return;
    const top = -node.getBoundingClientRect().top;
    const [start, end] = visibleRange(offsets, top - OVERSCAN_PX, top + window.innerHeight + OVERSCAN_PX);
    setRange((current) => (current[0] === start && current[1] === end ? current : [start, end]));
  }, [offsets]);

  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; updateRange(); });
    };
    updateRange();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [updateRange]);

  // Once a touch drag has started the page must not scroll under the finger.
  useEffect(() => {
    const node = list.current;
    if (!node) return undefined;
    const block = (event: TouchEvent) => { if (dragRef.current) event.preventDefault(); };
    node.addEventListener('touchmove', block, { passive: false });
    return () => node.removeEventListener('touchmove', block);
  }, []);

  const updateTarget = useCallback(() => {
    const current = dragRef.current;
    if (!current) return;
    const { x, y } = pointer.current;
    if (ghost.current) ghost.current.style.transform = `translate(${x - tile / 2}px, ${y - tile / 2}px) rotate(3deg)`;
    const strip = list.current?.querySelector(`[data-row="${current.key}"] .arr-strip`);
    const row = rows[current.index];
    if (!strip || !row) return;
    const box = strip.getBoundingClientRect();
    const to = slotAt(x - box.left, y - box.top, columns, cell, orders[current.key]?.length ?? row.product.siteCount);
    if (to === current.to) return;
    dragRef.current = { ...current, to };
    setDrag(dragRef.current);
  }, [rows, orders, columns, cell, tile]);

  const endPress = useCallback(() => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
    dragRef.current = null;
    setDrag(null);
  }, []);

  const startDrag = useCallback(() => {
    const current = press.current;
    if (!current) return;
    window.clearTimeout(current.timer);
    window.getSelection()?.removeAllRanges(); // text highlighted elsewhere must not ride along with the drag
    dragRef.current ={ key: current.key, index: current.index, from: current.slot, to: current.slot, src: current.src };
    setDrag(dragRef.current);
    try {
      list.current?.setPointerCapture(current.pointerId);
    } catch {
      /* the pointer is already gone: pointerup / cancel will tidy up */
    }
  }, []);

  // While dragging: scroll when near the top or bottom edge, and let Escape cancel.
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return undefined;
    let frame = 0;
    const step = () => {
      const { y } = pointer.current;
      const up = EDGE_PX + 60 - y;
      const down = y - (window.innerHeight - EDGE_PX);
      if (up > 0) window.scrollBy({ top: -Math.min(MAX_SCROLL_STEP, up / 4), behavior: 'instant' });
      else if (down > 0) window.scrollBy({ top: Math.min(MAX_SCROLL_STEP, down / 4), behavior: 'instant' });
      updateTarget();
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') endPress(); };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', onKey);
    };
  }, [dragging, updateTarget, endPress]);

  const tileAt = (target: EventTarget) => {
    const element = (target as HTMLElement).closest<HTMLElement>('.arr-tile');
    const key = element?.closest<HTMLElement>('[data-row]')?.dataset.row;
    if (!element || !key) return null;
    const index = rows.findIndex((r) => r.product.key === key);
    const slot = Number(element.dataset.slot);
    const siteIndex = (orders[key] ?? siteOrder(rows[index].product.siteCount))[slot];
    return { key, index, slot, src: rows[index].product.images[siteIndex] };
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || press.current || (event.target as HTMLElement).closest('button')) return;
    const hit = tileAt(event.target);
    if (!hit) return;
    pointer.current = { x: event.clientX, y: event.clientY };
    // Mouse drags start on movement; fingers need a short hold so that swiping still scrolls.
    const timer = event.pointerType === 'mouse' ? 0 : window.setTimeout(startDrag, LONG_PRESS_MS);
    press.current = { ...hit, x: event.clientX, y: event.clientY, pointerId: event.pointerId, timer };
  };

  const onPointerMove = (event: PointerEvent) => {
    const current = press.current;
    if (!current || event.pointerId !== current.pointerId) return;
    pointer.current = { x: event.clientX, y: event.clientY };
    if (dragRef.current) return; // the animation frame loop follows the pointer
    if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < DRAG_START_PX) return;
    if (event.pointerType === 'mouse') startDrag();
    else endPress(); // a swipe, not a long press
  };

  const onPointerUp = (event: PointerEvent) => {
    if (!press.current || event.pointerId !== press.current.pointerId) return;
    pointer.current = { x: event.clientX, y: event.clientY };
    updateTarget();
    const done = dragRef.current;
    endPress();
    if (done && done.from !== done.to) onMove(done.key, done.from, done.to);
  };

  const onClick = (event: MouseEvent) => {
    const target = event.target as HTMLElement;
    const reset = target.closest<HTMLElement>('[data-reset]');
    if (reset?.dataset.reset) {
      onReset(reset.dataset.reset);
      return;
    }
    const add = target.closest<HTMLElement>('[data-add]');
    if (add?.dataset.add) {
      onAdd(add.dataset.add);
      return;
    }
    const bin = target.closest<HTMLElement>('[data-delete]');
    const binKey = bin?.closest<HTMLElement>('[data-row]')?.dataset.row;
    if (bin && binKey) {
      onRemove(binKey, Number(bin.dataset.delete));
      return;
    }
    const eye = target.closest<HTMLElement>('[data-preview]');
    const key = eye?.closest<HTMLElement>('[data-row]')?.dataset.row;
    if (eye && key) onPreview(key, Number(eye.dataset.preview));
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.target as HTMLElement).closest('button') || event.ctrlKey || event.metaKey) return;
    const hit = tileAt(event.target);
    if (!hit) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onPreview(hit.key, hit.slot);
      return;
    }
    if (event.key === 'Delete') {
      event.preventDefault();
      onRemove(hit.key, hit.slot);
      return;
    }
    const count = orders[hit.key]?.length ?? rows[hit.index].product.siteCount;
    const moves: Record<string, number> = { ArrowLeft: hit.slot - 1, ArrowRight: hit.slot + 1, ArrowUp: hit.slot - columns, ArrowDown: hit.slot + columns, Home: 0, End: count - 1 };
    const to = moves[event.key];
    if (to === undefined) return;
    event.preventDefault();
    if (to >= 0 && to < count) onMove(hit.key, hit.slot, to);
  };

  // The dragged row stays mounted even when auto-scroll carries it off screen.
  const indexes: number[] = [];
  for (let i = range[0]; i < Math.min(range[1], rows.length); i += 1) indexes.push(i);
  if (drag && rows[drag.index] && !indexes.includes(drag.index)) indexes.push(drag.index);

  return (
    <>
      <div
        ref={list}
        className={`arr-list${drag ? ' is-dragging' : ''}${narrow ? ' is-narrow' : ''}`}
        style={{ height: offsets[offsets.length - 1] }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={endPress}
        onClick={onClick}
        onKeyDown={onKeyDown}
        // The browser's own drag would move a see-through copy instead of the tile.
        onDragStart={(event) => event.preventDefault()}
        onContextMenu={(event) => { if (press.current) event.preventDefault(); }}
      >
        {width > 0 && indexes.map((index) => {
          const { product, number } = rows[index];
          const active = drag?.key === product.key;
          return (
            <ArrangeRow
              key={product.key}
              product={product}
              number={number}
              top={offsets[index]}
              height={offsets[index + 1] - offsets[index]}
              columns={columns}
              cell={cell}
              tile={tile}
              order={orders[product.key]}
              sizes={sizes[product.key]}
              adding={adding.has(product.key)}
              dragFrom={active ? drag.from : null}
              dragTo={active ? drag.to : null}
            />
          );
        })}
      </div>
      {drag && (
        <div ref={ghost} className="arr-ghost" style={{ width: tile, height: tile, transform: `translate(${pointer.current.x - tile / 2}px, ${pointer.current.y - tile / 2}px)` }} aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={thumbnailUrl(drag.src)} alt="" referrerPolicy="no-referrer" />
        </div>
      )}
    </>
  );
}
