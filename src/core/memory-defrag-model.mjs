import { roleDefaultFor } from './role-defaults.mjs';

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

export function resolveDefragModel({ explicit = {}, stored = {}, models = [] } = {}) {
  const exModel = str(explicit && explicit.model);
  if (exModel) return { model: exModel, effort: str(explicit.effort), source: 'explicit', warning: null };
  const model = str(stored && stored.model);
  if (!model) return { model: null, effort: null, source: 'default', warning: null };
  const hit = (Array.isArray(models) ? models : [])
    .find((m) => m && typeof m.id === 'string' && m.id.toLowerCase() === model.toLowerCase());
  if (!hit) {
    return {
      model: null, effort: null, source: 'default',
      warning: `Memory defragment model "${model}" (Settings › Memory) is not in this project's model catalog`,
    };
  }
  const effort = str(stored.effort);
  if (effort && !(Array.isArray(hit.efforts) && hit.efforts.includes(effort))) {
    return {
      model: hit.id, effort: null, source: 'setting',
      warning: `Memory defragment effort "${effort}" (Settings › Memory) is not offered by ${hit.id}`,
    };
  }
  return { model: hit.id, effort, source: 'setting', warning: null };
}

export function agentPairText(nodes) {
  const seen = [];
  for (const nc of Object.values(nodes && typeof nodes === 'object' ? nodes : {})) {
    if (!nc || nc.kind !== 'agent') continue;
    const text = nc.model ? `${nc.model}${nc.effort ? ` · ${nc.effort}` : ' at its default effort'}` : 'the CLI default model';
    if (!seen.includes(text)) seen.push(text);
  }
  return seen.join(', ') || 'the CLI default model';
}

export function checkStartPair({ model, effort } = {}, models = null) {
  const blank = (v) => v === undefined || v === null || (typeof v === 'string' && !v.trim());
  if (blank(model)) return blank(effort) ? { pair: null } : { error: 'effort needs a model: an effort without a model means nothing' };
  if (typeof model !== 'string' || model.length > 200) return { error: 'model must be a catalog model id' };
  if (!blank(effort) && typeof effort !== 'string') return { error: 'effort must be a string' };
  let id = model.trim();
  const eff = blank(effort) ? null : effort.trim();
  if (Array.isArray(models)) {
    const hit = models.find((m) => m && typeof m.id === 'string' && m.id.toLowerCase() === id.toLowerCase());
    if (!hit) return { error: `unknown model "${id}"` };
    id = hit.id;
    if (eff && !(Array.isArray(hit.efforts) && hit.efforts.includes(eff))) return { error: `${id} does not offer effort "${eff}"` };
  }
  return { pair: { model: id, effort: eff } };
}

export function defragDefaultModel() {
  return roleDefaultFor('claude', 'quick')?.model ?? null;
}

export function defragWorkflowView(wf, pair) {
  if (!wf || !pair || !str(pair.model)) return wf;
  return { ...wf, pinnedAgentModel: { model: str(pair.model), effort: str(pair.effort), source: 'settings' } };
}
