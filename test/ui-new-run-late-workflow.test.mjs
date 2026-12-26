import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { held } from './helpers/fake-host.mjs';
import { waitFor } from './helpers/wait.mjs';

const DIR = '/repos/shop';
const OTHER = '/repos/docs';
const AGENTS = [{ key: 'planner', displayName: 'Plan', fanOut: false }, { key: 'reviewer', displayName: 'Review', fanOut: false }];
const workflow = (id, name) => ({ id, name, steps: [[{ id: `${id}_plan`, key: 'planner' }], [{ id: `${id}_review`, key: 'reviewer' }]], feedbacks: [{ id: `${id}_loop`, from: `${id}_review`, to: `${id}_plan` }] });
const FLOWS = { wf_a: workflow('wf_a', 'Flow A'), wf_b: workflow('wf_b', 'Flow B') };
const PRESET = { id: 'rp_0a1b2c3d', name: 'Careful', scope: { kind: 'global', ref: null }, workflowName: 'Flow A', setup: { workflowId: 'wf_a', guardrailsId: 'permissive', engine: 'claude' } };
const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });

let writes = [];
let late = {};
let docsConfig = null;
let noConfig = null;
let holds = [];
function hold(asks, times = 1) {
  let open;
  const gate = new Promise((r) => { open = r; });
  holds.push((method, path) => { if (times < 1 || !asks(method, path)) return null; times -= 1; return gate; });
  return async () => { open(); await app.settle(20); };
}
const app = useSharedApp({ before, beforeEach, after }, { setup: (window) => { for (const k of ['HTMLInputElement', 'HTMLSelectElement']) globalThis[k] = window[k]; }, fetchHandler: (url, opts) => {
  const answer = serve(url, opts);
  for (const ask of holds) { const gate = ask(opts.method || 'GET', url); if (gate) return gate.then(() => answer ?? ok({})); }
  return answer;
} });
function serve(url, opts) {
  const method = opts.method || 'GET';
  const path = url.replace(/^https?:\/\/[^/]+/, '');
  if (method !== 'GET') writes.push([method, path.replace(`projectDir=${encodeURIComponent(DIR)}&`, ''), opts.body ? JSON.parse(opts.body) : null]);
  if (path === '/api/projects') return ok({ projects: [DIR, OTHER].map((path) => ({ name: path.slice(7), key: `${path.slice(7)}-0a1b2c3d`, path, exists: true })) });
  if (path === '/api/workspaces') return ok({ workspaces: [{ id: 'wks-1', name: 'Both', description: '', projectPaths: [DIR, OTHER], projectKeys: ['shop-0a1b2c3d', 'docs-0a1b2c3d'], exists: [true, true] }] });
  if (path === '/api/agents') return ok({ agents: AGENTS });
  if (path === '/api/guardrails') return ok({ guardrails: ['permissive', 'strict'].map((id) => ({ id, name: id, settings: id === 'strict' ? {} : null })) });
  if (path === '/api/presets') return ok({ presets: [PRESET] });
  if (path === '/api/run') return ok({ runId: 'run-1' });
  if (path === '/api/workflows') return ok({ workflows: Object.values(FLOWS).map(({ id, name }) => ({ id, name })) });
  const id = path.match(/^\/api\/workflows\/(wf_[ab])\?/)?.[1];
  if (id) return late[id] ? late[id](path) : ok(FLOWS[id]);
  if (noConfig && method === 'GET' && path === '/api/config') return noConfig();
  if (docsConfig && method === 'GET' && path.startsWith('/api/config') && path.includes('docs')) return docsConfig();
  if (path.startsWith('/api/config')) return ok({ config: { steps: {}, customModels: [], activeWorkflowId: `${path} ${opts.body}`.includes('docs') ? 'wf_b' : 'wf_a', workflows: { wf_a: { nodes: { wf_a_plan: { fanOut: true } } }, wf_b: { nodes: { wf_b_plan: { fanOut: true } } } } }, models: [], efforts: [] });
  return null;
}
const $ = (sel) => app.document.querySelector(sel);
const pick = (sel, value) => { $(sel).value = value; $(sel).dispatchEvent(new app.window.Event('change', { bubbles: true })); };
const rowIds = () => [...app.document.querySelectorAll('#agents-rows .agent-row')].map((r) => r.dataset.nodeId);
const to = (method, start) => writes.filter(([m, path]) => m === method && path.startsWith(start));

