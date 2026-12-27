import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { GRAPH_DEFAULT_WORKFLOW } from '../src/core/graph/builtin-workflows.mjs';
import { loadAgentRegistry } from '../src/core/agent-registry.mjs';
import { waitFor } from './helpers/wait.mjs';

const { window } = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost:4317/#requirements' });
for (const k of ['document', 'location', 'Event', 'HTMLElement', 'window']) Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true, writable: true });
const clip = [];
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (t) => { clip.push(t); } } }, configurable: true, writable: true });
window.confirm = () => true;
const tick = () => new Promise((r) => setTimeout(r, 0));
after(() => window.close());
const { createRequirementsView } = await import('../ui/public/requirements-view.mjs');

const Q = [{ id: 'who', question: 'Who may cancel?', options: ['Customers', 'Support'], recommended: 'Customers', why: 'Decides the button' }];
const CHECKS = [
  { key: 'goal', ok: false, label: 'Goal with a success measure', hint: 'add a success measure' },
  { key: 'criteria', ok: true, label: '1 acceptance criterion', hint: '' },
  { key: 'interview', ok: false, label: 'Interview finished', hint: '1 question waiting' },
  { key: 'openQuestions', ok: true, label: 'No open questions', hint: '' },
  { key: 'assumptions', ok: false, label: 'Every assumption decided', hint: '1 to decide' },
  { key: 'target', ok: true, label: 'Project shop is registered', hint: '' },
];
const readiness = (over = {}) => ({ ok: false, passed: 3, total: 6, checks: CHECKS, overridable: false, ...over });
const feature = (over = {}) => ({
  seq: 4, id: 'FEAT-4', scopeType: 'project', scopeKey: 'shop-1', title: 'Cancel order', status: 'your_turn', rounds: 1, costUsd: 0.42, busy: false,
  orientation: { summary: 'Orders have a status.', files: ['src/o.js'], skipped: null },
  spec: { goal: { text: 'Cancel', measure: '' }, actors: ['Customer'], flow: [], edgeCases: [], rules: [], outOfScope: [],
    criteria: [{ id: 'R-po-1', text: 'Cancel while unpaid' }], assumptions: [{ id: 'A-1', text: 'Full refund', status: 'open' }],
    openQuestions: [], edited: { actors: true } },
  pending: { turnId: 9, questions: Q, note: 'One question.' }, lastError: null,
  state: 'your_turn', readiness: readiness(), starts: [], unaskedRejections: [], changedSinceStart: [], ...over,
});
const ready = feature({ status: 'ready', state: 'ready', pending: null, readiness: readiness({ ok: true, passed: 6, checks: CHECKS.map((c) => ({ ...c, ok: true })) }) });
function fakeApi(routes) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    calls.push({ method, url, body: opts.body ? JSON.parse(opts.body) : undefined });
    const hit = routes[`${method} ${url}`] ?? routes[`${method} ${url.split('?')[0]}`];
    let body = typeof hit === 'function' ? await hit() : hit;
    let status = body !== undefined ? 200 : 404;
    if (body && body.__status) { status = body.__status; body = body.body; }
    return { ok: status < 400, status, json: async () => body ?? { error: 'not found' }, text: async () => '# md' };
  };
  return calls;
}
const make = (deps = {}) => {
  const host = document.createElement('div'); const msgEl = document.createElement('p'); const subEl = document.createElement('div');
  const routed = []; const opened = [];
  const view = createRequirementsView({ host, subEl, msgEl, deps: { route: (p) => routed.push(p), openRun: (id) => opened.push(id), ...deps } });
  return { host, msgEl, view, routed, opened };
};

const BASE = {
  'GET /api/requirements/4': () => ({ feature: feature(), turns: [] }),
  'GET /api/projects': { projects: [{ key: 'shop-1', name: 'shop' }] }, 'GET /api/workspaces': { workspaces: [] },
};
const critInput = (host) => host.querySelector('[aria-label="New acceptance criterion"]');
const openCrit = async (host) => { host.querySelector('[aria-label="Add a criterion"]').click(); await tick(); await tick(); };

