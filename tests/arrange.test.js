import test from 'node:test';
import assert from 'node:assert/strict';
import { commit, emptyHistory, moveItem, redo, rowOffsets, sameOrders, slotAt, thumbnailUrl, undo, visibleRange } from '../lib/arrange.ts';
import { applyArrangement, arrangementRows, indexesFromUrls, orderToUrls, productKeys } from '../server/arrangement.js';
import { planMediaTasks } from '../server/mediaExport.js';

const products = [
  { name: 'Lamp', sku: 'L1', url: 'https://s.com/p/lamp', images: ['https://s.com/a.jpg', 'https://s.com/b.jpg', 'https://s.com/c.jpg'] },
  { name: 'Idol', sku: '', url: 'https://s.com/p/idol', images: ['https://s.com/d.png'] },
];

test('moveItem moves to the first, middle and last position without mutating', () => {
  const list = [0, 1, 2, 3];
  assert.deepEqual(moveItem(list, 3, 0), [3, 0, 1, 2]);
  assert.deepEqual(moveItem(list, 0, 2), [1, 2, 0, 3]);
  assert.deepEqual(moveItem(list, 0, 99), [1, 2, 3, 0]);
  assert.deepEqual(list, [0, 1, 2, 3]);
});

test('undo and redo walk the history; a new action clears redo; site order is not stored', () => {
  let history = emptyHistory({});
  history = commit(history, [{ key: 'a', before: [0, 1], after: [1, 0] }]);
  assert.deepEqual(history.orders, { a: [1, 0] });
  history = undo(history);
  assert.deepEqual(history.orders, {});
  history = redo(history);
  assert.deepEqual(history.orders, { a: [1, 0] });
  history = undo(history);
  history = commit(history, [{ key: 'b', before: [0, 1], after: [1, 0] }]);
  assert.equal(history.future.length, 0);
  assert.equal(commit(history, [{ key: 'c', before: [0], after: [0] }]), history);
  assert.ok(sameOrders({ b: [1, 0] }, history.orders));
});

test('virtualization returns only the rows on screen', () => {
  const offsets = rowOffsets(Array(10_000).fill(8), 4, 100, 20, 120);
  assert.equal(offsets[1], 220);
  assert.deepEqual(visibleRange(offsets, 0, 500), [0, 3]);
  assert.deepEqual(visibleRange(offsets, 220_000, 220_500), [1000, 1003]);
  assert.deepEqual(visibleRange([0], 0, 100), [0, 0]);
});

test('slotAt clamps to the row it belongs to', () => {
  assert.equal(slotAt(-50, -500, 4, 100, 6), 0);
  assert.equal(slotAt(9999, 9999, 4, 100, 6), 5);
  assert.equal(slotAt(150, 120, 4, 100, 6), 5);
});

test('thumbnailUrl only resizes Shopify images', () => {
  assert.equal(thumbnailUrl('https://s.com/cdn/shop/files/a.jpg?v=1&width=1920'), 'https://s.com/cdn/shop/files/a.jpg?v=1&width=320');
  assert.equal(thumbnailUrl('https://s.com/uploads/a.jpg'), 'https://s.com/uploads/a.jpg');
});

test('a saved order round-trips and numbers the ZIP by position, without a site folder', () => {
  const [lampKey] = productKeys(products);
  const { rows } = orderToUrls(products, { [lampKey]: [2, 0, 1] });
  assert.deepEqual(arrangementRows(products, rows)[0].order, [2, 0, 1]);
  const arranged = applyArrangement(products, rows);
  const tasks = planMediaTasks({ inputUrl: 'https://s.com', products: arranged }, null, 'sku', { flat: true });
  assert.deepEqual(tasks.slice(0, 3).map((t) => [t.entryPath, t.imageUrl]), [
    ['L1/1.jpg', 'https://s.com/c.jpg'], ['L1/2.jpg', 'https://s.com/a.jpg'], ['L1/3.jpg', 'https://s.com/b.jpg'],
  ]);
});

test('a product without a SKU gets a folder named by its title, not its address', () => {
  const job = { inputUrl: 'https://s.com', products: [{ ...products[1], productId: 'https://s.com/p/idol' }] };
  assert.equal(planMediaTasks(job, null, 'sku', { flat: true })[0].entryPath, 'Idol/1.png');
});

test('bad orders are rejected and unknown URLs ignored', () => {
  const [lampKey] = productKeys(products);
  assert.match(orderToUrls(products, { [lampKey]: [0, 0, 1] }).error, /does not match/);
  assert.match(orderToUrls(products, null).error, /object/);
  assert.deepEqual(indexesFromUrls(['x', 'y', 'z'], ['z', 'gone']), [2, 0, 1]);
});

test('identical products get different keys', () => {
  const twins = [products[0], { ...products[0] }];
  assert.equal(new Set(productKeys(twins)).size, 2);
});
