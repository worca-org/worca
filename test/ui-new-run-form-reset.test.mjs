import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { GRAPH_DEFAULT_WORKFLOW } from '../src/core/graph/builtin-workflows.mjs';
import { loadAgentRegistry } from '../src/core/agent-registry.mjs';
import { rerunPrefill } from '../ui/public/run-rerun.mjs';
import { confirmDialog } from './helpers/confirm-modal.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { waitFor } from './helpers/wait.mjs';

const PROJECTS = ['shop', 'docs', 'files'].map((name) => ({ name, key: `${name}-0a1b2c3d`, path: `/repos/${name}`, exists: true, ...(name === 'files' ? { vcs: 'none', kind: 'folder', workMode: 'folder' } : {}) }));
const [SHOP, DOCS, FILES] = PROJECTS;
const WORKSPACE = { id: 'wks-all-00000001', name: 'All', description: '', projectPaths: [SHOP.path, DOCS.path], projectKeys: [SHOP.key, DOCS.key], exists: [true, true] };
const SETUP = { workflowId: 'wf_default', guardrailsId: 'strict', engine: 'claude', overlay: { nodes: { n_plan: { model: 'small', effort: 'high' } } } };
const PRESET = { id: 'rp_0a1b2c3d', name: 'Careful', scope: { kind: 'project', ref: DOCS.key }, workflowName: 'Default', setup: { ...SETUP, sourceBranch: 'dev' } };
const SCAN = 'set_a|scan';
const FULL = { workflowId: 'wf_default', engine: 'claude', guardrailsId: 'strict', mcpOptOut: [SCAN], mock: true, nightMode: true, humanInLoop: false, sourceBranch: 'dev',
  sameAsSource: true, syncBeforeStart: false, tags: ['cost:web', 'night'], pr: { open: 'draft' },
  overlay: { nodes: { n_plan: { model: 'big', effort: 'low', engine: 'claude', fanOut: false, askQuestions: true }, n_impl: { model: 'small', effort: 'high', engine: 'claude', fanOut: true, subagentModel: 'opus' } }, wires: { w9: { maxCycles: 7 } } } };
const FULL_PRESET = { ...PRESET, id: 'rp_0a1b2c3e', name: 'All of it', setup: FULL };
const EARLIER = 'p-1';
const LISTS = {
  '/api/projects': { projects: PROJECTS },
  '/api/workspaces': { workspaces: [WORKSPACE] },
  '/api/branches': { branches: ['main', 'dev'], current: 'main', runs: [], remote: { name: 'origin', branches: ['main', 'dev'] }, sync: { base: 'main', remote: 'origin', state: 'current', ahead: 0, behind: 0, settings: { beforeRun: true } } },
  '/api/workflows': { workflows: [{ id: 'wf_default', name: 'Default', version: 2 }, { id: 'wf_own', name: 'Own', version: 2 }, { id: 'wf_hindsight', name: 'Hindsight', version: 2 }] },
  '/api/workflows/wf_default': GRAPH_DEFAULT_WORKFLOW,
  '/api/workflows/wf_own': { ...GRAPH_DEFAULT_WORKFLOW, id: 'wf_own', name: 'Own', nodes: GRAPH_DEFAULT_WORKFLOW.nodes.map((n) => (n.kind === 'task' ? { ...n, config: { ...n.config, planStoreSeed: true } } : n)) },
  '/api/agents': { agents: Object.values(loadAgentRegistry()) },
  '/api/guardrails': { guardrails: [{ id: 'permissive', name: 'Permissive', settings: null }, { id: 'strict', name: 'Strict', settings: {} }], default: 'permissive' },
  '/api/presets': { presets: [PRESET, FULL_PRESET] },
  '/api/config': { config: { steps: {}, customModels: [], activeWorkflowId: 'wf_default' }, models: ['small', 'big'].map((id) => ({ id, efforts: ['low', 'high'], harnesses: ['claude'] })), efforts: ['high'] },
  '/api/run-defaults': { engine: { value: 'codex', source: 'user' }, execEnv: { value: 'local', source: 'default' }, pr: { open: { value: 'none', source: 'default' } }, projectKey: null, tags: [] },
  '/api/mcp/preview': { sets: [{ id: 'set_a', name: 'Set', routes: [] }], copies: [{ setId: 'set_a', serverId: 'scan', copy: 'scan' }, { setId: 'set_a', serverId: 'docs', copy: 'docs' }], skipped: [] },
  '/api/sync': { sync: { base: 'dev', remote: 'origin', state: 'current', ahead: 0, behind: 0, settings: { beforeRun: true } } },
  '/api/run': { runId: 'run-1', status: 'scheduled' },
  '/api/memory': { hindsight: { preselected: 50, first: false } },
  [`/api/schedules/after/${EARLIER}`]: { kind: 'pipeline', id: EARLIER, title: 'Before', status: 'running', projectDir: DOCS.path },
  [`/api/pipelines/${EARLIER}/rerun/check`]: { broken: [] },
  ...Object.fromEntries([PRESET, FULL_PRESET].map((p) => [`/api/presets/${p.id}/check`, { broken: [] }])),
};
const answer = (body, status = 200) => ({ ok: status < 300, status, json: async () => structuredClone(body) });

