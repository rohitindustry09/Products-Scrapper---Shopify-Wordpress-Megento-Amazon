import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createShopifyImportJob } from '../server/shopifyImport.js';

const listed = (n) => ({
  id: n, title: `Idol ${n}`, handle: `idol-${n}`, vendor: 'V', body_html: '<p>d</p>', product_type: 'Idol', tags: ['a'],
  variants: [{ sku: `S${n}`, price: '10.00', compare_at_price: '12.00', available: true, extra: 'x' }],
  images: [{ src: `https://cdn.shopify.com/${n}.jpg`, width: 5 }],
});

/** The extension's script is not a module: load it the way the browser does. */
function loadExtensionScript() {
  const context = vm.createContext({ URL, console });
  vm.runInContext(readFileSync(new URL('../extension/store-import.js', import.meta.url), 'utf8'), context);
  return context.__ssStore;
}

const reply = (status, products, headers = {}) => ({
  ok: status === 200, status, headers: { get: (name) => headers[name] ?? null }, json: async () => ({ products }),
});

test('imported store products match what the scraper itself builds', () => {
  const job = createShopifyImportJob({ pageUrl: 'https://s.com/collections/all', products: [listed(1)] });
  assert.equal(job.platform, 'shopify');
  assert.equal(job.status, 'done');
  assert.equal(job.inputUrl, 'https://s.com');
  const [p] = job.products;
  assert.deepEqual([p.name, p.sku, p.price, p.url], ['Idol 1', 'S1', 10, 'https://s.com/products/idol-1']);
  assert.deepEqual(p.images, ['https://cdn.shopify.com/1.jpg']);
});

test('entries that are not products, and image addresses that are not web addresses, are left out', () => {
  const bad = [null, { title: 'x' }, { ...listed(2), handle: '../admin' }, { ...listed(3), images: [{ src: 'file:///etc/passwd' }, {}] }];
  const job = createShopifyImportJob({ pageUrl: 'https://s.com', products: bad });
  assert.equal(job.products.length, 1);
  assert.deepEqual(job.products[0].images, []);
  assert.equal(job.failedCount, 3);
});

test('the extension reads every page and keeps only what the dashboard needs', async () => {
  const { collect } = loadExtensionScript();
  const asked = [];
  const full = Array.from({ length: 250 }, (_, i) => listed(i));
  const products = await collect({
    origin: 'https://s.com',
    fetchFn: async (url) => { asked.push(url); return reply(200, asked.length === 1 ? full : [listed(999)]); },
    sleep: async () => {},
  });
  assert.equal(products.length, 251);
  assert.deepEqual(asked, ['https://s.com/products.json?limit=250&page=1', 'https://s.com/products.json?limit=250&page=2']);
  assert.equal(products[0].images[0].width, undefined);
  assert.equal(products[0].variants[0].sku, 'S0');
});

test('the extension waits as long as the store asks, then gives up clearly', async () => {
  const { collect } = loadExtensionScript();
  const waits = [];
  let calls = 0;
  const options = { origin: 'https://s.com', sleep: async (ms) => { waits.push(ms); } };
  const ok = await collect({ ...options, fetchFn: async () => (++calls === 1 ? reply(429, [], { 'retry-after': '60' }) : reply(200, [listed(1)])) });
  assert.equal(ok.length, 1);
  assert.equal(waits.reduce((a, b) => a + b, 0), 60_000);
  await assert.rejects(collect({ ...options, fetchFn: async () => reply(429, []) }), /429/);
  await assert.rejects(collect({ ...options, fetchFn: async () => reply(404, []) }), /not a Shopify store/);
});

test('cancelling stops the reading', async () => {
  const { collect } = loadExtensionScript();
  const result = await collect({ origin: 'https://s.com', sleep: async () => {}, isCancelled: () => true, fetchFn: async () => reply(200, [listed(1)]) });
  assert.equal(result, null);
});
