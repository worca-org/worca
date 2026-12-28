import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage, LOST } from './helpers/fake-host.mjs';
import { buildAutoModelOptions, fetchTitleModelCatalog, testFlow, testModelRow } from '../ui/public/models/model-lists.mjs';
import { createJobsController } from '../ui/public/models/jobs-controller.mjs';
import { createProvidersController } from '../ui/public/models/providers-controller.mjs';
import { createModelDialog, freshAddList } from '../ui/public/models/model-dialog.mjs';
import { createAddModelFlow } from '../ui/public/models/add-model-flow.mjs';
import { createModelsView } from '../ui/public/models/models-page.mjs';

const page = usePage({ beforeEach, afterEach });
const byId = (id) => page.document.getElementById(id);
const toasts = () => [...page.document.querySelectorAll('.toast')].map((t) => t.textContent);
function held(body) { let release; const gate = new Promise((r) => { release = r; }); return [async () => { await gate; return body; }, release]; }
const mvState = (extra = {}) => ({
  data: { models: [], predefined: [{ id: 'claude-x', label: 'X' }], plugin: [], efforts: ['low', 'high'] }, providers: null, signIn: null, copilotModels: [], pvOpen: {}, dlg: null, editing: null, prefill: null,
  returnAfterAdd: null, cat: { open: null },
  jobs: { engine: null, draft: {}, showAll: { steps: false, helpers: false }, revealed: new Set(), settings: null, config: null, engines: null, loaded: false, saving: false }, ...extra,
});

test('the model lists: no answer is an empty list; only a model known to be gone is switched off', async () => {
  page.body('<select id="s"></select><button id="t">Test</button>');
  page.answers['GET /api/config'] = LOST;
  assert.deepEqual(await fetchTitleModelCatalog(), []);
  page.answers['GET /api/config'] = { models: [{ id: 'claude-x' }] };
  assert.deepEqual(await fetchTitleModelCatalog(), [{ id: 'claude-x' }]);
  buildAutoModelOptions(byId('s'), 'claude-old', []);
  assert.deepEqual([byId('s').value, byId('s').selectedOptions[0].disabled], ['claude-old', false], 'an empty list condemns nothing');
  buildAutoModelOptions(byId('s'), 'claude-old', [{ id: 'claude-x' }], true);
  assert.deepEqual([byId('s').lastChild.textContent, byId('s').lastChild.disabled], ['claude-old (not installed)', true]);
});

test('a Test: the reply, the model that did not answer, and the lost request are three different messages', async () => {
  page.body('<button id="t">Test</button>');
  const said = [];
  const press = () => testFlow(byId('t'), '/api/x/test', null, { ok: (d) => said.push(d.text), fail: (why, r) => said.push([why, r.answered]) });
  page.answers['POST /api/x/test'] = { ok: false, message: 'No key.' };
  await press();
  page.answers['POST /api/x/test'] = LOST;
  await press();
  assert.deepEqual(said, [['No key.', true], ["Worca's server could not be reached. Try again once the connection is back.", false]]);
  page.answers['POST /api/models/claude-x/test'] = { ok: true, text: 'hello' };
  await testModelRow('claude-x', byId('t'));
  assert.ok(toasts().some((t) => /claude-x replied/.test(t) && /hello/.test(t)));
  const before = page.calls.length;
  await testModelRow('', byId('t'));
  assert.equal(page.calls.length, before);
});

function jobsTab(extra = {}) {
  const state = mvState();
  const d = page.deps({ mvState: state, addEngineLocks: () => [], currentModelsTab: () => 'jobs', JOBS_PART_OF: { roles: 'roles' }, ...extra });
  return { ...d, state, tab: createJobsController({ host: { jobsRoot: byId('jobs-root'), modelsJobsMsg: byId('jobs-msg') }, deps: d.deps }) };
}
const JOBS = { 'GET /api/settings': { runEngine: 'claude' }, 'GET /api/config': { models: [{ id: 'claude-x', label: 'X' }], steps: [{ key: 'plan', label: 'Plan' }] }, 'GET /api/engines': { engines: [{ name: 'claude', ready: true }] } };

