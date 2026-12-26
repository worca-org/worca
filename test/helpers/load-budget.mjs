import { availableParallelism, loadavg } from 'node:os';

// Why: A strict time budget fails for nothing on a busy machine; CI is quiet, so it stays strict there.
export function loadFactor(env = process.env) {
  if (env.CI) return 1;
  return Math.max(1, loadavg()[0] / availableParallelism());
}

export const loadBudget = (ms, env = process.env) => Math.round(ms * loadFactor(env));
