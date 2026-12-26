import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { usePage, LOST } from './helpers/fake-host.mjs';
import { createScanModels, scanModelsFrom } from '../ui/public/workspace-map/scan-models.mjs';
import { createWorkspaceWizard } from '../ui/public/workspace-map/wizard.mjs';
import { createMapTab } from '../ui/public/workspace-map/map-tab.mjs';
import { createWorkspaceRescan } from '../ui/public/workspace-map/rescan.mjs';
import { createWorkspaceOverview } from '../ui/public/workspace-map/overview-tab.mjs';
import { createWorkspacesView, parseWsParam, wsParamFor } from '../ui/public/workspace-map/workspaces-page.mjs';

const page = usePage({ beforeEach, afterEach });
const byId = (id) => page.document.getElementById(id);
function held(body) { let release; const gate = new Promise((r) => { release = r; }); return [async () => { await gate; return body; }, release]; }
const add = (tag, attrs = {}, into = page.document.body) => into.appendChild(Object.assign(page.document.createElement(tag), attrs));
const lost = /could not be reached/;

const WS = { id: 'ws1', name: 'Shop', projectPaths: ['/w/api', '/w/ui', '/w/docs'], projectKeys: ['api-1', 'ui-1', 'docs-1'], exists: [true, true, true], description: 'Old words' };
const PROJECTS = [{ key: 'api-1', name: 'api', path: '/w/api', exists: true }, { key: 'ui-1', name: 'ui', path: '/w/ui', exists: true }];
const wsState = (extra = {}) => ({ workspaces: [structuredClone(WS)], projects: structuredClone(PROJECTS), syncChips: {}, runTarget: 'project', selectedWorkspaceId: '', ...extra });
const known = (state) => ({ state, workspaceById: (id) => state.workspaces.find((w) => w.id === id) || null, projectByKey: (k) => state.projects.find((p) => p.key === k) || null });
const CATALOG = { 'GET /api/config': { models: [{ id: 'claude-x', label: 'X', efforts: ['low', 'medium', 'high'] }] } };

test('the scan model a surface starts from: the saved one over the server\'s, else the fallback', () => {
  assert.equal(scanModelsFrom({ workspaceScanDefault: { scanModel: 'a', scanEffort: 'low' }, workspaceScan: { scanModel: 'b' } }).scanModel, 'b');
  assert.equal(scanModelsFrom({ workspaceScanDefault: { scanModel: 'a', scanEffort: 'low' } }).scanEffort, 'low');
  assert.ok(scanModelsFrom(null).scanModel);
});

function scanModels(state, extra = {}) {
  page.body(`<div id="scan-model-modal" class="hidden"><h2 id="t"></h2><p id="m"></p><select id="sm-scan-engine"></select><div class="field"><select id="sm-scan-model"></select></div><div class="field"><select id="sm-scan-effort"></select></div>
    <div class="field"><select id="sm-agent-model"></select></div><div class="field"><select id="sm-agent-effort"></select></div><p id="sm-scan-note"></p><button id="ok"></button><button id="no"></button><button id="clear"></button></div>`);
  const host = { scanModelModal: byId('scan-model-modal'), scanModelTitle: byId('t'), scanModelMessage: byId('m'), scanModelOk: byId('ok'), scanModelCancel: byId('no'), scanModelClear: byId('clear') };
  const d = page.deps({ ...known(state), wsDetail: null, ...extra });
  return { ...d, host, box: createScanModels({ host, deps: d.deps }) };
}