let sent = [];
let late = null;
let runStatus = 200;
let refused = false;
let asked = 0;
async function serve(url, { method = 'GET', body } = {}) {
  const { pathname: path, searchParams } = new URL(url, 'http://localhost');
  if (method !== 'GET') sent.push({ method, path, body: body ? JSON.parse(body) : null });
  if (late?.path === path) await late.gate;
  else { asked += 1; await new Promise(setImmediate); asked -= 1; }
  if (method === 'PUT' && path.startsWith('/api/presets/')) return refused ? answer({ error: 'the disk is full' }, 500) : answer({ preset: { ...FULL_PRESET, ...JSON.parse(body) } });
  if (method === 'POST' && path === '/api/presets') return answer({ preset: { ...FULL_PRESET, ...JSON.parse(body), id: 'rp_0a1b2c3f', scope: PRESET.scope } });
  if (path === '/api/run' && runStatus !== 200) return answer({ error: 'boom' }, runStatus);
  if (searchParams.has('fresh')) return answer({ ...LISTS[path], branches: ['main', 'dev', 'new'] });
  return answer(LISTS[path] ?? { projects: [], models: [], efforts: [] });
}
const app = useSharedApp({ before, beforeEach, after }, { level: 'expert', fetchHandler: serve,
  setup: (window) => { for (const k of ['HTMLInputElement', 'HTMLSelectElement']) globalThis[k] = window[k]; } });
const $ = (sel) => app.document.querySelector(sel);
const quiet = () => { let calm = 0; return waitFor(() => (calm = asked ? 0 : calm + 1) > 5, { step: 1 }); };
const choose = (sel, value) => { const field = $(sel); field.value = value; field.dispatchEvent(new app.window.Event('change', { bubbles: true })); };
const pick = async (sel, value) => { choose(sel, value); await quiet(); };
const card = (more) => { app.window.__np.openNewPipeline({ prompt: 'Do it', title: 'Card', workflowId: 'wf_default', ...more }); return quiet(); };
const target = async (name) => { $(`#target-seg button[data-target="${name}"]`).click(); await quiet(); };
const hold = (path) => { let open; late = { path, gate: new Promise((r) => { open = r; }) }; return () => { late = null; open(); }; };

const tick = (sel, on = true) => { if ($(sel).checked !== on) $(sel).click(); };
const addTag = (text) => {
  const field = $('#runTagsField .tag-input-text');
  field.value = text; field.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
};
const attach = () => {
  Object.defineProperty($('#extras'), 'files', { configurable: true, value: [new app.window.File(['x'], 'notes.txt', { type: 'text/plain' })] });
  $('#extras').dispatchEvent(new app.window.Event('change', { bubbles: true }));
};
const EXTRAS = [{ name: 'notes.txt', dataBase64: 'eA==' }];
const everySwitch = async () => {
  for (const [sel, value] of [['#engineSelect', 'claude'], ['#guardrailsSelect', 'strict'], ['#execEnvSelect', 'e2b'], ['#prOpen', 'draft']]) choose(sel, value);
  tick('#nightMode'); tick('#noMemory'); $('#mock').checked = true;
  addTag('client:acme'); attach();
  (await waitFor(() => $(`#mcpRunsPop input[data-keys="${SCAN}"]`))).click(); await quiet();
};
const SWITCHES = { engine: 'claude', guardrailsId: 'strict', execEnv: 'e2b', pr: { open: 'draft' }, nightMode: true, noMemory: true, mock: true, mcpOptOut: [SCAN], tags: ['client:acme'], extras: EXTRAS };