const reopen = async () => { app.go('#runs'); await app.settle(); app.go('#new'); await app.settle(20); };
async function formOnA() {
  late = {}; docsConfig = noConfig = null; holds = [];
  await app.fresh({ hash: '#new' });
  await reopen();
  $('#target-seg button[data-target="project"]').click();
  pick('#projectSelect', DIR); await app.settle(20);
  await waitFor(() => rowIds()[0] === 'wf_a_plan');
}
async function pickLate(id) {
  const [answer, release] = held({ ok: true, status: 200, json: async () => FLOWS[id] });
  late[id] = answer;
  pick('#workflowSelect', id);
  await app.settle();
  writes = [];
  return async () => { release(); await app.settle(20); };
}
const fanOut = (nodeId) => $(`.step-fanout[data-node-id="${nodeId}"]`);
const flip = (nodeId) => { const box = fanOut(nodeId); box.checked = !box.checked; box.dispatchEvent(new app.window.Event('change', { bubbles: true })); };

test('a row changed while the next workflow loads is stored for the workflow of the row', async () => {
  await formOnA();
  const letIn = await pickLate('wf_b');
  assert.equal($('#agentsWorkflow').textContent, 'Flow A');
  flip('wf_a_review'); await app.settle();
  const loop = $('#wf-feedback-config input[data-fb-id]'); loop.value = '7'; loop.dispatchEvent(new app.window.Event('change', { bubbles: true })); await app.settle();
  assert.deepEqual(to('PATCH', '/api/config').map(([, , b]) => [b.workflowId, Object.keys(b.nodes || b.feedbacks)]), [['wf_a', ['wf_a_review']], ['wf_a', ['wf_a_loop']]]);
  await letIn();
  assert.deepEqual([rowIds()[0], $('#agentsWorkflow').textContent], ['wf_b_plan', 'Flow B']);
});

test('Save as workflow defaults and Reset, pressed while the next workflow loads, act on the workflow on screen', async () => {
  await formOnA();
  const letIn = await pickLate('wf_b');
  $('#agentsPromote').click(); await app.settle();
  assert.deepEqual(to('PATCH', '/api/workflows/').map(([, path, b]) => [path, Object.keys(b.defaults)]), [['/api/workflows/wf_a/defaults', ['wf_a_plan', 'wf_a_review']]]);
  assert.deepEqual(to('DELETE', '/api/config').map(([, path]) => path), ['/api/config/workflow?workflowId=wf_a']);
  writes = [];
  $('#agentsReset').click(); await app.settle();
  assert.deepEqual(to('DELETE', '/api/config').map(([, path]) => path), ['/api/config/workflow?workflowId=wf_a']);
  await letIn();
  assert.equal(rowIds()[0], 'wf_b_plan', 'the picked workflow is the one that is painted in the end');
});

test('Save as workflow defaults clears the picks of its own workflow, also when another one is on screen by then', async () => {
  await formOnA();
  const [answer, release] = held({ ok: true, status: 200, json: async () => ({}) });
  const real = app.window.fetch;
  const slow = (url, opts) => (String(url).endsWith('/api/workflows/wf_a/defaults') ? answer() : real(url, opts));
  app.window.fetch = globalThis.fetch = slow;
  $('#agentsPromote').click();
  pick('#workflowSelect', 'wf_b');
  await waitFor(() => rowIds()[0] === 'wf_b_plan');
  writes = []; release(); await app.settle(20);
  app.window.fetch = globalThis.fetch = real;
  assert.deepEqual(to('DELETE', '/api/config').map(([, path]) => path), ['/api/config/workflow?workflowId=wf_a']);
  assert.equal(rowIds()[0], 'wf_b_plan');
});

test('the workflow picked last is the one painted, whatever answers last', async () => {
  await formOnA();
  pick('#workflowSelect', 'wf_b'); await waitFor(() => rowIds()[0] === 'wf_b_plan');
  await reopen();
  const letIn = await pickLate('wf_a');
  pick('#workflowSelect', 'wf_b'); await app.settle();
  await letIn();
  assert.deepEqual([rowIds()[0], $('#agentsWorkflow').textContent], ['wf_b_plan', 'Flow B']);
});