test('the scan model window: Save waits for the lists; it answers with the pick, Cancel with nothing, and leaves no listener behind', async () => {
  const { box, host } = scanModels(wsState());
  const [route, release] = held(CATALOG['GET /api/config']);
  page.answers['GET /api/config'] = route;
  page.answers['GET /api/settings'] = { workspaceScanDefault: { scanModel: 'claude-x', scanEffort: 'high' } };
  const kept = [host.scanModelOk, host.scanModelCancel, host.scanModelClear, byId('sm-scan-model')].map((n) => page.listeners(n));
  let said = 'open';
  void box.scanModelPrompt({ message: 'Pick one.' }).then((v) => { said = v; });
  await page.settle();
  assert.deepEqual([host.scanModelOk.disabled, host.scanModelModal.classList.contains('hidden')], [true, false]);
  page.click(host.scanModelOk); await page.settle();
  assert.equal(said, 'open', 'nothing to answer with yet');
  release(); await page.settle();
  assert.equal(host.scanModelOk.disabled, false);
  page.click(host.scanModelOk); await page.settle();
  assert.deepEqual([said.scanModel, said.scanEffort], ['claude-x', 'high']);
  let second = 'open';
  void box.scanModelPrompt({}).then((v) => { second = v; });
  await page.settle();
  page.click(host.scanModelCancel); await page.settle();
  assert.deepEqual([second, host.scanModelModal.classList.contains('hidden')], [null, true]);
  assert.deepEqual(kept.map((n) => n()), [0, 0, 0, 0]);
});

test('a workspace\'s own scan model: a refusal is said and keeps the old one; the answer replaces only that workspace', async () => {
  const state = wsState({ workspaces: [structuredClone(WS), { ...structuredClone(WS), id: 'ws2' }] });
  const { box } = scanModels(state);
  page.answers['PUT /api/workspaces/ws1/scan-models'] = LOST;
  assert.match((await box.putWorkspaceScanModels('ws1', { scanModel: 'x' })).error, lost);
  page.answers['PUT /api/workspaces/ws1/scan-models'] = { status: 400, body: { error: 'no such model' } };
  assert.deepEqual(await box.putWorkspaceScanModels('ws1', { scanModel: 'x' }), { error: 'no such model' });
  page.answers['PUT /api/workspaces/ws1/scan-models'] = { workspace: { ...WS, scanModels: { scanModel: 'x' } } };
  assert.deepEqual(await box.putWorkspaceScanModels('ws1', { scanModel: 'x' }), { ok: true });
  assert.deepEqual(state.workspaces.map((w) => w.scanModels?.scanModel), ['x', undefined]);
});

function wizard(state, extra = {}) {
  const box = add('div');
  const host = {
    wizName: add('input', {}, box), wizImportPaste: add('textarea', {}, box), wizImportDeep: add('input', { type: 'checkbox' }, box), wizImportHint: add('p', {}, box), wizImportAdd: add('button', {}, box),
    wizImportPasteAdd: add('button', {}, box), wizImportList: add('div', {}, box), wizProjects: add('div', {}, box), wizSizeNote: add('p', {}, box), wizSelectAll: add('input', { type: 'checkbox' }, box),
    wizStep1Hint: add('p', {}, box), wizStartScan: add('button', {}, box),
  };
  const d = page.deps({
    ...known(state), localStorage: page.window.localStorage, loadProjects: async () => {}, claudeSignedOutHints: new Map(), scanEngineAsk: () => ({ when: () => false }), ...extra,
  });
  const wiz = createWorkspaceWizard({ host, deps: d.deps });
  return { ...d, host, wiz };
}
const FOUND = { candidates: [{ path: '/w/api', key: 'api-1', status: 'registered', name: 'api' }, { path: '/x/api', key: 'n1', status: 'new', name: 'api' }, { path: '/x/bad', status: 'problem', problem: 'not a repository' }], workspaceName: 'Shop' };

