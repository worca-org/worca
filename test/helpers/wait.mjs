// test/helpers/wait.mjs — the suite's waits. Wait for the thing itself, not for a time in which it should have happened:
// a fixed sleep is wasted time on a fast machine and too short on a busy one. Where nothing shows the moment, use
// useAppTimers() (app-timers.mjs) if the test awaits no real process or socket; a sleep that stays says why beside it.

import { performance } from 'node:perf_hooks';

/** Let `ms` of real time pass. */
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Ask `pred` (sync or async) every `step` ms until it answers something truthy, and resolve with that answer.
 * Rejects after `timeout` ms with the predicate's own text in the message; an error it throws ends the wait at once.
 */
export async function waitFor(pred, { timeout = 10_000, step = 10 } = {}) {
  const end = performance.now() + timeout;   // not Date: some tests mock it
  for (;;) {
    const answer = await pred();
    if (answer) return answer;
    if (performance.now() >= end) {
      throw new Error(`waitFor: still nothing after ${timeout} ms from ${String(pred).replace(/\s+/g, ' ').slice(0, 300)}`);
    }
    await sleep(step);
  }
}

/**
 * Let `n` macrotasks run, so app code gets that many turns of the event loop. `_window` is the jsdom window the suites
 * pass by habit; it is not used, because a closed window runs no timers.
 */
export async function settle(_window, n = 3) {
  for (let i = 0; i < n; i += 1) await sleep(0);
}
