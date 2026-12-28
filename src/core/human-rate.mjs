import { DEFAULT_HUMAN_RATE_USD } from './settings.mjs';
import { resolveSetting } from './settings-cascade.mjs';

export function effectiveHumanRateUsd(projectDir = null) {
  try { return resolveSetting('humanRateUsdPerHour', projectDir ? { projectDir } : null).value; }
  catch { return DEFAULT_HUMAN_RATE_USD; }
}