test('the wizard: found folders are ticked and named apart; one that cannot join is not; a lost look stores nothing and says try again', async () => {
  const state = wsState();
  const { wiz, host } = wizard(state);
  await wiz.enterWizard();
  page.answers['POST /api/workspaces/import-candidates'] = LOST;
  assert.equal(await wiz.importWizardPaths({ text: '/x' }), false);
  assert.match(host.wizImportHint.textContent, /could not be reached\. Try again/);
  assert.equal(host.wizImportAdd.disabled, false);
  page.answers['POST /api/workspaces/import-candidates'] = FOUND;
  assert.equal(await wiz.importWizardPaths({ text: '/x' }), true);
  assert.deepEqual(state.wizard.selectedPaths, ['/w/api', '/x/api']);
  assert.deepEqual(state.wizard.imports.map((r) => [r.name, r.status]), [['api', 'registered'], ['x-api', 'new'], ['bad', 'problem']]);
  assert.deepEqual([host.wizName.value, host.wizImportHint.textContent], ['Shop', 'Found 1 new, 1 already a project, 1 that can\'t join.']);
});

test('the wizard: an answer for a wizard the person has left changes nothing; two wizards keep their own', async () => {
  const state = wsState(); const other = wsState();
  const a = wizard(state); const b = wizard(other);
  a.wiz.resetWizard(); b.wiz.resetWizard();
  const [route, release] = held(FOUND);
  page.answers['POST /api/workspaces/import-candidates'] = route;
  const look = a.wiz.importWizardPaths({ text: '/x' });
  assert.equal(b.host.wizImportAdd.disabled, false);
  a.wiz.resetWizard();
  release();
  assert.equal(await look, false);
  assert.deepEqual([state.wizard.imports, state.wizard.selectedPaths, a.host.wizImportList.children.length, other.wizard.imports], [[], [], 0, []]);
});

test('the wizard: new folders become projects before the scan; one that did not stops it, and the Scan button comes back', async () => {
  const state = wsState();
  const { wiz, host, asked } = wizard(state);
  wiz.resetWizard();
  page.answers['POST /api/workspaces/import-candidates'] = FOUND;
  await wiz.importWizardPaths({ text: '/x' });
  page.answers['POST /api/projects/bulk'] = { results: [{ index: 0, status: 'skipped', reason: 'name taken' }] };
  await wiz.startWizardScan();
  assert.deepEqual([page.sent('POST').map(([u]) => u).at(-1), state.wizard.starting], ['/api/projects/bulk', false]);
  assert.match(host.wizStep1Hint.textContent, /not added as projects: \/x\/api \(name taken\)/);
  page.answers['POST /api/projects/bulk'] = { results: [{ index: 0, status: 'added', name: 'x-api' }] };
  page.answers['POST /api/workspaces/scan'] = LOST;
  await wiz.startWizardScan();
  assert.match(host.wizStep1Hint.textContent, lost);
  page.answers['POST /api/workspaces/scan'] = { runId: 'r1', workspaceId: 'ws9', projectNames: ['api', 'x-api'] };
  await wiz.startWizardScan();
  assert.equal(page.sent('POST').filter(([u]) => u === '/api/projects/bulk').length, 2, 'an added folder is not sent again');
  assert.deepEqual(page.sent('POST').at(-1)[1].projectPaths, ['/w/api', '/x/api']);
  assert.deepEqual(asked.find(([n]) => n === 'beginRun').slice(1), ['r1', '', 'Workspace scan: Shop', { workspaceId: 'ws9', workspaceName: 'Shop', projectNames: ['api', 'x-api'] }]);
});

test('the wizard: a folder refused because its name was taken meanwhile goes out under another name at the next Scan', async () => {
  const { wiz } = wizard(wsState());
  wiz.resetWizard();
  page.answers['POST /api/workspaces/import-candidates'] = { candidates: [{ path: '/x/pay', key: 'n1', status: 'new', name: 'pay' }, { path: '/x/web', key: 'n2', status: 'new', name: 'web' }], workspaceName: 'Shop' };
  await wiz.importWizardPaths({ text: '/x' });
  const somebodyElses = { key: 'pay-9', name: 'pay', path: '/other/pay', exists: true };
  page.answers['POST /api/projects/bulk'] = { projects: [...PROJECTS, somebodyElses], results: [{ index: 0, status: 'skipped', reason: 'name taken' }, { index: 1, status: 'added', name: 'web' }] };
  await wiz.startWizardScan();
  await wiz.startWizardScan();
  const sentNames = page.sent('POST').filter(([u]) => u === '/api/projects/bulk').map(([, body]) => body.projects.map((p) => p.name));
  assert.deepEqual(sentNames, [['pay', 'web'], ['x-pay']]);
});