const BRANCHES = '/api/branches', WORKFLOWS = '/api/workflows', GUARDRAILS = '/api/guardrails';
const DOCS_DEV = { projectDir: DOCS.path, sourceBranch: 'dev' };
const PLANNER = '.agent-row[data-node-id="n_plan"] .step-model';
const TWO = { workspaceId: WORKSPACE.id, sourceBranchByKey: { [SHOP.key]: 'main', [DOCS.key]: 'dev' } };
const WEEKLY = { repeat: { rule: { freq: 'weekly', interval: 2, weekdays: ['tu'], time: '03:40', tz: 'UTC', anchor: '2026-12-01', end: { type: 'count', count: 7 } }, overlap: 'queue', maxFailures: 4 }, ifMissed: 'skip', graceMin: 45 };
const branches = async () => { await pick('#sourceBranch', 'dev'); await pick('#featureBranch', 'feat/mine'); };
const KINDS = [
  { name: 'a project with a picked branch', late: GUARDRAILS, fill: async () => { await pick('#projectSelect', DOCS.path); await pick('#sourceBranch', 'dev'); }, body: DOCS_DEV },
  { name: 'a project with every field changed', fill: async () => {
    await pick('#projectSelect', DOCS.path); await branches(); $('#branches-mode-local').click(); $('#title').value = 'Dark mode'; await everySwitch(); },
    body: { ...DOCS_DEV, ...SWITCHES, featureBranch: 'feat/mine', syncBeforeStart: false, title: 'Dark mode' } },
  { name: 'a workspace with every field changed', fill: async () => { await card({ target: 'workspace', ...TWO }); await pick('#featureBranch', 'feat/mine'); await everySwitch(); },
    body: { ...TWO, ...SWITCHES, featureBranch: 'feat/mine', title: 'Card' } },
  { name: 'Auto without a person, on the branch itself', fill: async () => { await pick('#sourceBranch', 'dev'); tick('#sameAsSource'); await pick('#workflowSelect', 'wf_auto'); tick('#humanInLoop', false); },
    body: { projectDir: SHOP.path, sourceBranch: 'dev', sameAsSource: true, workflowId: 'wf_auto', humanInLoop: false } },
  { name: 'a scan of finished runs, picked after a task was typed', fill: async () => { await branches(); $('#title').value = 'Dark mode'; await pick('#workflowSelect', 'wf_hindsight'); [...$('#scan-runs-seg').children].find((b) => b.textContent === '20').click(); },
    body: { projectDir: SHOP.path, workflowId: 'wf_hindsight', scanRuns: 20, prompt: undefined } },
  { name: 'a Folder project', late: WORKFLOWS, fill: async () => { await branches(); await pick('#projectSelect', FILES.path); }, body: { projectDir: FILES.path } },
  { name: 'No project', late: WORKFLOWS, fill: async () => { await branches(); await target('none'); }, body: { noProject: true } },
  { name: 'a workspace with a branch for each member', late: BRANCHES, fill: () => card({ target: 'workspace', ...TWO }), body: { ...TWO, title: 'Card' } },
  { name: 'after another run, on its branch', late: BRANCHES, fill: () => app.go(`#new/after/${EARLIER}`),
    body: { projectDir: DOCS.path, sourceFromPrevious: true, after: { kind: 'pipeline', id: EARLIER, title: 'Before' }, afterPolicy: 'done' } },
  { name: 'a plan file', late: BRANCHES, fill: () => card({ ...DOCS_DEV, workflowId: 'wf_own', prompt: '', plan: { file: 'plans/a.md' } }), body: { ...DOCS_DEV, title: 'Card', workflowId: 'wf_own', plan: { file: 'plans/a.md' }, prompt: undefined } },
  { name: 'a preset with one changed model', late: BRANCHES, fill: async () => { await pick('#presetSelect', PRESET.id); $(PLANNER).dataset.engine = 'claude'; await pick(PLANNER, 'big'); },
    body: { ...DOCS_DEV, engine: 'claude', guardrailsId: 'strict', presetId: PRESET.id, overlay: { nodes: { n_plan: { model: 'big', effort: '', engine: 'claude', fanOut: true, askQuestions: false } } } } },
  { name: 'a preset that holds everything', fill: () => pick('#presetSelect', FULL_PRESET.id), body: { ...FULL, projectDir: DOCS.path, presetId: FULL_PRESET.id } },
  { name: 'Run again of an earlier run that held everything', fill: () => {
    app.window.__np.openNewPipeline(rerunPrefill({ prompt: 'Do it', title: 'Before', target: { kind: 'project', projectDir: DOCS.path }, setup: FULL, extras: EXTRAS, runId: EARLIER, label: 'Before' }, EXTRAS)); },
    body: { ...FULL, projectDir: DOCS.path, title: 'Before', extras: EXTRAS, rerunOf: EARLIER } },
  { name: 'Run again of an earlier run whose settings were lost, but for two', fill: () => {
    app.window.__np.openNewPipeline(rerunPrefill({ prompt: 'Do it', title: 'Before', target: { kind: 'project', projectDir: DOCS.path }, setup: null, recovered: { workflowId: 'wf_own', guardrailsId: 'strict' }, runId: EARLIER, label: 'Before' }, [])); },
    body: { projectDir: DOCS.path, sourceBranch: 'main', title: 'Before', workflowId: 'wf_own', guardrailsId: 'strict', rerunOf: EARLIER } },
  { name: 'a card of the chat with its own workflow and guardrail set', late: BRANCHES, fill: () => card({ ...DOCS_DEV, workflowId: 'wf_own', guardrailsId: 'strict', askLink: { threadId: 't1', cardId: 'c1' } }),
    body: { ...DOCS_DEV, title: 'Card', workflowId: 'wf_own', guardrailsId: 'strict', execEnv: 'local', askThreadId: 't1', askCardId: 'c1' } },
  { name: 'a card of the chat with every field set', fill: () => card({ ...DOCS_DEV, guardrailsId: 'strict', engine: 'claude', execEnv: 'e2b', featureBranch: 'feat/mine', tags: ['night'], pr: { open: 'draft' }, extras: EXTRAS,
    schedule: WEEKLY, askLink: { threadId: 't1', cardId: 'c1' } }),
    body: { ...DOCS_DEV, ...WEEKLY, title: 'Card', guardrailsId: 'strict', engine: 'claude', execEnv: 'e2b', featureBranch: 'feat/mine', tags: ['night'], pr: { open: 'draft' }, extras: EXTRAS, askThreadId: 't1', askCardId: 'c1' } },
];
const filled = (body) => JSON.parse(JSON.stringify({ workflowId: 'wf_default', guardrailsId: 'permissive', engine: 'codex', mock: false, prompt: 'Do it', ...body }));