test('the Jobs tab: a load a newer one overtook ends once the tab is drawn, so what follows it finds its block', async () => {
  page.body('<div id="jobs-root"></div><p id="jobs-msg"></p>');
  Object.assign(page.answers, JOBS);
  const a = jobsTab(); const b = jobsTab();
  const [route, release] = held(JOBS['GET /api/settings']);
  const older = a.tab.loadJobs();
  page.answers['GET /api/settings'] = route;
  const newer = a.tab.loadJobs();
  let blockThere = null;
  void older.then(() => { blockThere = !!byId('jobs-roles'); });
  await page.settle();
  assert.equal(blockThere, null, 'the older load waits');
  release();
  await Promise.all([older, newer]);
  assert.equal(blockThere, true);
  assert.deepEqual([a.state.jobs.loaded, a.state.jobs.engine, b.state.jobs.loaded], [true, 'claude', false]);
  const lit = () => [...page.document.querySelectorAll('.is-found')].map((n) => n.id);
  assert.deepEqual(lit(), []);
  a.tab.revealJobsPart('roles');
  assert.deepEqual([lit(), byId('jobs-roles').contains(page.document.activeElement)], [['jobs-roles'], true]);
  byId('jobs-roles').classList.remove('is-found');
  a.tab.revealJobsPart('constructor');
  assert.deepEqual(lit(), [], 'a word that names no block reveals nothing');
  a.tab.destroy();
});

test('the Jobs tab: Save sends what changed; a refusal keeps the picks and says why; a failed read leaves the tab as it was', async () => {
  page.body('<div id="jobs-root"></div><p id="jobs-msg"></p>');
  Object.assign(page.answers, JOBS);
  const { tab, state } = jobsTab();
  tab.wire();
  await tab.loadJobs();
  const id = byId('jobs-root').querySelector('[data-setting]').dataset.setting;
  state.jobs.draft[id] = { model: 'claude-x' };
  tab.repaintJobs();
  page.answers['POST /api/settings'] = LOST;
  page.click(page.$('.mdl-save')); await page.settle();
  assert.deepEqual([page.sent('POST').length, state.jobs.draft[id], state.jobs.saving], [1, { model: 'claude-x' }, false]);
  assert.match(byId('jobs-msg').textContent, /could not be reached/);
  assert.equal(page.$('.mdl-save').disabled, false);

  page.answers['GET /api/config'] = { status: 500, body: {} };
  const drawn = byId('jobs-root').firstChild;
  await tab.loadJobs();
  assert.equal(byId('jobs-root').firstChild, drawn);

  Object.assign(page.answers, JOBS, { 'POST /api/settings': { runEngine: 'claude', saved: true } });
  const [route, release] = held({ runEngine: 'claude', saved: 'before' });
  page.answers['GET /api/settings'] = route;
  const read = tab.loadJobs();
  page.click(page.$('.mdl-save')); await page.settle();
  release();
  assert.equal(await Promise.race([read.then(() => 'ended'), page.settle(30).then(() => 'still waiting')]), 'ended', 'the read a save overtook ends');
  assert.deepEqual([state.jobs.settings.saved, Object.keys(state.jobs.draft)], [true, []]);
  tab.destroy();
});

test('the Jobs tab: after destroy() a change of the interface level draws nothing', async () => {
  page.body('<div id="jobs-root"></div><p id="jobs-msg"></p>');
  Object.assign(page.answers, JOBS);
  const { tab } = jobsTab();
  tab.wire();
  await tab.loadJobs();
  const level = () => { const was = byId('jobs-root').firstChild; page.document.dispatchEvent(new page.window.Event('worca:level')); return byId('jobs-root').firstChild !== was; };
  assert.equal(level(), true);
  tab.destroy();
  assert.equal(level(), false);
});

