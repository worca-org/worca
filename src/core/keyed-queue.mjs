export function createKeyedQueue() {
  const tails = new Map();
  return {
    // Why: Not re-entrant: a job that waits for run() with its own key waits for ever.
    run(key, fn) {
      const run = (tails.get(key) ?? Promise.resolve()).then(() => fn());
      const tail = run.then(() => {}, () => {});
      tails.set(key, tail);
      void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
      return run;
    },
  };
}
