import { modelCostConfig } from '../config.mjs';

const FREE = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export function chatModelRates(d, model, { costOf = modelCostConfig } = {}) {
  let cfg = null;
  try { cfg = typeof model === 'string' && model ? costOf(model) : null; } catch { cfg = null; }
  if (cfg && cfg.free === true) return FREE;
  if (cfg && cfg.perMtok && typeof cfg.perMtok === 'object') return cfg.perMtok;
  try { return (d && d.listRates(model)) || null; } catch { return null; }
}