test('after another project is picked, the rows of the one before write to their own project until its rows are there', async () => {
  await formOnA();
  const [answer, release] = held({ ok: true, status: 200, json: async () => FLOWS.wf_b });
  late.wf_b = answer;
  pick('#projectSelect', OTHER); await app.settle(20);
  writes = [];
  assert.deepEqual([$('#projectSelect').value, $('#workflowSelect').value, rowIds()[0]], [OTHER, 'wf_b', 'wf_a_plan']);
  flip('wf_a_review'); await app.settle();
  const loop = $('#wf-feedback-config input[data-fb-id]'); loop.value = '7'; loop.dispatchEvent(new app.window.Event('change', { bubbles: true })); await app.settle();
  assert.deepEqual(to('PATCH', '/api/config').map(([, , b]) => [b.projectDir, b.workflowId]), [[DIR, 'wf_a'], [DIR, 'wf_a']]);
  writes = [];
  $('#agentsReset').click(); await app.settle();
  $('#agentsPromote').click(); await app.settle();
  assert.deepEqual(to('DELETE', '/api/config').map(([, path]) => path), ['/api/config/workflow?workflowId=wf_a', '/api/config/workflow?workflowId=wf_a']);
  release(); await app.settle(20);
  assert.equal(rowIds()[0], 'wf_b_plan');
  writes = []; flip('wf_b_review'); await app.settle();
  assert.deepEqual(to('PATCH', '/api/config').map(([, , b]) => [b.projectDir, b.workflowId]), [[OTHER, 'wf_b']]);
});

test('a workflow picked before the setup of the picked project is loaded: its rows come with that setup, and never show the project before', async () => {
  await formOnA();
  const [answer, release] = held({ ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [], activeWorkflowId: 'wf_b', workflows: {} }, models: [], efforts: [] }) });
  docsConfig = answer;
  pick('#projectSelect', OTHER); await app.settle();
  pick('#workflowSelect', 'wf_b'); await app.settle(20);
  writes = [];
  assert.deepEqual([$('#workflowSelect').value, rowIds()[0], $('#agentsWorkflow').textContent], ['wf_b', 'wf_a_plan', 'Flow A']);
  flip('wf_a_review'); await app.settle();
  release(); await waitFor(() => rowIds()[0] === 'wf_b_plan');
  assert.equal(fanOut('wf_b_plan').checked, false, 'the picked project has set nothing here, the one before has');
  flip('wf_b_review'); await app.settle();
  assert.deepEqual(to('PATCH', '/api/config').map(([, , b]) => [b.projectDir, b.workflowId]), [[DIR, 'wf_a'], [OTHER, 'wf_b']]);
});

test('a rerun on a workspace keeps its picks when a row of the project before is changed meanwhile', async () => {
  const picks = { wf_a_plan: { model: 'opus-x', effort: 'high' }, wf_a_review: { model: 'opus-x', effort: 'high' } };
  await formOnA();
  const [answer, release] = held({ ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [], workflows: {} }, models: [{ id: 'opus-x', label: 'Opus X', efforts: ['high'] }], efforts: ['high'] }) });
  noConfig = answer;
  app.window.__np.openNewPipeline({ prompt: 'Do it', title: 'Again', target: 'workspace', workspaceId: 'wks-1', workflowId: 'wf_a', rerun: { setup: { overlay: { nodes: picks } }, broken: [], missing: [] } });
  await app.settle(40);
  flip('wf_a_review'); await app.settle(20);
  release(); await waitFor(() => $('#title').value === 'Again'); await app.settle(40);
  writes = [];
  $('#run-form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
  await waitFor(() => to('POST', '/api/run').length === 1);
  const { nodes } = to('POST', '/api/run')[0][2].overlay;
  assert.deepEqual([nodes.wf_a_review.model, nodes.wf_a_review.effort], ['opus-x', 'high']);
});

