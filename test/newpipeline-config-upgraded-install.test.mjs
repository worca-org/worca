// test/newpipeline-config-upgraded-install.test.mjs — the New run form's first guardrails choice on an install whose
// default is Permissive. The form chooses once, when the first list of the app's life arrives, so each default has an app
// of its own: Normal, a fresh install's, is in newpipeline-config-first-load.test.mjs.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const SETS = [{ id: 'permissive', name: 'Permissive', origin: 'builtin', settings: {} }, { id: 'normal', name: 'Normal', origin: 'builtin', settings: {} }];
const answer = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const app = useSharedApp({ before, beforeEach, after }, {
  resetHash: 'new',
  fetchHandler: (url, opts) => {
    if (url.includes('/api/run') && opts.method === 'POST') return answer({ runId: app.uid() });
    if (url.includes('/api/projects')) return answer({ projects: [{ name: 'proj', path: '/tmp/proj', exists: true }] });
    if (url.includes('/api/workflows')) return answer({ workflows: [{ id: 'wf_default', name: 'Default' }] });
    if (url.includes('/api/guardrails')) return answer({ guardrails: SETS, default: 'permissive' });
    return answer({ config: { steps: {}, customModels: [] }, models: [], efforts: [] });
  },
});

test('default submit posts the install default (permissive on an upgraded install) and labels it in the picker', async () => {
  const doc = app.document;
  const sel = doc.querySelector('#guardrailsSelect');
  assert.equal(sel.value, 'permissive', 'preselected');
  assert.match(sel.selectedOptions[0].textContent, /\(default\)/);
  doc.querySelector('#prompt').value = 'ship it';
  doc.querySelector('#run-form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
  await app.settle(4);
  const runs = app.calls.filter((c) => c.url === '/api/run').map((c) => JSON.parse(c.opts.body));
  assert.deepEqual(runs.map((r) => r.guardrailsId), ['permissive']);
});