const EDGE = { id: 'e1', from: 'api-1', to: 'ui-1', kind: 'http', display: 'GET /x', confidence: 'high', state: 'auto' };
const MAP = { map: { members: [{ key: 'api-1', name: 'api' }, { key: 'ui-1', name: 'ui' }], pairs: [] }, edges: [EDGE] };
function mapTab(state, id = 'ws1', extra = {}) {
  const screen = add('div');
  const sec = add('section', { className: 'pd-sec' }, screen);
  sec.dataset.sec = 'map'; sec.dataset.loaded = '1';
  const errors = [];
  const d = page.deps({ ...known(state), wsDetail: { id, screen }, refreshWorkspacesPage: async () => {}, setWdError: (_s, t) => errors.push(t), ...extra });
  return { ...d, sec, errors, tab: createMapTab({ deps: d.deps }) };
}

test('the map: the newest read wins; one that failed says why and offers no scan; another page\'s map is left alone', async () => {
  const state = wsState({ workspaces: [structuredClone(WS), { ...structuredClone(WS), id: 'ws2' }] });
  const a = mapTab(state); const b = mapTab(state, 'ws2');
  const [route, release] = held({ map: null, edges: [] });
  page.answers['GET /api/workspaces/ws1/map'] = route;
  a.tab.buildWdMap(a.sec, 'ws1');
  page.answers['GET /api/workspaces/ws1/map'] = MAP;
  await a.tab.refreshWdMap();
  release(); await page.settle();
  assert.ok(a.sec.querySelector('.wm-row[data-edge="e1"]'), 'the older, empty answer came last and is dropped');
  assert.equal(b.sec.children.length, 0);
  page.answers['GET /api/workspaces/ws1/map'] = LOST;
  await a.tab.refreshWdMap();
  assert.match(a.sec.querySelector('.wm-error').textContent, /could not be reached\. Try again/);
  const [late, letGo] = held(MAP);
  page.answers['GET /api/workspaces/ws1/map'] = late;
  const asked = a.tab.refreshWdMap();
  const next = add('div'); next.innerHTML = '<section class="pd-sec" data-sec="map" data-loaded=""></section>';
  a.deps.wsDetail = { id: 'ws2', screen: next, map: null };
  letGo(); await asked;
  assert.deepEqual([a.deps.wsDetail.map, next.firstChild.childNodes.length], [null, 0], 'the map of the workspace that was left');
});

test('the map: a refused verdict keeps the edge, says why and gives the button back; a gone edge reads the map again', async () => {
  const a = mapTab(wsState());
  page.answers['GET /api/workspaces/ws1/map'] = MAP;
  a.tab.buildWdMap(a.sec, 'ws1'); await page.settle();
  const btn = a.sec.querySelector('.wm-confirm');
  page.answers['PUT /api/workspaces/ws1/map/edges/e1'] = LOST;
  assert.equal(await a.tab.setWdEdgeState(btn, 'confirmed'), false);
  assert.match(a.errors.at(-1), /check what was changed/);
  assert.equal(btn.disabled, false);
  const reads = () => page.calls.filter((c) => c.method === 'GET').length;
  const before = reads();
  page.answers['PUT /api/workspaces/ws1/map/edges/e1'] = { status: 404, body: { error: 'no such edge' } };
  await a.tab.setWdEdgeState(btn, 'confirmed'); await page.settle();
  assert.deepEqual([a.errors.at(-1), reads()], ['no such edge', before + 1]);
  page.answers['PUT /api/workspaces/ws1/map/edges/e1'] = { ok: true };
  assert.equal(await a.tab.setWdEdgeState(a.sec.querySelector('.wm-confirm'), 'confirmed'), true);
  assert.deepEqual([a.errors.at(-1), page.sent('PUT').at(-1)[1]], ['', { state: 'confirmed' }]);
});