async function openForm() {
  if (app.window.location.hash === '#new') app.go('#runs');
  app.go('#new'); await quiet();
  $('#source-seg button[data-src="prompt"]').click(); $('#preset-clear').click(); $('#new-sched-clear').click(); await quiet();
  await target('project');
  for (const [sel, value] of [['#workflowSelect', 'wf_default'], ['#projectSelect', SHOP.path], ['#execEnvSelect', 'local'], ['#guardrailsSelect', 'permissive'], ['#featureBranch', '']]) if ($(sel).value !== value) choose(sel, value);
  for (const sel of ['#nightMode', '#noMemory', '#sameAsSource']) tick(sel, false);
  $('#mock').checked = false; $('#title').value = ''; $('#prompt').value = '';
  for (const off of app.document.querySelectorAll('#runTagsField .tag-x, #extrasPills button')) off.click();
  await waitFor(() => $('#mcpRunsPop input')); await quiet();
  for (const off of app.document.querySelectorAll('#mcpRunsPop input[data-kind="row"]:not(:checked)')) off.click();
  await quiet();
  sent = [];
}
const start = async () => { $('#start-btn').click(); await waitFor(() => sent.some((s) => s.path === '/api/run')); return sent.find((s) => s.path === '/api/run').body; };

test('Start sends all that was picked and nothing else, for every kind of task and target, also before the branches or another list are here', async () => {
  await checkRows(KINDS.flatMap((kind) => [null, ...(kind.late ? [kind.late] : [])].map((path) => ({ name: `${kind.name}, ${path ? `${path} is late` : 'every list is here'}`, run: async () => {
    await openForm();
    const release = path ? hold(path) : () => {};
    try {
      await kind.fill(); await quiet();
      if (!$('#prompt').value && !kind.body.plan) $('#prompt').value = 'Do it';
      assert.deepEqual(await start(), filled(kind.body));
    } finally { release(); await quiet(); }
    assert.deepEqual(sent.filter((s) => s.path.startsWith('/api/config') && s.body?.nodes), [], 'no settings of the project are written');
  } }))));
});

