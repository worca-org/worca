// test/newpipeline-config-first-load.test.mjs — what the New run form takes from the first answers of the app's life:
// an agent list that cannot be read (the app keeps the first one it gets), a fresh install's default guardrails, and when
// Smart run naming asks (the form keeps the first config it reads). The rest of the form is in newpipeline-config.test.mjs
// and ui-smart-naming.test.mjs, on an app that has them.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useAppTimers } from './helpers/app-timers.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const PROJECT = '/tmp/proj';
const SAVED_WF = {
  id: 'wf_x', name: 'Demo',
  steps: [[{ id: 's0_0', key: 'planner' }], [{ id: 's1_0', key: 'implementer' }], [{ id: 's2_0', key: 'reviewer' }]],
  feedbacks: [{ id: 'fb_0', from: 's2_0', to: 's1_0' }],
};
const SETS = [{ id: 'permissive', name: 'Permissive', origin: 'builtin', settings: {} }, { id: 'normal', name: 'Normal', origin: 'builtin', settings: {} }];
const answer = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
const app = useSharedApp({ before, beforeEach, after }, {
  resetHash: 'new',
  fetchHandler: (url, opts) => {
    if (url.includes('/api/run') && opts.method === 'POST') return answer({ runId: app.uid() });
    if (url.includes('/api/naming/config')) return answer({ trigger: 'manual', pattern: '{type}/{slug}' });
    if (url.includes('/api/naming/suggest')) return answer({ source: 'model', title: 'Fix Safari SSO redirect loop', type: 'fix', slug: 'safari-sso', branch: 'fix/safari-sso', reason: '', types: ['fix'], pattern: '{type}/{slug}' });
    if (url.includes('/api/projects')) return answer({ projects: [{ name: 'proj', path: PROJECT, exists: true }] });
    if (url.includes('/api/workflows/wf_x')) return answer(SAVED_WF);
    if (url.includes('/api/workflows')) return answer({ workflows: [{ id: 'wf_default', name: 'Default' }, SAVED_WF] });
    if (url.includes('/api/agents')) return answer({ error: 'boom' }, 500);
    if (url.includes('/api/guardrails')) return answer({ guardrails: SETS, default: 'normal' });
    return answer({ config: { steps: {}, customModels: [] }, models: [], efforts: [] });
  },
});
const pick = async (id, value) => {
  const s = app.document.getElementById(id);
  s.value = value;
  s.dispatchEvent(new app.window.Event('change', { bubbles: true }));
  await app.settle(4);
};

// An empty registry is a failed /api/agents fetch, not a real state: painting
// rows against it silently strips capability (labels degrade to raw keys, all
// questions toggles vanish). It must paint the could-not-load hint instead.
test('a failing GET /api/agents paints the could-not-load hint instead of capability-stripped rows', async () => {
  await pick('projectSelect', PROJECT);
  await pick('workflowSelect', 'wf_x');
  const host = app.document.querySelector('#agents-rows');
  assert.match(host.textContent, /Could not load this workflow/, 'hint painted');
  assert.equal(host.querySelectorAll('.step-model').length, 0, 'no capability-stripped rows');
});

// The picker starts on the install's default (GET /api/guardrails `default`) and the form always names its set, so
// an explicit Permissive pick is never read as "use the default". An upgraded install (default Permissive) is in
// newpipeline-config-upgraded-install.test.mjs.
test('default submit posts the install default (normal on a fresh install) and labels it in the picker', async () => {
  await pick('projectSelect', PROJECT);
  const sel = app.document.querySelector('#guardrailsSelect');
  assert.equal(sel.value, 'normal', 'preselected');
  assert.match(sel.selectedOptions[0].textContent, /\(default\)/);
  app.document.querySelector('#prompt').value = 'ship it';
  app.document.querySelector('#run-form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
  await app.settle(4);
  const runs = app.calls.filter((c) => c.url === '/api/run').map((c) => JSON.parse(c.opts.body));
  assert.deepEqual(runs.map((r) => r.guardrailsId), ['normal']);
});

test('Smart run naming on Manual: typing a task asks for no name, the retry button does', async (t) => {
  await app.fresh({ flags: { smartRunNaming: true } });
  const doc = app.document;
  const asked = (what) => app.calls.filter((c) => c.url.includes(`/api/naming/${what}`)).length;
  const timers = useAppTimers(t);
  doc.getElementById('prompt').value = 'Login redirects back to /login after SSO on Safari';
  doc.getElementById('prompt').dispatchEvent(new app.window.Event('input', { bubbles: true }));
  await timers.settle();
  await timers.advance(2000);   // twice the pause after which it asks on its own
  assert.deepEqual([asked('config'), asked('suggest')], [1, 0]);
  doc.getElementById('titleSnRetry').click();
  await timers.settle();
  assert.equal(asked('suggest'), 1);
  assert.equal(doc.getElementById('title').value, 'Fix Safari SSO redirect loop');
});