test('the map: what is typed in the add form outlives a new map; an unfinished edge is not sent', async () => {
  const a = mapTab(wsState());
  page.answers['GET /api/workspaces/ws1/map'] = MAP;
  a.tab.buildWdMap(a.sec, 'ws1'); await page.settle();
  const field = (n) => a.sec.querySelector(`.wm-add-form [name="${n}"]`);
  field('wm-display').value = 'typed';
  await a.tab.refreshWdMap();
  assert.equal(field('wm-display').value, 'typed');
  field('wm-to').value = field('wm-from').value;
  assert.equal(await a.tab.addWdManualEdge(a.sec.querySelector('.wm-add')), false);
  assert.equal(a.sec.querySelector('.wm-add-msg').textContent, 'Pick two different projects');
  assert.equal(page.sent('POST').length, 0);
});

function rescan(state, extra = {}) {
  const screen = add('div');
  screen.innerHTML = '<div class="pd-error" hidden></div><button class="ws-rescan"></button><section class="wd-members"></section>';
  const sent = [];
  const d = page.deps({
    ...known(state), runs: new Map(), tpCache: { at: 5 }, wsDetail: { id: 'ws1', screen }, scanEngineAsk: () => ({ when: () => false }), scanModelPrompt: async () => null,
    putWorkspaceScanModels: async () => ({ ok: true }), ...extra,
  });
  state.ws = { readyState: 1, send: (m) => sent.push(JSON.parse(m)) };
  const box = createWorkspaceRescan({ host: { pluginModalActions: add('div') }, deps: d.deps });
  return { ...d, screen, sent, box, label: () => screen.querySelector('.wd-rescan .status-label')?.textContent, error: () => screen.querySelector('.pd-error').textContent };
}

test('the re-scan box: a followed run is asked for once, its end is shown, another run\'s end is not; two pages follow their own', () => {
  const a = rescan(wsState()); const b = rescan(wsState());
  a.box.trackWsRescan('ws1', { runId: 'r1' }); a.box.trackWsRescan('ws1', { runId: 'r1' });
  assert.deepEqual([a.sent, b.sent, b.box.wsRescans.size], [[{ type: 'subscribe', runId: 'r1' }], [], 0]);
  a.box.endWsRescan('ws1', 'done', 'r2');
  assert.equal(a.box.wsRescans.get('ws1').state, 'running');
  a.box.endWsRescan('ws1', 'done', 'r1');
  assert.deepEqual([a.label(), b.label()], ['Workspace re-scanned', undefined]);
  a.box.trackWsRescan('ws1', { runId: 'r3', paused: true });
  assert.equal(a.sent.length, 1, 'a paused run has nothing to follow yet');
  a.box.resumeWsRescan('ws1', 'r4');
  assert.deepEqual([a.sent.at(-1), a.label()], [{ type: 'subscribe', runId: 'r4' }, 'Members changed: re-scanning the workspace']);
});

test('Re-scan: a scan without a model asks for one, saves it and goes again; a lost answer is said and the button comes back', async () => {
  const state = wsState();
  const a = rescan(state, { scanModelPrompt: async () => ({ scanModel: 'claude-x' }) });
  page.answers['POST /api/workspaces/metrics-scan'] = LOST;
  let asks = 0;
  page.answers['POST /api/workspaces/ws1/scan'] = (call) => (call.body.models ? { runId: 'r1' } : (asks++, { status: 428, body: { code: 'SCAN_MODEL_REQUIRED', error: 'pick one' } }));
  await a.box.rescanWorkspace(state.workspaces[0]);
  assert.deepEqual([asks, a.asked.find(([n]) => n === 'beginScanRun').slice(1), a.error()], [1, [{ runId: 'r1' }, 'Shop'], '']);
  page.answers['POST /api/workspaces/ws1/scan'] = LOST;
  await a.box.rescanWorkspace(state.workspaces[0]);
  assert.match(a.error(), lost);
  assert.equal(a.screen.querySelector('.ws-rescan').disabled, false);
});

