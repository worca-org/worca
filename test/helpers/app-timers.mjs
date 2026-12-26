import { setImmediate as realImmediate } from 'node:timers';
import { noSleepOnThisMockTime } from './wait.mjs';

export function useAppTimers(t, { now = Date.now() } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now });
  noSleepOnThisMockTime();
  const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => realImmediate(r)); };
  return { settle, async advance(ms) { t.mock.timers.tick(ms); await settle(); } };
}
