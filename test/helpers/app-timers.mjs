// test/helpers/app-timers.mjs
import { setImmediate as realImmediate } from 'node:timers';
// Why: On mock time sleep(), settle() and waitFor() of wait.mjs never end: use the settle returned here.
export function useAppTimers(t, { now = Date.now() } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now });
  const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => realImmediate(r)); };
  return { settle, async advance(ms) { t.mock.timers.tick(ms); await settle(); } };
}
