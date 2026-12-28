import { performance } from 'node:perf_hooks';

let setTimeoutOnMockTime = null;
export const noSleepOnThisMockTime = () => { setTimeoutOnMockTime = globalThis.setTimeout; };

export function sleep(ms) {
  if (globalThis.setTimeout === setTimeoutOnMockTime) throw new Error('sleep(), settle() and waitFor() never end on mock time: use the settle() that useAppTimers returns');
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

export async function settle(_window, n = 3) {
  for (let i = 0; i < n; i += 1) await sleep(0);
}
