import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchJson, retryDelayFor } from '../server/lib/http.js';

const limited = () => new Response('', { status: 429, statusText: 'Too Many Requests', headers: { 'retry-after': '0.01' } });

test.afterEach(() => test.mock.restoreAll());

test('each wait after a 429 is reported, then the data is returned', async () => {
  let calls = 0;
  test.mock.method(globalThis, 'fetch', async () => (++calls < 3 ? limited() : Response.json({ ok: true })));
  const waits = [];
  assert.deepEqual(await fetchJson('https://a.example/x.json', { onRetry: (wait) => waits.push(wait) }), { ok: true });
  assert.deepEqual(waits.map((w) => [w.status, w.attempt, w.attempts]), [[429, 2, 6], [429, 3, 6]]);
});

test('a store that keeps refusing gives an error that says why and what to do', async () => {
  test.mock.method(globalThis, 'fetch', async () => limited());
  await assert.rejects(fetchJson('https://b.example/x.json'), (error) => {
    assert.match(error.message, /b\.example/);
    assert.match(error.message, /HTTP 429/);
    assert.match(error.message, /your own computer/);
    return true;
  });
});

test('a scrape job waits as long as the store asks; other requests stay short', () => {
  const asked = (seconds) => new Response('', { status: 429, headers: { 'retry-after': String(seconds) } });
  assert.equal(retryDelayFor(asked(60), 1, true), 60_000);
  assert.equal(retryDelayFor(asked(3600), 1, true), 120_000);
  assert.equal(retryDelayFor(asked(60), 1, false), 20_000);
  assert.equal(retryDelayFor(null, 3, true), 3200);
});
