// ui/public/models/model-lists.mjs — what a model picker outside the Models page needs: the catalog without a project, the list of
// one harness's models, and a row's Test.
import { jsonResult, refusalText } from '../http.mjs';
import { notify, withButton } from '../feedback.mjs';
import { scanModelsOn } from '../scan-engine-picks.mjs';
import { appendModelGroups } from '../model-options.mjs';
import { option } from '../page-util.mjs';

// ---- Model pickers outside the Models page: the project-less catalog every model picker reads, the Claude-only
// list builder the workspace scan picker uses, and a row's Test (Settings › Chat, Project settings, Models › Jobs).
export async function fetchTitleModelCatalog() {
  const { ok, data } = await jsonResult('GET', '/api/config');
  return ok && Array.isArray(data.models) ? data.models : [];
}
// A not-installed pick on a model card is a field problem: the select says what to do.
export const MODEL_GONE_TEXT = 'That model is no longer installed. Pick another, or use the default.';
// Nothing painted (the settings or the model list failed to load): not a field problem.
export const MODEL_LIST_GONE = { title: 'Not saved', detail: 'The model list did not load. Reload the page to change this.' };
export const AUTO_MODEL_DEFAULT_LABEL = 'Default (Sonnet-class)';
export function buildAutoModelOptions(sel, stored, catalog, stale = false, defaultLabel = AUTO_MODEL_DEFAULT_LABEL, { engine = 'claude' } = {}) {
  sel.innerHTML = '';
  sel.appendChild(option('', defaultLabel));
  // Claude's utility slots (Auto, PR description, defragment): Claude models only. The workspace scan passes
  // the engine it runs on.
  const models = scanModelsOn(catalog, engine, stored);
  appendModelGroups(sel, models, { engine });
  // Only a MISSING model is condemned. fetchTitleModelCatalog returns [] on any
  // non-OK/throw, so an unreachable catalog would otherwise disable Save and Test on
  // a perfectly good setting — `stale` is the caller's verdict, not this list's.
  if (stored && !models.some((m) => m.id === stored)) {
    const o = option(stored, stale ? `${stored} (not installed)` : stored);
    o.disabled = stale;
    sel.appendChild(o);
  }
  sel.value = stored;
}

/** A Test button's whole press: Testing… → `done` on the button, then `ok(data)`, or `fail(why, { answered, status,
 *  data })` with what went wrong in words. A test that ran and failed is still an answer (`answered`, `data.ok` false).
 *  A press while one is out does nothing. */
export async function testFlow(btn, url, body, { done = 'Works', ok, fail }) {
  const r = await withButton(btn, async () => {
    const { ok: answered, status, data } = await jsonResult('POST', url, body);
    return { ok: answered && !!data.ok, answered, status, data };
  }, { busy: 'Testing…', done });
  if (r.skipped) return;
  if (r.ok) ok(r.data);
  else fail(r.data.message || refusalText(r.status, r.data, 'GET'), r);   // a test stores nothing: it can simply run again
}
/** A slot row's Test: the Models view's Test (POST /api/models/:id/test), one tiny prompt through the id's catalog
 *  routing. The reply or the failure is a toast; the button shows busy → done. */
export async function testModelRow(id, btn) {
  if (!id) return;
  await testFlow(btn, `/api/models/${encodeURIComponent(id)}/test`, null, {
    ok: (data) => notify({ tone: 'ok', title: `${id} replied`, detail: data.text }),
    // A model that was asked and gave no reply is an answer of the server: its hint says more than the message.
    fail: (why, { answered, data }) => notify({ tone: 'err', title: `${id} did not answer`,
      detail: answered ? data.hint || data.message || 'The model did not reply.' : why }),
  });
}
