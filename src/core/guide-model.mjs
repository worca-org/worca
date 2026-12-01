// src/core/guide-model.mjs — the model the composer's Guide check runs on (Shaper ask screens): the Guide job
// (model-jobs.mjs `guide`): the stored `guideModel` pair, else the Quick jobs role, else Worca's Quick default, checked
// against the catalog like Command summaries (naming.mjs resolveNamingModel). Nothing can run: `refusal`.
import { resolveJobModel } from './model-roles.mjs';
import { resolveNamingModel } from './naming.mjs';

/** `{ model, effort, source: 'settings'|'role'|'default', stale, refusal }` for `models` (the catalog). `pick`: the
 *  Guide job's pick (an async caller passes modelForJob's; the default reads it synchronously, for display). */
export function resolveGuideModel(models, costOf, pick = resolveJobModel('guide', { engine: 'claude' })) {
  return resolveNamingModel(pick, models, costOf);
}