test('with a preset on, a change to a row of the workflow before never reaches the run of the picked one', async () => {
  await formOnA();
  $('#preset-btn').click();
  [...app.document.querySelectorAll('[role^="menuitem"]')].find((b) => b.textContent.includes('Careful')).click();
  await app.settle(20);
  const letIn = await pickLate('wf_b');
  flip('wf_a_review'); await app.settle();
  await letIn();
  $('#prompt').value = 'Do it'; $('#run-form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
  await waitFor(() => to('POST', '/api/run').length === 1);
  const body = to('POST', '/api/run')[0][2];
  assert.deepEqual([body.workflowId, body.overlay], ['wf_b', undefined]);
  await app.settle(20); $('#preset-clear').click(); await app.settle(20);
});

const setup = (config, more) => () => ok({ config: { steps: {}, customModels: [], workflows: {}, ...config }, models: [], efforts: [], ...more });
const open = async (prefill) => { app.window.__np.openNewPipeline({ prompt: 'Do it', target: 'project', projectDir: DIR, workflowId: 'wf_a', ...prefill }); await app.settle(40); };

for (const [what, asks] of [
  ['setup', (method, path) => method === 'GET' && path.startsWith('/api/config') && path.includes('docs')],
  ['workflow list', (method, path) => path === '/api/workflows'],
]) {
  test(`the ${what} of a project left meanwhile, answered last, changes nothing on the form`, async () => {
    await formOnA();
    const letIn = hold(asks);
    pick('#projectSelect', OTHER); await app.settle(10);
    pick('#projectSelect', DIR); await app.settle(20);
    await letIn();
    assert.deepEqual([$('#projectSelect').value, $('#workflowSelect').value, rowIds()[0]], [DIR, 'wf_a', 'wf_a_plan']);
  });
}

for (const [how, answer] of [
  ['is refused', () => Promise.resolve({ ok: false, status: 500, json: async () => ({ error: 'db locked' }) })],
  ['gets no answer', () => Promise.reject(new TypeError('Failed to fetch'))],
]) {
  test(`when the setup of the picked project ${how}, its rows show the defaults, not the picks of the project before`, async () => {
    await formOnA();
    assert.equal(fanOut('wf_a_plan').checked, true);
    docsConfig = answer;
    pick('#projectSelect', OTHER); await app.settle(20);
    assert.deepEqual([$('#projectSelect').value, fanOut('wf_a_plan').checked], [OTHER, false]);
  });
}

test('a row change of the project before, answered after another one is loaded, leaves the rows of that one as they are', async () => {
  await formOnA();
  const letIn = hold((method, path) => method === 'PATCH' && path === '/api/config');
  flip('wf_a_review'); await app.settle();
  docsConfig = setup({ activeWorkflowId: 'wf_b' });
  pick('#projectSelect', OTHER); await waitFor(() => rowIds()[0] === 'wf_b_plan');
  await letIn();
  assert.equal(fanOut('wf_b_plan').checked, false);
});

test('a second change to a row, made before the first is answered, still carries the model picked first', async () => {
  await formOnA();
  docsConfig = setup({ activeWorkflowId: 'wf_b' }, { models: [{ id: 'opus-x', label: 'Opus X', efforts: ['high'] }], efforts: ['high'] });
  pick('#projectSelect', OTHER); await waitFor(() => rowIds()[0] === 'wf_b_plan');
  const letIn = hold((method, path) => method === 'PATCH' && path === '/api/config', 2);
  writes = [];
  pick('.step-model[data-node-id="wf_b_review"]', 'opus-x'); await app.settle();
  flip('wf_b_review'); await app.settle();
  assert.deepEqual(to('PATCH', '/api/config').map(([, , b]) => b.nodes.wf_b_review.model), ['opus-x', 'opus-x']);
  await letIn();
});

test('the form shows the steps of the version in use, not those of the draft', async () => {
  await formOnA();
  late.wf_b = (path) => ok(path.includes('use=live') ? FLOWS.wf_b : workflow('draft', 'Flow B'));
  pick('#workflowSelect', 'wf_b'); await app.settle(20);
  assert.equal(rowIds()[0], 'wf_b_plan');
});

for (const [when, arrive] of [
  ['while another project loads', () => pick('#projectSelect', OTHER)],
  ['from another page', () => app.go('#runs')],
]) {
  test(`the guardrail set of a card opened ${when} is the one Start sends, however late the workflow list comes`, async () => {
    await formOnA();
    const letList = hold((method, path) => path === '/api/workflows');
    const letSets = hold((method, path) => path === '/api/guardrails' && $('#title').value === when, 9);
    arrive(); await app.settle(10);
    await open({ title: when, guardrailsId: 'strict' });
    await letList(); await letSets();
    writes = [];
    $('#run-form').dispatchEvent(new app.window.Event('submit', { bubbles: true, cancelable: true }));
    await waitFor(() => to('POST', '/api/run').length === 1);
    assert.deepEqual([$('#guardrailsSelect').value, to('POST', '/api/run')[0][2].guardrailsId], ['strict', 'strict']);
  });
}

test('at the Simple level a card with a guardrail set of its own names that set in the note on hidden settings', async () => {
  await formOnA();
  await app.fresh({ hash: '#new', level: 'simple' }); await app.settle(20);
  await open({ title: 'Guarded', guardrailsId: 'strict' });
  assert.match($('#level-hidden-text').textContent, /strict guardrails/);
});

test('the run defaults of the project, answered last, leave the run in the sandbox the card picked', async () => {
  await formOnA();
  const letIn = hold((method, path) => path.startsWith('/api/run-defaults'), 9);
  await open({ title: 'Sandbox', execEnv: 'e2b' });
  assert.equal($('#execEnvSelect').value, 'e2b');
  await letIn();
  assert.equal($('#execEnvSelect').value, 'e2b');
});