const written = async (path) => { await waitFor(() => sent.some((x) => x.path === path)); await quiet(); return sent.find((x) => x.path === path).body; };
const step = (node, field) => `.agent-row[data-node-id="${node}"] .step-${field}`;
const changed = { ...FULL, guardrailsId: 'permissive', overlay: { nodes: { ...FULL.overlay.nodes, n_impl: { ...FULL.overlay.nodes.n_impl, askQuestions: false, effort: 'low' } }, wires: { w9: { maxCycles: 5 } } } };
const changeSome = async () => {
  await pick('#presetSelect', FULL_PRESET.id);
  await pick(step('n_impl', 'effort'), 'low'); await pick('#fb-w9', '5'); await pick('#guardrailsSelect', 'permissive');
};

test('a preset, and the step settings of a project, are saved as the form shows them; a refused save says so', async () => {
  const own = `/api/presets/${FULL_PRESET.id}`;
  const basis = { projectDir: DOCS.path };
  await checkRows([
    { name: 'Update of a preset', run: async () => {
      await changeSome();
      refused = true;
      $('#preset-update').click(); assert.deepEqual(await written(own), { setup: changed, basis });
      assert.match($('#form-msg').textContent, /the disk is full/);
      refused = false; sent = [];
      $('#preset-update').click(); assert.deepEqual(await written(own), { setup: changed, basis });
      assert.equal($('#preset-update').hidden, true);
    } },
    { name: 'Save as new', run: async () => {
      await changeSome();
      $('#preset-btn').click();
      [...app.document.querySelectorAll('[role=menuitem], [role=menuitemradio]')].find((x) => /^Save as new/.test(x.textContent)).click(); await quiet();
      await confirmDialog(app.window, { name: 'Mine', scope: 'project' });
      assert.deepEqual(await written('/api/presets'), { name: 'Mine', scope: { kind: 'project', projectDir: DOCS.path }, setup: changed, basis });
    } },
    ...[['wf_default', 'n_plan', 'planner'], ['wf_own', 'n_plan', null]].map(([workflowId, node, role]) => ({ name: `the steps of ${workflowId}`, run: async () => {
      const { config } = LISTS['/api/config'];
      const kept = { model: 'big', effort: '', engine: 'claude' };
      if (role) config.steps = { [role]: kept }; else config.workflows = { [workflowId]: { nodes: { [node]: kept } } };
      await pick('#projectSelect', DOCS.path); await pick('#projectSelect', SHOP.path);
      if (!role) await pick('#workflowSelect', workflowId);
      const save = async (sel, value, body) => {
        sent = [];
        if (typeof value === 'boolean') $(sel).click(); else choose(sel, value);
        assert.deepEqual(await written('/api/config'), { projectDir: SHOP.path, ...body }, sel);
      };
      for (const [field, value, more] of [['effort', 'high', { effort: 'high' }], ['fanout', true, { fanOut: false }], ['questions', true, { askQuestions: true }], ['subagent', 'opus', { subagentModel: 'opus' }], ['model', 'small', { model: 'small' }]]) {
        const all = { fanOut: null, askQuestions: null, subagentModel: '', ...kept, ...more };
        await save(step(node, field), value, role ? { step: role, ...all } : { workflowId, nodes: { [node]: all } });
      }
      await save('#fb-w9', '5', { workflowId, wires: { w9: { maxCycles: 5 } } });
      Object.assign(config, { steps: {}, workflows: undefined });
    } })),
  ].map(({ name, run }) => ({ name, run: async () => { await openForm(); await run(); } })));
});

test('a start that fails keeps the whole task', async (t) => {
  await openForm();
  $('#title').value = 'Dark mode'; $('#prompt').value = 'Add dark mode';
  attach();
  runStatus = 500; t.after(() => { runStatus = 200; });
  await start(); await quiet();
  assert.deepEqual([$('#title').value, $('#prompt').value], ['Dark mode', 'Add dark mode']);
  assert.match($('#extrasPills').textContent, /notes\.txt/);
});
