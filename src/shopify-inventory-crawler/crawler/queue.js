/**
 * Bounded-concurrency task queue. Callers `add()` async work and get a
 * promise back; at most `concurrency` tasks run at once, the rest wait in
 * FIFO order. This is the "configurable concurrency" + "request queue"
 * building block everything else (httpClient) is built on.
 */
export class RequestQueue {
  constructor({ concurrency = 2 } = {}) {
    this.concurrency = Math.max(1, concurrency);
    this.active = 0;
    this.pending = [];
  }

  add(task) {
    return new Promise((resolve, reject) => {
      this.pending.push({ task, resolve, reject });
      this._drain();
    });
  }

  _drain() {
    while (this.active < this.concurrency && this.pending.length > 0) {
      const { task, resolve, reject } = this.pending.shift();
      this.active += 1;
      task()
        .then(resolve, reject)
        .finally(() => {
          this.active -= 1;
          this._drain();
        });
    }
  }

  /** Number of tasks still waiting for a free lane. */
  get size() {
    return this.pending.length;
  }
}
