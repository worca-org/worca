import { NIGHT_EFFORTS, NIGHT_DEFAULT_EFFORT } from './config.mjs';

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

function findModel(models, id) {
  const lc = id.toLowerCase();
  return (Array.isArray(models) ? models : []).find((m) => m && typeof m.id === 'string' && m.id.toLowerCase() === lc) || null;
}

export function resolveDeciderPair({ deciderModel = null, deciderEffort = null, runModel = null } = {}, { models = [] } = {}) {
  let model = null; let source = 'default'; let stale = null; let staleWhy = null;
  const configured = str(deciderModel);
  if (configured) {
    const hit = findModel(models, configured);
    if (hit && !hit.needsSignIn) { model = hit.id; source = 'setting'; }
    else { stale = configured; staleWhy = hit ? 'sign-in' : 'catalog'; }
  }
  const run = str(runModel);
  if (!model && run) { model = run; source = 'run'; }
  const wanted = NIGHT_EFFORTS.includes(deciderEffort) ? deciderEffort : NIGHT_DEFAULT_EFFORT;
  const entry = model ? findModel(models, model) : null;
  const offered = wanted === NIGHT_DEFAULT_EFFORT || !entry || !Array.isArray(entry.efforts) || entry.efforts.includes(wanted);
  return { model, effort: offered ? wanted : NIGHT_DEFAULT_EFFORT, source, stale, staleWhy, effortDropped: offered ? null : wanted };
}
