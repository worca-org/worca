import { jsonResult, refusalText } from '../http.mjs';
import { notify, withButton } from '../feedback.mjs';
import { scanModelsOn } from '../scan-engine-picks.mjs';
import { appendModelGroups } from '../model-options.mjs';
import { option } from '../page-util.mjs';

export async function fetchTitleModelCatalog() {
  const { ok, data } = await jsonResult('GET', '/api/config');
  return ok && Array.isArray(data.models) ? data.models : [];
}
export const MODEL_GONE_TEXT = 'That model is no longer installed. Pick another, or use the default.';
export const MODEL_LIST_GONE = { title: 'Not saved', detail: 'The model list did not load. Reload the page to change this.' };
export const AUTO_MODEL_DEFAULT_LABEL = 'Default (Sonnet-class)';
export function buildAutoModelOptions(sel, stored, catalog, stale = false, defaultLabel = AUTO_MODEL_DEFAULT_LABEL, { engine = 'claude' } = {}) {
  sel.innerHTML = '';
  sel.appendChild(option('', defaultLabel));
  const models = scanModelsOn(catalog, engine, stored);
  appendModelGroups(sel, models, { engine });
  if (stored && !models.some((m) => m.id === stored)) {
    const o = option(stored, stale ? `${stored} (not installed)` : stored);
    o.disabled = stale;
    sel.appendChild(o);
  }
  sel.value = stored;
}

export async function testFlow(btn, url, body, { done = 'Works', ok, fail }) {
  const r = await withButton(btn, async () => {
    const { ok: answered, status, data } = await jsonResult('POST', url, body);
    return { ok: answered && !!data.ok, answered, status, data };
  }, { busy: 'Testing…', done });
  if (r.skipped) return;
  if (r.ok) ok(r.data);
  else fail(r.data.message || refusalText(r.status, r.data, 'GET'), r);
}
export async function testModelRow(id, btn) {
  if (!id) return;
  await testFlow(btn, `/api/models/${encodeURIComponent(id)}/test`, null, {
    ok: (data) => notify({ tone: 'ok', title: `${id} replied`, detail: data.text }),
    fail: (why, { answered, data }) => notify({ tone: 'err', title: `${id} did not answer`,
      detail: answered ? data.hint || data.message || 'The model did not reply.' : why }),
  });
}