const PROVIDERS = { openai: { configured: true, keySet: true, keyMasked: '••••abcd', baseUrl: 'https://gw/v1' }, copilot: { connected: false, accountType: 'individual' } };
function providersTab(extra = {}) {
  const state = mvState({ providers: structuredClone(PROVIDERS), pvOpen: { openai: true } });
  const d = page.deps({ mvState: state, currentModelsTab: () => 'providers', currentView: () => 'models', refreshModelsEverywhere: async () => {}, ...extra });
  return { ...d, state, tab: createProvidersController({ host: { providersList: byId('providers-list'), providersMsg: byId('providers-msg') }, deps: d.deps }) };
}

test('the Providers tab: a redraw keeps what was typed; the same content is not drawn twice; two tabs draw by their own state', () => {
  page.body('<div id="providers-list"></div><p id="providers-msg"></p>');
  const a = providersTab();
  a.tab.paintProvidersTab();
  const key = () => page.$('.mv-pv-row[data-provider="openai"] .mv-pv-key');
  key().value = 'sk-typed';
  const node = key();
  a.tab.paintProvidersTab();
  assert.equal(key(), node);
  a.state.providers.openai.baseUrl = 'https://other/v1';
  a.tab.paintProvidersTab();
  assert.notEqual(key(), node);
  assert.equal(key().value, 'sk-typed');
  const b = providersTab({ currentModelsTab: () => 'jobs' });
  b.tab.paintProvidersTab();
  assert.deepEqual([b.tab.providersDrawnKey, a.tab.providersDrawnKey === ''], ['', false]);
  a.state.providers = null;
  a.tab.renderProvidersViewBody();
  assert.equal(byId('providers-list').childNodes.length, 0, 'no payload: no card a Save could send');
});

test('the Providers tab: a refused save and a lost one say different things on the row; no poll goes on after destroy()', async () => {
  page.body('<div id="providers-list"></div><p id="providers-msg"></p>');
  const { tab, state } = providersTab();
  tab.wire();
  tab.renderProvidersViewBody();
  const row = (n) => page.$(`.mv-pv-card[data-row="${n}"]`);
  page.answers['PATCH /api/providers/openai'] = { status: 400, body: { error: 'That key is too short.' } };
  page.click(row('openai').querySelector('.mv-pv-save')); await page.settle();
  assert.match(row('openai').textContent, /Not saved.*That key is too short\./);
  page.answers['PATCH /api/providers/openai'] = LOST;
  page.click(row('openai').querySelector('.mv-pv-save')); await page.settle();
  assert.match(row('openai').textContent, /It may not have been saved/);
  assert.doesNotMatch(row('openai').textContent, /Not saved/);

  page.answers['POST /api/providers/copilot/login'] = LOST;
  page.click(row('copilot').querySelector('.mv-cp-signin')); await page.settle();
  assert.match(row('copilot').textContent, /Sign-in may not have started/);
  assert.equal(row('copilot').querySelector('.mv-cp-signin').disabled, false);

  const timers = []; const kept = globalThis.setTimeout; const ended = [];
  const clear = globalThis.clearTimeout;
  page.answers['POST /api/providers/copilot/login'] = { deviceCode: 'dc', userCode: 'AB', verificationUri: 'https://github.com/login/device', interval: 5, host: 'github.com' };
  globalThis.setTimeout = (fn, ms, ...a) => { if (ms < 3000) return kept(fn, ms, ...a); timers.push(ms); return `poll-${timers.length}`; };
  globalThis.clearTimeout = (t) => (String(t).startsWith('poll-') ? ended.push(t) : clear(t));
  try {
    page.click(row('copilot').querySelector('.mv-cp-signin')); await page.settle();
    assert.equal(state.signIn.deviceCode, 'dc');
    assert.ok(timers.includes(5000));
    tab.destroy();
    assert.equal(ended.length, 1);
  } finally { globalThis.setTimeout = kept; globalThis.clearTimeout = clear; }
});

