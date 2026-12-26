import { tx } from '../db.mjs';
import { dd, featureModel, scopeOf, defaultChoice, briefDefault, recommendedModel, checkChoice } from './feature-model.mjs';
export { featureModel, scopeOf, defaultChoice, briefDefault, recommendedModel, checkChoice };
import { editable } from './edits.mjs';
import { RequirementsError } from './spec.mjs';
import { isStarting, STARTING_MESSAGE } from './starting.mjs';
import { updateFeature, appendTurn } from './store.mjs';

export async function setFeatureModel(seq, choice, { by = null } = {}, d = {}) {
  const x = dd(d);
  const f = editable(seq);
  if (isStarting(seq)) throw new RequirementsError('BUSY', STARTING_MESSAGE);
  const { notice: _n, ...from } = await featureModel(f, x);
  const to = { engine: choice.engine, model: choice.model, effort: choice.effort ?? null };
  // Why: Checked again: a round may have started, or the feature been archived, during the await above.
  editable(seq);
  const out = tx(() => {
    appendTurn(seq, { kind: 'model', payload: { ...to, from } }, { by });
    return updateFeature(seq, { model: to }, { by });
  });
  if (typeof x.afterSwitch === 'function') await x.afterSwitch(seq, to.engine);
  return out;
}
