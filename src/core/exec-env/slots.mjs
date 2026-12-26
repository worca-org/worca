import { abortError } from '../async-util.mjs';

const inUse = new Map();
const waiters = new Map();
const wakers = new Set();
export function _resetSlotsForTests() { inUse.clear(); waiters.clear(); wakers.clear(); }
const wake = () => { for (const w of [...wakers]) w(); };
const used = (pool) => inUse.get(pool) || 0;
const give = (pool) => inUse.set(pool, Math.max(0, used(pool) - 1));
export const slotWaiters = (pool) => waiters.get(pool) || 0;

function waitTurn(signal, pollMs) {
  return new Promise((resolveP, rejectP) => {
    const done = () => { clearTimeout(t); wakers.delete(done); signal?.removeEventListener?.('abort', onAbort); resolveP(); };
    const onAbort = () => { clearTimeout(t); wakers.delete(done); rejectP(abortError()); };
    const t = setTimeout(done, pollMs);
    wakers.add(done);
    if (signal?.aborted) return onAbort();
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

export async function acquireSandboxSlot({ pool = 'e2b', cap, signal = null, onWait = () => {}, countRunning = null, pollMs = 15_000, force = false } = {}) {
  let told = false;
  try {
    while (!force) {
      const mine = used(pool);
      let remote = 0;
      if (mine < cap) {
        inUse.set(pool, mine + 1);
        remote = countRunning ? await Promise.resolve().then(countRunning).catch(() => 0) : 0;
        if (remote < cap) break;
        // Why: No wake here: the waiting runs would wake each other in a loop and flood the provider with counts.
        give(pool);
      }
      if (!told) { told = true; waiters.set(pool, slotWaiters(pool) + 1); onWait({ inUse: Math.max(mine, remote), cap }); }
      await waitTurn(signal, pollMs);
    }
  } finally {
    if (told) waiters.set(pool, Math.max(0, slotWaiters(pool) - 1));
  }
  if (force) inUse.set(pool, used(pool) + 1);
  let released = false;
  return () => { if (released) return; released = true; give(pool); wake(); };
}