const DIALOG = '<button id="opener"></button><div id="model-editor-modal" class="viewer-modal hidden"><div id="mv-editor-host"></div></div>';
const dialogHost = () => ({ modelEditorModal: byId('model-editor-modal'), modelEditorHost: byId('mv-editor-host') });

test('the model form: closing hands back the page it came from once, gives the focus back and makes late answers stale', () => {
  page.body(DIALOG);
  const state = mvState();
  const make = (s) => createModelDialog({ host: dialogHost(), deps: page.deps({ mvState: s, takenModelIds: () => [] }).deps });
  const a = make(state); const b = make(mvState());
  byId('opener').focus();
  a.openModelEditorDialog();
  assert.deepEqual([byId('model-editor-modal').classList.contains('hidden'), a.modelEditorEl().dataset.mode, state.dlg.seq], [false, 'create', 1]);
  state.returnAfterAdd = { hash: '#new' };
  assert.deepEqual(a.closeModelEditorDialog(), { hash: '#new' });
  assert.deepEqual([a.closeModelEditorDialog(), state.dlg, a.modelDlgSeq, b.modelDlgSeq], [null, null, 2, 0]);
  assert.equal(page.document.activeElement, byId('opener'));
  assert.deepEqual([...freshAddList('openai', 'http://h/v1').ticked], []);
});

test('Add model: an engine list that answers after the dialog closed opens nothing; a new model may take no listed id', async () => {
  page.body(DIALOG);
  const state = mvState({ data: { models: [{ id: 'Mine' }], plugin: [{ id: 'plug' }], predefined: [{ id: 'claude-x' }], efforts: [] }, providers: PROVIDERS });
  const d = page.deps({ mvState: state, takenModelIds: () => [], freshAddList });
  const dialog = createModelDialog({ host: dialogHost(), deps: d.deps });
  const flow = createAddModelFlow({ host: dialogHost(), deps: { ...Object.fromEntries(Object.entries(dialog).filter(([, v]) => typeof v === 'function')), mvState: state, freshAddList,
    openSetup() {}, goToProviders() {}, returnAfterAdd() {}, setModelsMsg() {}, refreshModelsEverywhere: async () => {}, currentModelsTab: () => 'catalogue', showAllModels() {}, showView() {}, modelEditorGuard: dialog.modelEditorGuard,
    get modelDlgSeq() { return dialog.modelDlgSeq; }, set modelDlgSeq(v) { dialog.modelDlgSeq = v; } } });
  assert.deepEqual(flow.takenModelIds(), ['mine', 'plug', 'claude-x']);
  assert.deepEqual(flow.takenModelIds({ shadowing: 'PLUG' }), ['mine', 'claude-x']);
  const [route, release] = held({ engines: [{ name: 'claude', ready: true }] });
  page.answers['GET /api/engines'] = route;
  flow.openAddModelDialog();
  assert.ok(page.$('.mdl-add[data-step="1"]'), 'step 1 shows before the engines answer');
  dialog.closeModelEditorDialog();
  release(); await page.settle();
  assert.deepEqual([byId('mv-editor-host').childNodes.length, state.dlg], [0, null]);
});

const MODELS = `<section class="view" data-view="models"><div id="models-tabs-host"></div><button data-tab-only="catalogue"></button>
  <div class="mdl-panel" data-tab="catalogue"><p id="models-msg"></p><div id="models-list"></div><div id="model-panel-host"></div></div>
  <div class="mdl-panel" data-tab="jobs"><p id="jobs-msg"></p><div id="jobs-root"></div></div>
  <div class="mdl-panel" data-tab="providers"><p id="providers-msg"></p><div id="providers-list"></div></div></section>${DIALOG}`;
