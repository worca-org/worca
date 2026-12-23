// ui/server/naming.mjs — the model that names a run or a chat, and the limit on how often it is asked.
import { requireFlag } from '../../src/core/flags.mjs';
import { modelForJob } from '../../src/core/model-roles.mjs';
import { resolveNamingModel } from '../../src/core/naming.mjs';
import { listModels, modelCostConfig } from '../../src/core/config.mjs';
import { TokenBucket } from '../../src/core/chat/rate-limiter.mjs';

export function createNaming(ctx) {
// ---------------------------------------------------------------------------
// Smart run naming (flag smartRunNaming, docs/feature-flags.md): the New run form asks for a title, a branch type and
// a slug. Both routes answer 404 while the flag is off. Naming never blocks a start: a refusal, a budget stop and a
// model failure all answer { source: 'fallback' } with today's name as a hint.
// ---------------------------------------------------------------------------
const namingOn = requireFlag('smartRunNaming');
const namingBucket = new TokenBucket(30);
const cachedPicks = new Map();   // scope (JSON) → { pick, at }: the Run naming job reads the project's team roles
const NAMING_PICK_TTL_MS = 60_000;
const warnedStaleNaming = new Set();
async function namingCatalog(scope = null) {
  const rows = await listModels('');
  const picked = resolveNamingModel(await modelForJob('naming', { scope }), rows, modelCostConfig);
  if (picked.stale && !warnedStaleNaming.has(picked.stale)) {
    warnedStaleNaming.add(picked.stale);
    console.warn(`[worca] namingModel ${JSON.stringify(picked.stale)} is no longer in the catalog; run naming uses ${picked.model || 'no model (its fallback name)'} until the setting is fixed`);
  }
  return { rows, picked };
}
async function namingPick(scope = null) {
  const k = JSON.stringify(scope); const hit = cachedPicks.get(k);
  if (hit && Date.now() - hit.at <= NAMING_PICK_TTL_MS) return hit.pick;
  const pick = (await namingCatalog(scope)).picked; if (!pick?.refusal) cachedPicks.set(k, { pick, at: Date.now() });   // a refusal is never kept
  return pick;
}

return { namingOn, namingBucket, cachedPicks, namingCatalog, namingPick };
}
