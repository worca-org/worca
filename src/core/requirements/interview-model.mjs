import { listModels } from '../config.mjs';
import { modelForJob } from '../model-roles.mjs';
import { jobSlotPair } from '../settings-cascade.mjs';

const DEFAULTS = Object.freeze({ listModels, pickModel: modelForJob });

export const DEFAULT_INTERVIEW_EFFORT = 'medium';

export async function interviewModel(deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  let own;
  if (typeof d.interviewSlot === 'function') { try { own = d.interviewSlot() || null; } catch { own = null; } }
  const ctx = { engine: 'claude', ...(d.scope ? { scope: d.scope } : {}) };
  let pick;
  try { pick = await d.pickModel('requirementsInterview', { ...ctx, ...(own !== undefined ? { own } : {}) }); } catch { pick = null; }
  if (!pick) return { model: null, effort: DEFAULT_INTERVIEW_EFFORT, source: 'default', refusal: null };
  let storedEffort = null;
  if (own !== undefined) storedEffort = own?.effort || null;
  else { try { storedEffort = jobSlotPair('claude', 'requirementsInterview', d.scope ?? null).effort || null; } catch { storedEffort = null; } }
  if (pick.source === 'slot' && pick.model) {
    try {
      const want = pick.model.toLowerCase();
      const hit = (await d.listModels(null)).find((m) => m && typeof m.id === 'string' && m.id.toLowerCase() === want);
      if (hit) pick = { ...pick, model: hit.id };
      else pick = await d.pickModel('requirementsInterview', { ...ctx, own: storedEffort ? { effort: storedEffort } : null });
    } catch {}
  }
  const stored = pick.source === 'slot' || !!storedEffort;
  return { model: pick.model ?? null, effort: pick.effort || null, source: stored ? 'settings' : 'default', refusal: pick.refusal ?? null };
}
