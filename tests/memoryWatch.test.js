import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryWatch } from '../server/memoryWatch.js';

const MB = 1024 * 1024;
const setup = (context = () => []) => {
  const state = { heap: 100 * MB, time: 0, reports: [] };
  const watch = createMemoryWatch({
    limit: 3000 * MB,
    readHeap: () => state.heap,
    now: () => state.time,
    write: (report) => state.reports.push(report),
    context,
  });
  return { state, watch };
};

test('normal memory use writes nothing', () => {
  const { state, watch } = setup();
  watch.check();
  assert.equal(state.reports.length, 0);
});

test('high memory records the heap, the open requests and the context', () => {
  const { state, watch } = setup(() => ['download running for job abc']);
  watch.track('POST /api/jobs/abc/size-photos');
  const done = watch.track('GET /api/jobs');
  done();
  state.heap = 1500 * MB;
  watch.check();
  assert.equal(state.reports.length, 1);
  assert.match(state.reports[0], /heap 1500 MB of 3000 MB/);
  assert.match(state.reports[0], /still open:[\s\S]*size-photos[\s\S]*recently finished:[\s\S]*GET \/api\/jobs/);
  assert.match(state.reports[0], /download running for job abc/);
});

test('it repeats only after a pause or when memory climbs further', () => {
  const { state, watch } = setup();
  state.heap = 1500 * MB;
  watch.check();
  state.time += 5_000;
  watch.check();
  assert.equal(state.reports.length, 1);
  state.heap = 1900 * MB;
  watch.check();
  assert.equal(state.reports.length, 2);
  state.time += 61_000;
  watch.check();
  assert.equal(state.reports.length, 3);
});
