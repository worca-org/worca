import { performance } from 'node:perf_hooks';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitFor(pred, { timeout = 10_000, step = 10 } = {}) {
  const end = performance.now() + timeout;
  for (;;) {
    const answer = await pred();
    if (answer) return answer;
    if (performance.now() >= end) {
      throw new Error(`waitFor: still nothing after ${timeout} ms from ${String(pred).replace(/\s+/g, ' ').slice(0, 300)}`);
    }
    await sleep(step);
  }
}

// Why: Never wait on `_window`: a closed jsdom window runs no timers, so the test would hang.
export async function settle(_window, n = 3) {
  for (let i = 0; i < n; i += 1) await sleep(0);
}
