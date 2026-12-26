// src/core/keyed-queue.mjs
// One job at a time per key, in this process: a read, a change and a write that must not interleave with another one of
// the same file, store or run. Calls with different keys run side by side. Another process is not kept out: where one can
// write too, the job itself takes a lock file (metrics/lock.mjs).

/**
 * A queue of its own: give each module that needs one its own, so two modules never wait for each other over a key that
 * happens to be equal. Not re-entrant: a job that waits for `run` with its own key waits for ever.
 * @returns {{ run: <T>(key: any, fn: () => T | Promise<T>) => Promise<T> }} `run` starts `fn` once every earlier call with
 *   `key` is over, however it ended, and never before it has returned itself. It answers what `fn` answers, its failure too.
 */
export function createKeyedQueue() {
  const tails = new Map();   // key → the end of its last call; no entry while the key is idle
  return {
    // Why: Not re-entrant: a job that waits for run() with its own key waits for ever.
    run(key, fn) {
      const run = (tails.get(key) ?? Promise.resolve()).then(() => fn());
      // The tail holds no failure: that is the caller's, and the next call runs whatever happened to this one.
      const tail = run.then(() => {}, () => {});
      tails.set(key, tail);
      void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
      return run;
    },
  };
}