test('removing a member: the way to re-scan is asked with the server\'s advice; a refusal is said on the page and the members stay', async () => {
  const state = wsState();
  const asks = [];
  const a = rescan(state, { confirmModal: async (q) => { asks.push(q); return { ok: true, choice: 'none' }; } });
  page.answers['GET /api/workspaces/ws1/members/remove-impact'] = { recommendation: { level: 'none', reason: 'Nothing points at it.', partialAvailable: false } };
  page.answers['POST /api/workspaces/ws1/members'] = { status: 409, body: { error: 'a run is live' } };
  await a.box.removeWsMember('ws1', '/w/docs');
  assert.deepEqual([asks[0].choices.value, asks[0].choices.options.find((o) => o.value === 'partial').disabled], ['none', true]);
  assert.deepEqual([a.error(), state.workspaces[0].projectPaths.length, page.sent('POST').at(-1)[1]], ['a run is live', 3, { remove: '/w/docs', rescan: 'none' }]);
  page.answers['GET /api/workspaces/ws1/members/remove-impact'] = LOST;
  page.answers['POST /api/workspaces/ws1/members'] = { workspace: { ...WS, projectPaths: ['/w/api', '/w/ui'] }, rescan: { mode: 'none' } };
  await a.box.removeWsMember('ws1', '/w/docs');
  assert.equal(asks[1].choices.value, 'full', 'no advice: the full scan is picked');
  assert.deepEqual([state.workspaces[0].projectPaths.length, a.box.wsRescans.get('ws1').state, a.error()], [2, 'pruned', '']);
});

test('removing a member: every Remove is off while the advice is awaited, and a page that was left asks nothing', async () => {
  const asks = [];
  const a = rescan(wsState(), { confirmModal: async (q) => { asks.push(q); return { ok: false }; } });
  const btns = [false, false, true].map((disabled) => add('button', { className: 'wd-member-remove', disabled }, a.screen));
  const off = () => btns.map((b) => b.disabled);
  const advice = { recommendation: { level: 'full', reason: 'A re-scan is under way.', partialAvailable: false } };
  for (const [left, asked] of [['', 1], ['ws2', 1], ['ws1', 1]]) {
    a.deps.wsDetail = { id: 'ws1', screen: a.screen };
    const [late, release] = held(advice);
    page.answers['GET /api/workspaces/ws1/members/remove-impact'] = late;
    const done = a.box.removeWsMember('ws1', '/w/docs');
    assert.deepEqual(off(), [true, true, true]);
    if (left) a.deps.wsDetail = { id: left, screen: a.screen };
    release(); await done;
    assert.deepEqual([off(), asks.length], [[false, false, true], asked], 'one that was off before stays off');
  }
});

function overview(state, extra = {}) {
  const screen = add('div');
  screen.innerHTML = '<div class="pd-error" hidden></div>';
  const sec = add('section', { className: 'pd-sec' }, screen);
  sec.dataset.sec = 'overview'; sec.dataset.loaded = '1';
  const wsDetail = { id: 'ws1', screen };
  const d = page.deps({
    ...known(state), wsDetail, wsRescans: new Map(), wsRouteResults: new Map(), wsParamFor, hdMarkdown: { isReady: () => true }, bindMarkdown: (host, text) => { host.textContent = text; },
    bindMarkdownReady: async () => true, loadTmScopes: async () => ({ workspaces: [] }), ...extra,
  });
  return { ...d, screen, sec, wsDetail, box: createWorkspaceOverview({ deps: d.deps }) };
}

