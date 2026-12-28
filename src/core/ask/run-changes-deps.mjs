import { runChangesCheck } from '../run-changes.mjs';
import { listRunLinks } from './store.mjs';
import { readPrState } from '../runs/run-record.mjs';
import { findPipelineRowById } from '../runs/run-rows.mjs';
import { readRunTags } from '../run-tags-store.mjs';
import { readRunLabels } from '../run-labels-store.mjs';

export function defaultRunChangesDeps({ threadId = null } = {}) {
  if (!threadId) return {};
  const deps = { readPrState, findPipelineRowById, readRunTags, readRunLabels };
  const links = () => { try { return listRunLinks(threadId); } catch { return []; } };
  return { runChanges: {
    follows: () => links().length > 0,
    check: (input) => {
      try { const r = runChangesCheck(input, links(), deps); return r.ok ? { ok: true } : { ok: false, error: r.error }; }
      catch (err) { return { ok: false, error: `could not read this chat's work: ${err && err.message ? err.message : err}` }; }
    },
  } };
}