function modelsPage() {
  const hash = { param: '' };
  const d = page.deps({
    state: {}, currentView: () => 'models', parseHash: () => ['models', hash.param], views: [page.$('[data-view="models"]')], selectedProjectPath: () => '', readyEngines: () => null,
    pageEscapeYields: () => false, JOBS_PART_OF: { roles: 'roles' }, engineReadyRows: null, loadConfig: async () => {},
  });
  const view = createModelsView({ host: {
    modelsList: byId('models-list'), modelsMsg: byId('models-msg'), modelPanelHost: byId('model-panel-host'), jobsRoot: byId('jobs-root'), modelsJobsMsg: byId('jobs-msg'),
    providersList: byId('providers-list'), providersMsg: byId('providers-msg'), ...dialogHost(),
  }, deps: d.deps });
  return { ...d, view, go: (param, prev = 'models') => { hash.param = param; view.show(param, prev); } };
}
const CATALOGUE = { models: [{ id: 'mine-1', label: 'Mine', engine: 'claude' }], predefined: [{ id: 'claude-x', label: 'X' }], plugin: [], codex: [], copilot: [], efforts: [], uses: {} };

test('the Models page: one tab shows; the newest read wins; a lost one is said on both lines and keeps what is drawn', async () => {
  page.body(MODELS);
  Object.assign(page.answers, { 'GET /api/models': CATALOGUE, 'GET /api/providers': PROVIDERS }, JOBS);
  const a = modelsPage(); const b = modelsPage();
  a.view.wire();
  a.go('', 'new');
  await page.settle();
  const panels = () => [...page.document.querySelectorAll('.mdl-panel')].filter((p) => !p.hidden).map((p) => p.dataset.tab);
  assert.deepEqual([panels(), a.view.mvState.count, b.view.mvState.data], [['catalogue'], 2, null]);
  assert.ok(a.names().includes('loadSettings'), 'an entry reads the settings');
  a.go('providers');
  assert.deepEqual([panels(), page.$('[data-tab-only]').hidden, !!page.$('.mv-pv-card')], [['providers'], true, true]);

  const [route, release] = held({ ...CATALOGUE, models: [] });
  page.answers['GET /api/models'] = route;
  const older = a.view.load();
  page.answers['GET /api/models'] = CATALOGUE;
  assert.equal(await a.view.load(), true);
  release();
  assert.deepEqual([await older, a.view.mvState.data.models.length], [false, 1]);

  page.answers['GET /api/providers'] = LOST;
  assert.equal(await a.view.load(), true);
  assert.deepEqual([byId('models-msg').textContent, byId('providers-msg').textContent, a.view.mvState.data.models.length],
    ["Worca's server could not be reached. Try again once the connection is back.", "Worca's server could not be reached. Try again once the connection is back.", 1]);
  a.view.destroy();
});

test('the Models page: a refused model list leaves the Providers tab its rows', async () => {
  page.body(MODELS);
  Object.assign(page.answers, { 'GET /api/models': { status: 500, body: { error: 'No catalogue.' } }, 'GET /api/providers': PROVIDERS });
  const { go, view } = modelsPage();
  view.wire();
  go('providers', 'new');
  await page.settle();
  assert.deepEqual([byId('models-msg').textContent, !!page.$('.mv-pv-card[data-row="copilot"]')], ['No catalogue.', true]);
  view.destroy();
});

test('the Models page: an address opens the model\'s panel; Escape closes it until destroy()', async () => {
  page.body(MODELS);
  Object.assign(page.answers, { 'GET /api/models': CATALOGUE, 'GET /api/providers': PROVIDERS });
  const { go, view } = modelsPage();
  view.wire();
  go('model/mine-1', 'new');
  await page.settle();
  assert.deepEqual([view.mvState.cat.open, !!page.$('.mdl-side'), page.$('.is-found')?.dataset.id], ['mine-1', true, 'mine-1']);
  const escape = () => page.document.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  const other = new page.window.KeyboardEvent('keydown', { key: 'a', bubbles: true });
  page.document.dispatchEvent(other);
  escape();
  assert.deepEqual([view.mvState.cat.open, page.$('.mdl-side')], [null, null]);
  go('model/mine-1');
  assert.ok(page.$('.mdl-side'));
  view.destroy();
  escape();
  assert.ok(page.$('.mdl-side'), 'the page is gone: its key is too');
});