test('the overview: the last two members cannot be removed; an open description editor is not drawn over, and is told of a change', () => {
  const state = wsState();
  const a = overview(state); const b = overview(wsState({ workspaces: [{ ...structuredClone(WS), projectPaths: ['/w/api', '/w/ui'], projectKeys: ['api-1', 'ui-1'], exists: [true, true] }] }));
  a.box.buildWdOverview(a.sec, 'ws1'); b.box.buildWdOverview(b.sec, 'ws1');
  const removable = (s) => [...s.querySelectorAll('.wd-member-remove')].map((x) => !x.disabled);
  assert.deepEqual([removable(a.sec), removable(b.sec)], [[true, true, true], [false, false]]);
  a.sec.querySelector('.ws-desc-edit').hidden = false;
  a.wsDetail.editBase = 'Old words';
  a.sec.querySelector('.ws-desc-input').value = 'mine';
  state.workspaces[0].description = 'New words';
  a.box.refreshWdOverview();
  assert.equal(a.sec.querySelector('.ws-desc-input').value, 'mine');
  assert.match(a.screen.querySelector('.pd-error').textContent, /description changed while you were editing/);
  a.sec.querySelector('.ws-desc-edit').hidden = true;
  a.box.refreshWdOverview();
  assert.equal(a.sec.querySelector('.ws-desc-view').textContent, 'New words');
});

test('the overview: when the markdown reader arrives late, the description is drawn anew and an open editor keeps what was typed', async () => {
  const reader = { ready: false };
  const [bundle, arrive] = held(true);
  const { box, sec } = overview(wsState(), {
    hdMarkdown: { isReady: () => reader.ready }, bindMarkdownReady: bundle,
    bindMarkdown: (host, text) => { host.textContent = reader.ready ? `formatted: ${text}` : text; host.classList.toggle('artifact-markdown', reader.ready); },
  });
  box.buildWdOverview(sec, 'ws1');
  sec.querySelector('.ws-desc-edit').hidden = false;
  sec.querySelector('.ws-desc-input').value = 'half a sentence';
  assert.equal(sec.querySelector('.ws-desc-view').textContent, 'Old words');
  reader.ready = true;
  arrive(); await page.settle();
  assert.equal(sec.querySelector('.ws-desc-view').textContent, 'formatted: Old words');
  assert.deepEqual([sec.querySelector('.ws-desc-edit').hidden, sec.querySelector('.ws-desc-input').value], [false, 'half a sentence']);
});

test('the metrics home: a refused save stays in the window with its reason; a saved one closes it and reads the rows again', async () => {
  const opened = [];
  const a = overview(wsState(), {
    loadTmScopes: async () => ({ workspaces: [{ id: 'ws1', projectPaths: WS.projectPaths, home: { state: 'unset' }, members: [] }] }),
    pluginModal: (title, body, actions) => { const m = add('div', { id: 'plugin-modal' }); m.append(body); opened.push(Object.fromEntries(actions.map(([l, , fn]) => [l, fn]))); },
  });
  page.answers['POST /api/workspaces/metrics-scan'] = { members: [{ path: '/w/api', name: 'api', state: 'ok' }] };
  await a.box.openWsHomeSheet('ws1');
  page.answers['PATCH /api/workspaces/ws1'] = LOST;
  await opened[0]['Clear home']();
  assert.match(page.$('.tm-home-err').textContent, lost);
  assert.equal(a.names().includes('closePluginModal'), false);
  page.answers['PATCH /api/workspaces/ws1'] = { ok: true };
  await opened[0]['Clear home']();
  assert.deepEqual([a.names().includes('closePluginModal'), a.asked.at(-1)], [true, ['paintWsMetricsRows', true]]);
});

