/**
 * Notes what the server was doing while memory runs high, so an "out of memory" crash leaves a clue behind.
 * Warnings go to the console and to output/memory-warnings.log (written at once, so they survive the crash).
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';

const WARN_SHARE = 0.4; // of the heap limit; normal use stays under a tenth
const CLIMB_SHARE = 0.1; // report again as soon as it grows by this much
const REPEAT_MS = 60_000;
const CHECK_MS = 2_000;
const RECENT = 15;
const LOG_FILE = path.join(process.cwd(), 'output', 'memory-warnings.log');

const megabytes = (bytes) => Math.round(bytes / (1024 * 1024));

export function createMemoryWatch({ limit, readHeap, now = Date.now, write, context = () => [] }) {
  const open = new Map();
  let recent = [];
  let nextId = 0;
  let last = { at: null, heap: 0 };

  /** Call when a request starts; call the returned function when it has been answered. */
  function track(label) {
    const id = (nextId += 1);
    open.set(id, { label, started: now() });
    return () => {
      const entry = open.get(id);
      if (!entry) return;
      open.delete(id);
      recent = [...recent, { label, took: now() - entry.started }].slice(-RECENT);
    };
  }

  function check() {
    const heap = readHeap();
    if (heap < limit * WARN_SHARE) return;
    const waited = last.at === null || now() - last.at >= REPEAT_MS;
    if (!waited && heap - last.heap < limit * CLIMB_SHARE) return;
    last = { at: now(), heap };
    const list = (items) => (items.length > 0 ? items.map((item) => `    ${item}`) : ['    (none)']);
    write([
      `${new Date().toISOString()} high memory: heap ${megabytes(heap)} MB of ${megabytes(limit)} MB`,
      '  still open:',
      ...list([...open.values()].map((r) => `${r.label} (${Math.round((now() - r.started) / 1000)}s)`)),
      '  recently finished:',
      ...list(recent.map((r) => `${r.label} (${r.took} ms)`)),
      '  also running:',
      ...list(context()),
      '',
    ].join('\n'));
  }

  return { track, check };
}

function writeWarning(report) {
  console.warn(report);
  try {
    mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    appendFileSync(LOG_FILE, report, 'utf8');
  } catch (error) {
    console.error('Could not write the memory warning:', error.message);
  }
}

/** The watch used by the running server. */
export function startMemoryWatch(context) {
  const watch = createMemoryWatch({
    limit: v8.getHeapStatistics().heap_size_limit,
    readHeap: () => process.memoryUsage().heapUsed,
    write: writeWarning,
    context,
  });
  setInterval(watch.check, CHECK_MS).unref();
  return watch;
}