test('feature page: a live update keeps the open editor and a half-typed criterion, and Start sends every pick, also again after a refusal', async () => {
  fakeApi(BASE);
  const { host, view } = make();
  await view.show('feature/4');
  host.querySelector('[data-section="actors"] [aria-label="Edit Actors"]').click();
  await tick();
  host.querySelector('[data-section="actors"] .req-edit textarea').value = 'Customer\nSupport';
  await openCrit(host);
  assert.equal(host.querySelector('[data-section="actors"] .req-edit textarea').value, 'Customer\nSupport', 'kept across the own repaint');
  critInput(host).value = 'half typed';
  await view.changed(4);
  assert.equal(host.querySelector('[data-section="actors"] .req-edit textarea').value, 'Customer\nSupport');
  assert.equal(critInput(host).value, 'half typed');

  const answers = [{ __status: 500, body: { error: 'the disk is full' } }, { feature: ready, turns: [] }];
  const calls = fakeApi({ ...BASE, 'GET /api/requirements/4': { feature: ready, turns: [] }, 'POST /api/requirements/4/start': () => answers.shift(), 'POST /api/requirements/4/note-check': { conflicts: [] },
    'GET /api/projects': { projects: [{ key: 'shop-1', name: 'shop', path: '/repos/shop' }] }, 'GET /api/branches': { branches: ['main', 'dev'], current: 'main' },
    'GET /api/workflows': { workflows: [{ id: 'wf_default', name: 'Default' }] }, 'GET /api/workflows/wf_default': GRAPH_DEFAULT_WORKFLOW, 'GET /api/agents': { agents: Object.values(loadAgentRegistry()) },
    'GET /api/scripts': { scripts: [] }, 'GET /api/run-defaults': { engine: { value: 'claude' } }, 'GET /api/presets': { presets: [] },
    'GET /api/config': { config: { steps: { planner: { model: 'big', effort: 'low' } } }, models: ['small', 'big'].map((id) => ({ id, efforts: ['low', 'high'], harnesses: ['claude'] })) } });
  const { host: page, view: second } = make();
  document.body.append(page);
  await second.show('feature/4');
  const ui = (name) => waitFor(() => document.querySelector(`[data-ui="${name}"]:not(:disabled)`));
  const set = async (name, value) => { const field = await ui(name); field.value = value; for (const kind of ['input', 'change']) field.dispatchEvent(new window.Event(kind, { bubbles: true })); };
  (await ui('build-change')).click();
  await waitFor(() => page.querySelector('#req-build-wf option[value="wf_default"]') && page.querySelector('#req-build-branch option[value="dev"]'));
  await set('build-workflow', 'wf_default'); await set('build-branch', 'dev');
  (await ui('start-go')).click();
  await set('effort-n_plan', 'high'); await set('runsetup-note', 'Mind the tests');
  const loop = document.querySelector('.req-runsetup-cycles[data-fb-id="w9"]');
  loop.value = '7'; loop.dispatchEvent(new window.Event('input', { bubbles: true }));
  (await ui('runsetup-go')).click();
  await waitFor(() => /the disk is full/.test(document.querySelector('.req-runsetup-msg').textContent));
  (await ui('runsetup-go')).click();
  await waitFor(() => !document.querySelector('.req-runsetup'));
  const want = { workflowId: 'wf_default', sourceBranch: 'dev', note: 'Mind the tests', overlay: { nodes: { n_plan: { model: 'big', effort: 'high' } }, wires: { w5: { maxCycles: 1 }, w9: { maxCycles: 7 } } } };
  assert.deepEqual(calls.filter((c) => c.url.endsWith('/start')).map((c) => c.body), [want, want]);
});