test('a workspace address: its id and tab; the overview is written without a tab', () => {
  assert.deepEqual([parseWsParam(''), parseWsParam('ws1'), parseWsParam('ws1/map'), parseWsParam('ws1/nope')], [null, { id: 'ws1', tab: 'overview' }, { id: 'ws1', tab: 'map' }, { id: 'ws1', tab: 'overview' }]);
  assert.deepEqual([wsParamFor('ws1'), wsParamFor('ws1', 'map')], ['ws1', 'ws1/map']);
});

function view(state, extra = {}) {
  const shell = add('div');
  const list = add('div', { className: 'ws-screen-list' }, shell);
  const detail = add('div', {}, shell);
  if (!byId('ws-detail-tpl')) {
    const tpl = add('template', { id: 'ws-detail-tpl' });
    tpl.innerHTML = `<div class="pd"><div class="pd-row1"><button class="pd-back"></button><h1 class="pd-title"></h1><span class="ws-stale"></span></div><div class="pd-meta"><small class="ws-projects"></small></div>
      <button class="ws-rescan"></button><button class="ws-scan-model"><span class="ws-scan-model-label"></span></button><button class="ws-delete"></button><div class="pd-error" hidden></div><div class="pd-tabs"></div><div class="pd-sections"></div></div>`;
  }
  const router = { currentShownView: 'workspaces' };
  const d = page.deps({
    ...known(state), router, localStorage: page.window.localStorage, askPanel: null, gs: { status: null }, howItWorks: {}, claudeSignedOutHints: new Map(), runs: new Map(), tpCache: { at: 0 },
    parseHash: () => ['workspaces', ''], currentView: () => 'workspaces', peekTmScopes: () => null, loadTmScopes: async () => ({ workspaces: [] }), syncCheckedNodes: () => page.document.createElement('span'), detailTabsOf: () => null, ...extra,
  });
  return { ...d, router, list, view: createWorkspacesView({ host: { wsList: list, wsShell: shell, wsDetail: detail, wsMsg: add('p') }, deps: d.deps }) };
}
const listOf = (...ids) => ({ workspaces: ids.map((id) => ({ ...structuredClone(WS), id, name: id })) });

test('the Workspaces page: an entry a newer one overtook, or one that ends on another page, draws nothing; two pages keep their own', async () => {
  const state = wsState({ workspaces: [] });
  const a = view(state); const b = view(wsState({ workspaces: [] }));
  const [route, release] = held(listOf('old'));
  page.answers['GET /api/workspaces'] = route;
  const older = a.view.load();
  page.answers['GET /api/workspaces'] = listOf('ws1', 'ws2');
  await a.view.load();
  assert.equal(a.list.querySelectorAll('.ws-item').length, 2);
  const drawn = a.list.firstChild;
  release(); await older;
  assert.deepEqual([a.list.firstChild === drawn, b.list.children.length], [true, 0]);
  const left = a.view.load();
  a.router.currentShownView = 'runs';
  await left;
  assert.equal(a.list.firstChild, drawn);
});

test('the Workspaces page: a remembered workspace that is gone is forgotten; an open one that is gone closes with a word', async () => {
  const state = wsState({ runTarget: 'workspace', selectedWorkspaceId: 'gone' });
  const a = view(state);
  page.window.localStorage.setItem('worca-cc.lastWorkspace', 'gone');
  page.answers['GET /api/workspaces'] = listOf('ws1');
  await a.view.load();
  assert.deepEqual([page.window.localStorage.getItem('worca-cc.lastWorkspace'), state.selectedWorkspaceId], [null, '']);
  assert.deepEqual(a.asked.filter(([n]) => n === 'setRunTarget'), [['setRunTarget', 'project']]);
  a.view.show('ws1', { instant: true });
  assert.equal(a.view.wsDetail.id, 'ws1');
  page.answers['GET /api/workspaces'] = { workspaces: [] };
  await a.view.refreshWorkspacesPage();
  assert.deepEqual(a.asked.filter(([n]) => n === 'showView').at(-1), ['showView', 'workspaces', '']);
  a.view.destroy();
  assert.equal(a.view.wsDetail, null);
});
