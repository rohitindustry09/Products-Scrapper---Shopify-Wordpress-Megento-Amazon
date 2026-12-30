/** Pure logic for the "Arrange photos" page: reordering, undo/redo and row virtualization. */

/** Only rows that differ from the site are stored: product key -> site indexes in their new order. */
export type Orders = Record<string, number[]>;

export interface Change {
  key: string;
  /** How many photos the site has: a row equal to 0..site-1 is untouched and not stored. */
  site: number;
  before: number[];
  after: number[];
}

export interface History {
  orders: Orders;
  past: Change[][];
  future: Change[][];
}

const HISTORY_LIMIT = 500;

export const emptyHistory = (orders: Orders): History => ({ orders, past: [], future: [] });

export const siteOrder = (length: number): number[] => Array.from({ length }, (_, index) => index);

export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item === undefined) return next;
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item);
  return next;
}

const sameList = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((value, i) => value === b[i]);
const isSiteOrder = (order: readonly number[], site: number): boolean => order.length === site && order.every((value, i) => value === i);

function withOrder(orders: Orders, key: string, order: number[], site: number): Orders {
  if (!isSiteOrder(order, site)) return { ...orders, [key]: order };
  const { [key]: _removed, ...rest } = orders;
  return rest;
}

const apply = (orders: Orders, changes: Change[], side: 'before' | 'after'): Orders =>
  changes.reduce((result, change) => withOrder(result, change.key, change[side], change.site), orders);

/** Applies one user action (one or many rows). A new action clears the redo stack. */
export function commit(history: History, changes: Change[]): History {
  const real = changes.filter((change) => !sameList(change.before, change.after));
  if (real.length === 0) return history;
  return { orders: apply(history.orders, real, 'after'), past: [...history.past, real].slice(-HISTORY_LIMIT), future: [] };
}

export function undo(history: History): History {
  const changes = history.past[history.past.length - 1];
  if (!changes) return history;
  return { orders: apply(history.orders, changes, 'before'), past: history.past.slice(0, -1), future: [...history.future, changes] };
}

export function redo(history: History): History {
  const changes = history.future[history.future.length - 1];
  if (!changes) return history;
  return { orders: apply(history.orders, changes, 'after'), past: [...history.past, changes], future: history.future.slice(0, -1) };
}

export function sameOrders(a: Orders, b: Orders): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => b[key] !== undefined && sameList(a[key], b[key]));
}

/** Top of every row plus the total height: offsets[i] is row i's top, offsets[n] the list height. */
export function rowOffsets(counts: readonly number[], columns: number, cell: number, extra: number, minHeight: number): number[] {
  const offsets = [0];
  for (const count of counts) {
    const height = Math.max(minHeight, Math.ceil(count / columns) * cell + extra);
    offsets.push(offsets[offsets.length - 1] + height);
  }
  return offsets;
}

/** First and last (exclusive) row that intersects [top, bottom], found by binary search. */
export function visibleRange(offsets: readonly number[], top: number, bottom: number): [number, number] {
  const count = offsets.length - 1;
  if (count <= 0) return [0, 0];
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (offsets[mid + 1] <= top) low = mid + 1;
    else high = mid;
  }
  let end = low;
  while (end < count && offsets[end] < bottom) end += 1;
  return [low, end];
}

/** Which slot of a wrapped row the pointer is over, clamped so a photo can never leave its own row. */
export function slotAt(x: number, y: number, columns: number, cell: number, count: number): number {
  const column = Math.max(0, Math.min(columns - 1, Math.floor(x / cell)));
  const line = Math.max(0, Math.min(Math.ceil(count / columns) - 1, Math.floor(y / cell)));
  return Math.min(count - 1, line * columns + column);
}

/** A small version of the image where the store's CDN can make one (Shopify); otherwise the original. */
export function thumbnailUrl(src: string, width = 320): string {
  try {
    const url = new URL(src);
    if (url.hostname !== 'cdn.shopify.com' && !url.pathname.includes('/cdn/shop/')) return src;
    url.searchParams.set('width', String(width));
    url.searchParams.delete('height');
    return url.href;
  } catch {
    return src;
  }
}
