import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { openTypedForm } from './helpers/popups.mjs';
import { held, usePage, LOST } from './helpers/fake-host.mjs';
import { checkRows } from './helpers/rows.mjs';
import { waitFor } from './helpers/wait.mjs';
import { makeRecord } from './fixtures/team-metrics/records.mjs';
import { closeTlPopover, createMetricsView, tmPost } from '../ui/public/team-metrics/metrics-page.mjs';
import { createPolicyView } from '../ui/public/team-policy/policy-page.mjs';
import { createGuardrailPicker } from '../ui/public/new-run/guardrail-picker.mjs';
import { createPolicyLine, isBaseRefusal } from '../ui/public/team-policy/policy-line.mjs';
import { createRequiredPlugins } from '../ui/public/team-policy/required-plugins.mjs';
import { createDetailTabs } from '../ui/public/run-page/detail-tabs.mjs';
import { UNREACHABLE_DETAIL, UNREACHABLE_READ } from '../ui/public/action-errors.mjs';

const page = usePage({ beforeEach, afterEach });
const $ = (sel) => page.$(sel);
const text = (sel) => $(sel)?.textContent ?? null;
const toasts = () => [...page.document.querySelectorAll('.toast')].map((t) => t.textContent);
const reads = (path) => page.calls.filter((c) => c.method === 'GET' && c.url.split('?')[0] === path).length;
const change = (node, value) => { if (value !== undefined) node.value = value; node.dispatchEvent(new page.window.Event('change', { bubbles: true })); };

const scope = (key) => ({ id: `project:${key}`, label: `acme/${key}`, name: key });
const scopesOf = (...keys) => ({ projects: keys.map((key) => ({ key, name: key, slug: `acme/${key}` })), workspaces: [], scopes: { projects: keys.map(scope), workspaces: [] }, homes: [], requirements: [], anyEnabled: true });

const METRICS = `<section data-view="team-metrics"><div id="tm-tabs"><button data-tm-tab="overview"></button><button data-tm-tab="timeline"></button></div>
  <select id="tm-scope"></select><div id="tm-range"><button data-range="this-month"></button><button data-range="all"></button><button data-range="custom"></button></div><div id="tm-custom"></div>
  <span id="tm-sync"></span><select id="tm-tag"></select><div id="tm-filters"></div><div id="tm-body"></div><div id="tm-timeline"></div><div id="tm-tip"></div></section>`;
const metricsOf = (key, ...records) => ({ scope: { kind: 'project', id: key, name: key, home: `acme/${key}` }, records, refresh: {}, pending: 0 });
const now = () => new Date().toISOString();
function metricsRig({ view = 'team-metrics', localStorage = page.window.localStorage } = {}) {
  page.body(METRICS);
  const { deps } = page.deps({ localStorage, currentView: () => view, storedChoice: (_key, _all, fallback) => fallback, loadAllTagDims: async () => [] });
  const metrics = createMetricsView({ deps });
  metrics.wire();
  Object.assign(page.answers, {
    'GET /api/team-metrics/scopes': scopesOf('one', 'two'),
    'GET /api/team-metrics': ({ url }) => metricsOf(new URLSearchParams(url.split('?')[1]).get('scope').slice(8), makeRecord({ id: 'r1', startedAt: now(), title: 'Shown run' })),
  });
  return { metrics, go: (v) => { view = v; } };
}

test('the scopes of a team: one request for several askers, kept a while; a change asks anew and an older answer never lands on it', async () => {
  const askers = {
    '/api/team-metrics/scopes': () => { page.body(METRICS); return createMetricsView({ deps: page.deps({ localStorage: page.window.localStorage, storedChoice: () => 'overview' }).deps }).loadTmScopes; },
    '/api/policy/scopes': () => createPolicyView({ host: {}, deps: page.deps({ localStorage: page.window.localStorage }).deps }).loadTpScopes,
  };
  await checkRows(Object.entries(askers).map(([url, make]) => ({ name: url, run: async () => {
    const load = make();
    const keys = (d) => d.projects.map((p) => p.key);
    const [older, release] = held(scopesOf('old'));
    page.answers[`GET ${url}`] = older;
    const first = load();
    assert.equal(load() instanceof Promise, true);
    await page.settle(2);
    assert.equal(reads(url), 1, 'a second asker joins the request that is out');
    page.answers[`GET ${url}`] = scopesOf('new');
    const changed = load({ force: true });
    await page.settle(2);
    assert.equal(reads(url), 2, 'after a change it never joins the request that is out');
    assert.deepEqual(keys(await changed), ['new']);
    release();
    await first;
    assert.deepEqual(keys(await load()), ['new'], 'the older answer is not kept');
    assert.equal(reads(url), 2);
    page.answers[`GET ${url}`] = LOST;
    assert.deepEqual(keys(await load({ force: true })), ['new'], 'without an answer, what was read last still stands');
    page.answers[`GET ${url}`] = { status: 500, body: { error: 'x' } };
    assert.deepEqual(keys(await load({ force: true })), []);
    page.calls.length = 0;
  } })));
});

test('team metrics: the numbers of the scope left behind never land under the new one', async () => {
  const { metrics } = metricsRig();
  await metrics.load();
  assert.equal($('#tm-scope').value, 'project:one');
  assert.match(text('#tm-body'), /Shown run/);
  const [slow, release] = held(metricsOf('two'));
  page.answers['GET /api/team-metrics?scope=project%3Atwo&range=all&aggregate=0&defer=1'] = slow;
  change($('#tm-scope'), 'project:two');
  await page.settle(4);
  assert.doesNotMatch(text('#tm-body'), /Shown run/, 'a skeleton, not the numbers of the other scope');
  change($('#tm-scope'), 'project:one');
  await page.settle(4);
  release(); await page.settle(4);
  assert.equal(metrics.tmState.data.scope.id, 'one');
  assert.equal(page.window.localStorage.getItem('worca.teamMetrics.scope'), 'project:one');
});

test('team metrics: an older load that ends late, without a scope or with a failure, leaves the numbers of the newer one', async () => {
  await checkRows([['GET /api/team-metrics/scopes', scopesOf()], ['GET /api/team-metrics', LOST]].map(([slow, end]) => ({ name: slow, run: async () => {
    const { metrics } = metricsRig();
    const quick = page.answers[slow];
    const [late, release] = held(end);
    page.answers[slow] = late;
    const older = metrics.load();
    await page.settle(3);
    page.answers[slow] = quick;
    await metrics.load();
    assert.match(text('#tm-body'), /Shown run/);
    release(); await older;
    assert.match(text('#tm-body'), /Shown run/);
  } })));
});

test('team metrics: with a browser storage that takes nothing more, the page loads and its Timeline changes its grouping', async () => {
  const { metrics } = metricsRig({ localStorage: { getItem: () => null, setItem() { throw new Error('storage is full'); }, removeItem() {} } });
  await metrics.load();
  assert.match(text('#tm-body'), /Shown run/);
  metrics.tmState.tab = 'timeline';
  metrics.applyTmTab(); await page.settle(4);
  page.click($('[data-tl-mode="people"]')); await page.settle(4);
  assert.equal($('[data-tl-mode="people"]').getAttribute('aria-pressed'), 'true');
});

test('team metrics: a load that failed says why and keeps no numbers; no scope shows how to start', async () => {
  const { metrics } = metricsRig();
  await metrics.load();
  page.answers['GET /api/team-metrics'] = LOST;
  await metrics.load();
  assert.equal(text('#tm-body'), `Could not load team metrics: ${UNREACHABLE_READ}`);
  assert.deepEqual([metrics.tmState.data, metrics.tmState.cache.size], [null, 0]);
  page.answers['GET /api/team-metrics/scopes'] = scopesOf();
  await metrics.load();
  assert.equal($('#tm-sync').hidden, true);
  assert.doesNotMatch(text('#tm-body'), /Could not load/);
});

test('team metrics: the Timeline asks for pull requests once per run; Refresh asks again and drops an answer still on its way', async () => {
  const { metrics } = metricsRig();
  const asked = () => page.sent('POST').filter(([url]) => url === '/api/team-metrics/prs').length;
  page.answers['GET /api/team-metrics/pr-events'] = { prs: [] };
  const [slow, release] = held({ prs: { r1: [] }, status: { gh: 'old' } });
  page.answers['POST /api/team-metrics/prs'] = slow;
  metrics.tmState.tab = 'timeline';
  await metrics.load();
  await page.settle(4);
  assert.equal(asked(), 1);
  await metrics.loadTeamMetricsView({ refresh: true });
  page.answers['POST /api/team-metrics/prs'] = () => (asked() > 5 ? new Promise(() => {}) : LOST);
  release(); await page.settle(6);
  const prs = metrics.tmState.prs.get('project:one');
  assert.equal(prs.status.worcaError, UNREACHABLE_READ, 'a lookup changes nothing, so there is nothing to check');
  assert.notEqual(prs.status.gh, 'old', 'the first answer was asked for before the Refresh');
  metrics.applyTmTab(); await page.settle(4);
  metrics.applyTmTab(); await page.settle(4);
  assert.equal(asked(), 2, 'a lookup that failed is not asked again by a repaint');
});

test('team metrics: Push now says what went wrong; a page that was closed paints no late answer and hears no resize', async () => {
  const { metrics } = metricsRig();
  page.answers['POST /api/x'] = { ok: true };
  assert.equal(await tmPost('/api/x'), null);
  page.answers['POST /api/x'] = { status: 409, body: { error: 'nothing to push' } };
  assert.equal(await tmPost('/api/x'), 'nothing to push');
  await metrics.load();
  $('#tm-body').insertAdjacentHTML('beforeend', '<button class="tm-push-now">Push now</button>');
  page.answers['POST /api/team-metrics/flush'] = LOST;
  page.click($('.tm-push-now')); await page.settle(6);
  assert.match(toasts().join(), /It may not have been pushed/);
  assert.ok(toasts().join().includes(UNREACHABLE_DETAIL));
  const [slow, release] = held(metricsOf('one'));
  page.answers['GET /api/team-metrics'] = slow;
  const late = metrics.load();
  await page.settle(3);
  const calendar = $('#tm-timeline'); const wider = (width) => { Object.defineProperty(calendar, 'clientWidth', { value: width, configurable: true }); page.window.dispatchEvent(new page.window.Event('resize')); };
  metrics.tmState.data = metricsOf('one'); metrics.tmState.tab = 'timeline'; calendar.hidden = false;
  wider(900);
  $('#tm-body').textContent = 'left'; calendar.textContent = 'left';
  metrics.destroy();
  release(); await late;
  assert.equal(text('#tm-body'), 'left');
  await new Promise((r) => { setTimeout(r, 200); });
  assert.equal(calendar.textContent, 'left', 'the repaint that was due is dropped');
  wider(700);
  await new Promise((r) => { setTimeout(r, 200); });
  assert.equal(calendar.textContent, 'left');
});

test('team metrics: the calendar follows the width of its card, and two pages keep their own scope and answers', async () => {
  const { metrics } = metricsRig();
  metrics.tmState.tab = 'timeline';
  page.answers['POST /api/team-metrics/prs'] = { prs: {}, status: {} };
  page.answers['GET /api/team-metrics/pr-events'] = { prs: [] };
  await metrics.load(); await page.settle(4);
  Object.defineProperty($('#tm-timeline'), 'clientWidth', { value: 900, configurable: true });
  const before = $('#tm-timeline').firstElementChild;
  page.window.dispatchEvent(new page.window.Event('resize'));
  await waitFor(() => $('#tm-timeline').firstElementChild !== before, 'the calendar is drawn at the new width');
  const other = createMetricsView({ deps: page.deps({ localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, storedChoice: () => 'overview' }).deps });
  assert.deepEqual([other.tmState.scopeId, other.tmState.data, other.tmState.cache.size, other.tmState.prs.size, other.peekTmScopes()], ['', null, 0, 0, null]);
  closeTlPopover();
  metrics.destroy();
});

const policyOf = (key, over = {}) => ({ scope: { kind: 'project', id: key, name: key }, policy: { home: `acme/${key}`, sha: '3f2a1bc0', doc: { schema: 1, title: `Policy of ${key}`, fields: {} } }, rows: [], requirements: [], blockedPlugins: [], registry: [], canPublish: true, ...over });
function policyRig(known = {}) {
  page.body(`<section data-view="team-policy"><select id="tp-scope"></select><span id="tp-sync"></span><div id="tp-body"></div></section>
    <div id="plugin-modal"><div id="plugin-modal-body"></div><button class="tp-enable-submit"></button></div><div id="caps"></div>`);
  const host = { tpBody: $('#tp-body'), tpScope: $('#tp-scope'), tpSync: $('#tp-sync'), teamCapsReadout: $('#caps') };
  const dialogs = [];
  const { deps, asked, names } = page.deps({
    localStorage: page.window.localStorage, state: { models: [{ id: 'm1' }] }, initDetailTabs: createDetailTabs().initDetailTabs, pluginsViewMarketplaces: [],
    pluginModal: (title, body, actions, opts) => { dialogs.push({ title, body, press: (label) => actions.find((a) => a[0] === label)[2](), busy: opts?.busy }); $('#plugin-modal-body').replaceChildren(body); }, ...known,
  });
  const policy = createPolicyView({ host, deps });
  policy.wire();
  Object.assign(page.answers, { 'GET /api/policy/scopes': scopesOf('one', 'two'), 'GET /api/policy': ({ url }) => policyOf(new URLSearchParams(url.split('?')[1]).get('scope').slice(8)) });
  return { policy, dialogs, asked, names, host };
}

test('team policy: the policy of the scope on screen, never of the one left; a failure says why; a closed page paints nothing', async () => {
  const { policy } = policyRig();
  await policy.load();
  assert.equal(text('.tp-head-title'), 'Policy of one');
  const [slow, release] = held(policyOf('two'));
  page.answers['GET /api/policy?scope=project%3Atwo'] = slow;
  const older = policy.load('project:two');
  await page.settle(3);
  await policy.load('project:one');
  release(); await older;
  assert.equal(text('.tp-head-title'), 'Policy of one');
  page.answers['GET /api/policy'] = LOST;
  await policy.load();
  assert.equal(text('#tp-body'), `Could not load the team policy: ${UNREACHABLE_READ}`);
  page.answers['GET /api/policy'] = { status: 409, body: { error: 'the home is stale' } };
  await policy.load();
  assert.equal(text('#tp-body'), 'Could not load the team policy: the home is stale');
  page.answers['GET /api/policy'] = policyOf('one');
  const late = policy.load();
  policy.destroy();
  await late;
  assert.equal($('.tp-head-title'), null);
  page.answers['GET /api/policy/scopes'] = scopesOf();
  await policy.load();
  assert.equal($('#tp-sync').hidden, true);
});

test('team policy: Set up sends one request a press, keeps the dialog on a refusal, and opens the new home once it is there', async () => {
  const { policy, dialogs, names } = policyRig();
  await policy.openPolicyEnableDialog('one');
  assert.equal(dialogs[0].title, 'Set up team policy');
  const [slow, release] = held({ status: 409, body: { error: 'push refused', stderr: 'remote: no\n', hint: 'ask an admin' } });
  page.answers['POST /api/projects/one/policy/enable'] = slow;
  const first = dialogs[0].press('Create and enable');
  assert.equal(dialogs[0].busy(), true, 'nothing closes the dialog before the answer');
  assert.equal(await dialogs[0].press('Create and enable'), false);
  release(); assert.equal(await first, false);
  assert.equal(page.sent('POST').length, 1);
  assert.equal(text('.tm-enable-err'), 'push refused · remote: no · ask an admin');
  page.answers['POST /api/projects/one/policy/enable'] = LOST;
  await dialogs[0].press('Create and enable');
  assert.equal(text('.tm-enable-err'), UNREACHABLE_DETAIL);
  assert.ok(!names().includes('closePluginModal'));
  page.answers['POST /api/projects/one/policy/enable'] = { action: 'created' };
  assert.equal(await dialogs[0].press('Create and enable'), true);
  assert.ok(names().includes('closePluginModal'));
  assert.equal(page.window.location.hash, '#team-policy/project:one');
});

test('team policy: the home of a workspace is one write a press; a lost answer says what to check', async () => {
  const { policy, dialogs } = policyRig();
  page.answers['GET /api/policy/scopes'] = { ...scopesOf('one'), workspaces: [{ id: 'w1', name: 'W', members: [{ path: '/one', slug: 'acme/one', state: 'home' }, { path: '/two', slug: 'acme/two', state: 'none' }] }] };
  await policy.openWsPolicyHomeSheet('w1');
  assert.deepEqual([...page.document.querySelectorAll('input[name="tp-home"]')].map((r) => r.disabled), [false, true]);
  $('input[value="/one"]').checked = true;
  page.answers['PATCH /api/workspaces/w1'] = LOST;
  const out = dialogs[0].press('Use this home');
  await dialogs[0].press('Clear home');
  await out;
  assert.deepEqual(page.sent('PATCH'), [['/api/workspaces/w1', { policyProject: '/one' }]]);
  assert.equal(text('.tm-enable-err'), UNREACHABLE_DETAIL);
});

test('team policy: Publish checks first and stores nothing past a refusal; a check that got no answer changed nothing', async () => {
  const { policy } = policyRig();
  await policy.load();
  const edit = async () => { page.click($('.tp-edit')); await page.settle(8); };
  const publish = async () => { page.click($('.tp-publish')); await page.settle(4); };
  await edit();
  page.answers['POST /api/policy/validate'] = LOST;
  await publish();
  assert.equal(text('.tp-msg'), UNREACHABLE_READ);
  page.answers['POST /api/policy/validate'] = { ok: false, warnings: ['cap must be a number'] };
  await publish();
  assert.equal(text('.tp-msg'), 'cap must be a number');
  assert.equal(page.sent('PUT').length, 0);
  page.answers['POST /api/policy/validate'] = { ok: true };
  page.answers['PUT /api/policy'] = LOST;
  await publish();
  assert.equal(text('.tp-msg'), UNREACHABLE_DETAIL);
  page.answers['PUT /api/policy'] = { sha: 'abcdef123' };
  await publish(); await page.settle(6);
  assert.match(toasts().join(), /Policy published/);
  assert.equal($('.tp-publish'), null, 'back to reading');
});

test('team policy: the lists of the editor that come late do not open it over a page that moved on; a failed Check now says so', async () => {
  const { policy } = policyRig();
  await policy.load();
  const [slow, release] = held({ plugins: [] });
  page.answers['GET /api/plugins'] = slow;
  page.click($('.tp-edit')); await page.settle(4);
  await policy.load();
  release(); await page.settle(6);
  assert.equal($('.tp-publish'), null);
  $('#tp-sync').innerHTML = '<button class="tp-check-now"></button>';
  page.answers['POST /api/policy/discover'] = LOST;
  page.click($('.tp-check-now')); await page.settle(6);
  assert.match(toasts().join(), /Check failed/);
  assert.ok(toasts().join().includes(UNREACHABLE_READ));
  assert.equal(policy.tpState.checking, false);
});

test('team policy: Edit in the scope opened since keeps its own editor when the lists of the first Edit come late', async () => {
  const { policy } = policyRig();
  await policy.load();
  const [slow, release] = held({ plugins: [] });
  page.answers['GET /api/plugins'] = slow;
  page.click($('.tp-edit')); await page.settle(4);
  await policy.load('project:two');
  page.answers['GET /api/plugins'] = { plugins: [] };
  page.click($('.tp-edit')); await page.settle(8);
  assert.equal($('.tp-title').value, 'Policy of two');
  release(); await page.settle(8);
  assert.equal($('.tp-title').value, 'Policy of two');
});

test('team policy: the caps of every home beside the person\'s own limits, the tightest on the label; two pages share nothing', async () => {
  const { policy, host } = policyRig();
  const caps = (value) => ({ pipeline: { kind: 'soft', value }, total: null, resetPeriod: 'weekly' });
  page.body('<div class="label-row"><label for="budgetPerPipeline">x</label></div>');
  page.document.body.append(host.teamCapsReadout);
  page.answers['GET /api/policy/scopes'] = { ...scopesOf('one'), homes: [{ slug: 'acme/one', caps: caps(20) }, { slug: 'acme/two', caps: caps(8) }] };
  await policy.paintTeamCapsReadout(true);
  await policy.paintTeamCapsReadout(true);
  assert.equal(page.document.querySelectorAll('.team-readout-row').length, 2);
  assert.equal(page.document.querySelectorAll('.team-chip').length, 1, 'painted again, not twice');
  assert.match(text('.team-chip'), /\$8/);
  const other = createPolicyView({ host: {}, deps: page.deps({ localStorage: page.window.localStorage }).deps });
  assert.deepEqual([other.tpCache.data, other.tpState.data, other.wsPolicyRouteResults.size], [null, null, 0]);
});

function lineRig({ known = {}, state = {} } = {}) {
  page.body(`<div id="line" hidden></div><div id="hint" hidden></div><div id="field" hidden><button id="label"></button><div id="pop"></div></div>
    <select id="guard"><option value="permissive">P</option><option value="normal">N</option></select><div id="tm-body"><div class="tm-kpis"></div></div>`);
  const st = { runTarget: 'project', projects: [{ path: '/one', key: 'one' }], models: [], config: { steps: {} }, mcpOptOut: [], engine: 'claude', guardrailsId: 'permissive', guardrailsDefault: 'permissive', workflowId: 'wf_default', ...state };
  let project = '/one';
  const host = { policyLine: $('#line'), engineMcpjsonHint: $('#hint'), mcpRunsField: $('#field'), mcpRunsLabel: $('#label'), mcpRunsPop: $('#pop'), guardrailsSelect: $('#guard') };
  const { deps, asked } = page.deps({ state: st, currentView: () => 'new', selectedProjectPath: () => project, tmState: { scopeId: 'project:one' }, runs: new Map(), ...known });
  return { line: createPolicyLine({ host, deps }), state: st, asked, pick: (p) => { project = p; } };
}
const debounced = async () => { await new Promise((r) => { setTimeout(r, 170); }); await page.settle(4); };
const NOTES = { policy: { home: 'acme/one', caps: null }, notes: [] };

test('the policy line: a burst of changes asks once; an answer for the project left, a lost one, or no project shows none', async () => {
  const { line, pick } = lineRig();
  page.answers['GET /api/policy/notes'] = NOTES;
  for (let i = 0; i < 4; i++) line.schedulePolicyLine();
  await debounced();
  assert.equal(reads('/api/policy/notes'), 1);
  assert.match(text('#line'), /acme\/one/);
  const [slow, release] = held(NOTES);
  page.answers['GET /api/policy/notes'] = slow;
  line.schedulePolicyLine(); await debounced();
  pick('');
  line.schedulePolicyLine(); await debounced();
  assert.equal($('#line').hidden, true);
  release(); await page.settle(4);
  assert.equal($('#line').hidden, true, 'it answered for a project that is no longer picked');
  pick('/one');
  page.answers['GET /api/policy/notes'] = LOST;
  line.schedulePolicyLine(); await debounced();
  assert.equal($('#line').hidden, true);
});

test('the policy line: the team\'s guardrails are picked until the person chooses their own', async () => {
  const { line, state, asked } = lineRig();
  page.answers['GET /api/policy/notes'] = { ...NOTES, guardrailsDefault: 'normal' };
  line.schedulePolicyLine(); await debounced();
  assert.deepEqual([state.guardrailsId, $('#guard').value, reads('/api/policy/notes')], ['normal', 'normal', 2], 'the notes are read again for it');
  assert.ok(asked.some((a) => a[0] === 'updateGuardrailsHint'));
  createGuardrailPicker({ host: { guardrailsSelect: $('#guard') }, deps: page.deps({ state, schedulePolicyLine: line.schedulePolicyLine }).deps, form: page.deps().deps }).wireGuardrailPicker();
  $('#guard').value = 'permissive';
  $('#guard').dispatchEvent(new page.window.Event('change', { bubbles: true }));
  await debounced();
  assert.deepEqual([state.guardrailsId, $('#guard').value], ['permissive', 'permissive'], 'also when they choose the default of the install');
});

test('MCP servers of a run: an answer drops the choices it does not know, no answer keeps them all', async () => {
  const { line, state } = lineRig({ state: { mcpOptOut: ['s1|a', 's1|on', 's1|out', 'gone|b'] } });
  const copy = { setId: 's1', serverId: 'a', name: 'a', setName: 'One' };
  page.answers['POST /api/mcp/preview'] = LOST;
  line.schedulePolicyLine(); await debounced();
  assert.deepEqual(state.mcpOptOut, ['s1|a', 's1|on', 's1|out', 'gone|b']);
  assert.equal($('#field').hidden, true);
  page.answers['POST /api/mcp/preview'] = { sets: [{ id: 's1', name: 'One' }], copies: [copy], skipped: [], skills: { mounted: [{ setId: 's1', id: 'on' }], skipped: [{ setId: 's1', skillId: 'out', reason: 'opted-out' }] } };
  line.schedulePolicyLine(); await debounced();
  assert.deepEqual(state.mcpOptOut, ['s1|a', 's1|on', 's1|out'], 'a skill the person unticked stays unticked, whether it would load or not');
  assert.equal($('#field').hidden, false);
  assert.deepEqual(page.sent('POST').at(-1)[1], { target: { projectKey: 'one' }, models: [], engine: 'claude' });
});

test('a refused start asks in one order, and each question at most once a press', async () => {
  const said = [];
  const { line } = lineRig({ known: { promptModal: async (o) => { said.push(o); return { reason: ' release ' }; }, confirmModal: async (o) => { said.push(o); return true; } } });
  const [cap, running, sync] = line.startAsks;
  assert.deepEqual(line.startAsks.map((a) => a.once), [true, true, true]);
  assert.deepEqual([cap.when({ needsPolicyAck: true }), cap.when({ needsPolicyOverride: true }), cap.when({ code: 'reason_required' })], [true, false, true]);
  assert.equal(line.teamCapAsk.when({ needsPolicyOverride: true }), true, 'a resume may also go past the cap of one run');
  assert.deepEqual([running.when({ code: 'RUN_IN_PROGRESS' }, 409), running.when({ code: 'RUN_IN_PROGRESS' }, 500), sync.when({ code: 'sync-diverged' }), sync.when({ code: 'x' })], [true, false, true, false]);
  assert.deepEqual(await cap.ask({ code: 'reason_required', policy: { home: 'acme/one', window: 'weekly' } }), { patch: { pastTeamCap: true, policyReason: 'release' } });
  assert.equal(said[0].fields[0].required, true);
  assert.match(said[0].title, /total cap this weekly/);
  assert.deepEqual(await running.ask({}), { patch: { confirmAttachedRunning: true } });
  const no = lineRig({ known: { promptModal: async () => null, confirmModal: async () => false } }).line;
  assert.deepEqual(await no.startAsks[0].ask({}), { decline: true });
  assert.deepEqual(await no.startAsks[1].ask({}), { stop: null });
});

test('the base of a run moved: the question names the branch and how far, and is asked only for that refusal', async () => {
  const said = [];
  const { line, asked } = lineRig({ known: { confirmModal: async (o) => { said.push(o.message); return true; }, promptModal: async () => ({ reason: '' }), runs: new Map([['r1', { pauseReason: 'cost_total_policy' }]]) } });
  assert.deepEqual([isBaseRefusal({ code: 'base-moved' }, 409), isBaseRefusal({ code: 'base-moved' }, 400), isBaseRefusal(null, 409)], [true, false, false]);
  assert.equal(await line.baseMovedConfirm({ code: 'base-moved', members: [{ base: 'dev', movedBy: 2 }] }), true);
  await line.baseMovedConfirm({ code: 'base-missing', members: [{ base: 'dev', remote: 'up' }] });
  assert.match(said[0], /^dev moved 2 commits on origin/);
  assert.match(said[1], /^dev no longer exists locally or on up/);
  await line.confirmPastTeamCap('r1', 'btn');
  assert.deepEqual(asked.find((a) => a[0] === 'resumeRunFromCard'), ['resumeRunFromCard', 'r1', 'btn', { pastTeamCap: true, policyReason: null }]);
});

test('the pooled budget: read once per scope for a while, never painted over another scope; two lines share nothing', async () => {
  const tmState = { scopeId: 'project:one' };
  const { line } = lineRig({ known: { tmState } });
  const url = '/api/policy';
  page.answers[`GET ${url}`] = { policy: { caps: { pooled: { value: 100, window: 'monthly' } } } };
  const records = [makeRecord({ id: 'a', startedAt: now(), usd: 30 }), makeRecord({ id: 'b', startedAt: '2020-01-01T00:00:00Z', usd: 50 })];
  await line.paintPooledBudgetTile('project:one', records);
  await line.paintPooledBudgetTile('project:one', records);
  assert.equal(reads(url), 1);
  assert.equal(page.document.querySelectorAll('.tm-pooled').length, 1);
  assert.match(text('.tm-pooled'), /\$30/, 'this window\'s runs only');
  $('.tm-pooled').remove();
  const other = line.paintPooledBudgetTile('project:two', records);
  await other;
  assert.equal($('.tm-pooled'), null, 'the page shows another scope');
  const second = lineRig({ known: { tmState } }).line;
  await second.paintPooledBudgetTile('project:one', records);
  assert.equal(reads(url), 3, 'a second line asks for itself');
});

const MARKET = { id: 'm1', name: 'acme', url: 'https://example.com/a.git', lastSync: { sha: 'abc' }, plugins: [{ name: 'jira', subdir: 'plugins/jira' }] };
const MCP = { home: 'acme/one', serverId: 'linear', name: 'Linear', state: 'off', hash: 'h1', setId: 'team-one', type: 'http' };
function requiredRig(scopes, known = {}) {
  page.body('<div id="plugin-modal"><div id="plugin-modal-body"></div></div>');
  const host = { pluginModal: $('#plugin-modal'), pluginModalBody: $('#plugin-modal-body') };
  const dialogs = [];
  const now2 = { ...scopesOf('one'), ...scopes };
  const tpCache = { data: now2, at: 1 };
  const { deps, asked, names } = page.deps({
    localStorage: page.window.localStorage, currentView: () => 'marketplace', parseHash: () => ['connectors', 'sets/x'], tpCache, tpState: { editing: false }, pluginsViewMarketplaces: [MARKET],
    loadTpScopes: async () => now2, isGitMissing: () => false,
    pluginModal: (title, body, actions = []) => { dialogs.push({ title, body, press: (label) => actions.find((a) => a[0] === label)[2]() }); $('#plugin-modal').classList.remove('hidden'); $('#plugin-modal-body').replaceChildren(body); },
    closePluginModal: () => { $('#plugin-modal').classList.add('hidden'); $('#plugin-modal-body').replaceChildren(); }, ...known,
  });
  return { required: createRequiredPlugins({ host, deps }), dialogs, asked, names, scopes: now2, tpCache };
}
const lines = (asked) => asked.filter((a) => a[0] === 'setPluginsMsg').map((a) => a.slice(1));

test('plugins a team asks for: only a home the person trusts installs by itself, and a failure is said on the line', async () => {
  const { required, asked, tpCache } = requiredRig({ requirements: [{ name: 'jira', state: 'missing', homes: ['acme/one'] }, { name: 'gone', state: 'missing', homes: ['acme/one'] }] });
  await required.paintPluginsPolicy();
  assert.equal(page.calls.length, 0);
  page.window.localStorage.setItem('worca.policy.trust.acme/one', '1');
  page.answers['POST /api/plugins/install'] = LOST;
  await required.paintPluginsPolicy();
  assert.deepEqual(lines(asked), [['Installing jira (trusted policy home)…'], [`jira: ${UNREACHABLE_DETAIL}`, 'err-inline'], ['gone: not found in a synced marketplace. Refresh marketplaces.', 'err-inline']]);
  assert.equal(tpCache.at, 1);
  page.answers['POST /api/plugins/install'] = { ok: true };
  const [one, two] = [required.paintPluginsPolicy(), required.paintPluginsPolicy()];
  await Promise.all([one, two]);
  assert.equal(page.sent('POST').length, 2, 'two paints at once install it once');
  assert.equal(tpCache.at, 0, 'the scopes are read afresh');
  assert.ok(asked.some((a) => a[0] === 'loadPluginsView'));
});

test('an MCP server a team asks for: a double click acts once; a row that moved on repaints instead; a refusal is shown', async () => {
  const { required, dialogs, scopes } = requiredRig({ mcpRequirements: [MCP] });
  await required.openSetupChecklist();
  const button = () => $('.tp-mcp-act');
  assert.equal(button().dataset.action, 'turn-on');
  const url = 'POST /api/mcp/teams/acme%2Fone/members/linear/turn-on';
  page.answers[url] = { status: 409, body: { error: 'the definition changed' } };
  delete button().dataset.consent;
  const act = button();
  page.click(act); page.click(act);
  await page.settle(6);
  assert.deepEqual(page.sent('POST'), [['/api/mcp/teams/acme%2Fone/members/linear/turn-on', { expectHash: 'h1' }]]);
  assert.deepEqual([dialogs.at(-1).title, dialogs.at(-1).body.textContent], ['Turn on MCP server: Linear', 'the definition changed']);
  await required.openSetupChecklist();
  scopes.mcpRequirements = [{ ...MCP, state: 'ok' }];
  page.click(button()); await page.settle(6);
  assert.equal(page.sent('POST').length, 1, 'it was painted for another state');
  assert.equal(button(), null);
});

test('an MCP server that needs a yes: the dialog asks, two presses send once, and the dialog closes on success', async () => {
  const { required, dialogs, names } = requiredRig({ mcpRequirements: [{ ...MCP, state: 'not-installed', def: { type: 'http', url: 'https://example.com', fields: [] }, values: {} }] });
  await required.openSetupChecklist();
  const button = $('.tp-mcp-act');
  assert.equal(button.dataset.consent, '1');
  page.click(button); await page.settle(4);
  const url = `/api/mcp/teams/acme%2Fone/members/linear/${button.dataset.action}`;
  page.answers[`POST ${url}`] = { setId: 'team-one' };
  dialogs.at(-1).press('Install'); dialogs.at(-1).press('Install');
  await page.settle(6);
  assert.equal(page.sent('POST').length, 1);
  assert.ok($('#plugin-modal').classList.contains('hidden'));
  assert.equal(page.window.location.hash, '#connectors/sets/team-one');
  assert.ok(!names().includes('mcpTab'));
});

test('an MCP server that changes while its dialog is open: the yes goes to the definition the dialog showed', async () => {
  const mine = { ...MCP, state: 'not-installed', def: { type: 'http', url: 'https://example.com', fields: [] }, values: {} };
  const { required, dialogs, scopes } = requiredRig({ mcpRequirements: [mine] });
  await required.openSetupChecklist();
  page.click($('.tp-mcp-act')); await page.settle(4);
  scopes.mcpRequirements = [{ ...mine, hash: 'h2' }];
  dialogs.at(-1).press('Install'); await page.settle(6);
  assert.deepEqual(page.sent('POST').map(([, body]) => body), [{ expectHash: 'h1' }]);
});

test('an update preview or the setup checklist read while the person typed in a form opened since stays away from it', async () => {
  const [preview, release] = held({ preview: { commits: [], access: [] } });
  page.answers['POST /api/plugins/jira/update'] = preview;
  const [loadTpScopes, scopes] = held({ requirements: [], mcpRequirements: [] });
  const { required, dialogs } = requiredRig({}, { loadTpScopes });
  const update = page.document.createElement('button');
  update.className = 'pl-policy-update'; update.dataset.name = 'jira';
  const updating = required.handlePolicyPluginClick({ target: update, stopPropagation() {} });
  const checklist = required.openSetupChecklist();
  await page.settle(2);
  const form = openTypedForm(page.document);
  release(); scopes();
  await Promise.all([updating, checklist]);
  assert.equal(page.sent('POST').length, 1);
  assert.deepEqual(dialogs, []);
  form.close();
});

test('an MCP server or a skill a team asks for: answers that come while the person types elsewhere open nothing, and a refusal is said', async () => {
  const skill = { home: 'acme/one', skillId: 'skill:plugin:acme/notes', name: 'notes', plugin: 'acme', state: 'off', hash: 'h2', setId: 'team-one', setName: 'Team · acme/one', files: 1, bytes: 9, scripts: [], shellBlocks: 0 };
  const post = 'POST /api/mcp/teams/acme%2Fone/members/linear/turn-on';
  const skillUrl = '/api/sets/teams/acme%2Fone/skills/skill%3Aplugin%3Aacme%2Fnotes';
  const refusal = { status: 409, body: { error: 'the definition changed' } };
  await checkRows([
    { name: 'MCP consent', button: 'mcp', consent: true, late: 'scopes' },
    { name: 'MCP refusal', button: 'mcp', late: post, answer: refusal, said: /Linear: the definition changed/ },
    { name: 'skill consent', button: 'skill', consent: true, late: `GET ${skillUrl}/consent`, answer: { ...skill, skillMd: '# Notes', allowedTools: null } },
    { name: 'skill refusal', button: 'skill', late: `POST ${skillUrl}/turn-on`, answer: refusal, said: /notes: the definition changed/ },
    { name: 'a row that moved on, from the checklist', button: 'mcp', late: 'scopes', moved: true },
  ].flatMap((row) => [true, false].map((typing) => ({ name: `${row.name}, ${typing ? 'typing' : 'nothing typed'}`, run: async () => {
    const { required, dialogs, asked, scopes } = requiredRig({ mcpRequirements: [{ ...MCP, def: { type: 'http', url: 'https://example.com', fields: [] }, values: {} }], skillRequirements: [skill] }, { loadTpScopes: async () => { await gate?.(); return scopes; } });
    let gate = null;
    await required.openSetupChecklist();
    dialogs.length = 0;
    const press = $(row.button === 'mcp' ? '.tp-mcp-act' : '.tp-skill-act');
    if (row.consent) press.dataset.consent = '1'; else delete press.dataset.consent;
    const [late, release] = held(row.answer);
    if (row.late === 'scopes') gate = late; else page.answers[row.late] = late;
    page.click(press);
    await page.settle(3);
    if (row.moved) scopes.mcpRequirements = [{ ...MCP, state: 'ok' }];
    const form = typing ? openTypedForm(page.document) : null;
    release();
    await page.settle(8);
    assert.equal(dialogs.length > 0, !typing);
    if (row.said) assert.equal(lines(asked).some(([text]) => row.said.test(text)), typing);
    form?.close();
  } }))));
});

test('Install, or Set a field, answered once the person is on another page does not take them to the Team set', async () => {
  for (const state of ['not-installed', 'skipped']) for (const moves of [true, false]) {
    let read = null;
    const { required, scopes } = requiredRig({ mcpRequirements: [{ ...MCP, state, def: { type: 'http', url: 'https://example.com', fields: [] }, values: {} }] }, { loadTpScopes: async () => { await read?.(); return scopes; } });
    await required.openSetupChecklist();
    const button = $('.tp-mcp-act');
    delete button.dataset.consent;
    const [late, release] = held({ setId: 'team-one' });
    if (state === 'not-installed') page.answers['POST /api/mcp/teams/acme%2Fone/members/linear/install'] = late; else read = late;
    page.window.location.hash = 'team-policy';
    page.click(button);
    await page.settle(4);
    if (moves) page.window.location.hash = 'workflows/agents/tester/edit';
    release();
    await page.settle(6);
    assert.equal(page.window.location.hash, moves ? '#workflows/agents/tester/edit' : '#connectors/sets/team-one');
  }
});

test('Update all: a refusal is said and the chain goes on; a preview that stayed away from a typed form opens once that is closed', async () => {
  const { required, dialogs, asked } = requiredRig({ requirements: [['gone', 'outdated'], ['jira', 'missing'], ['notes', 'outdated'], ['slack', 'outdated']].map(([name, state]) => ({ name, state })) }, { openInstallConsent: (entry) => dialogs.push({ title: `Install ${entry.name}` }) });
  $('#plugin-modal').classList.add('hidden');
  const preview = { preview: { commits: [], access: [] } };
  const [gone, answerGone] = held({ status: 500, body: { error: 'remote is gone' } });
  const [notes, answerNotes] = held(preview);
  Object.assign(page.answers, { 'POST /api/plugins/gone/update': gone, 'POST /api/plugins/notes/update': notes, 'POST /api/plugins/slack/update': preview });
  const all = page.document.createElement('button'); all.className = 'pl-policy-all';
  const done = required.handlePolicyPluginClick({ target: all, stopPropagation() {} });
  await page.settle(4);
  const form = openTypedForm(page.document);
  answerGone();
  await page.settle(4);
  assert.deepEqual(lines(asked), [['remote is gone', 'err']]);
  assert.deepEqual(dialogs, [], 'no preview over the form');
  form.close();
  await waitFor(() => dialogs.length === 1, 'the next dialog opens once the form is closed');
  await waitFor(() => page.sent('POST').some((p) => JSON.stringify(p).includes('notes')), 'then the next preview is asked for');
  const next = openTypedForm(page.document);
  answerNotes();
  await page.settle(4);
  assert.equal(dialogs.length, 1, 'nor over one typed in while it was asked for');
  next.close();
  await waitFor(() => dialogs.length === 2, 'it is not skipped');
  $('#plugin-modal').classList.add('hidden');
  await waitFor(() => dialogs.length === 3, 'and the last after it');
  $('#plugin-modal').classList.add('hidden');
  await done;
  assert.deepEqual(dialogs.map((d) => d.title), ['Install jira', 'Update notes', 'Update slack']);
});

test('Update all: the next dialog waits for as long as the person types in a form', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { required, dialogs } = requiredRig({ requirements: ['gone', 'slack'].map((name) => ({ name, state: 'outdated' })) });
  $('#plugin-modal').classList.add('hidden');
  const [gone, answerGone] = held({ status: 500, body: { error: 'remote is gone' } });
  Object.assign(page.answers, { 'POST /api/plugins/gone/update': gone, 'POST /api/plugins/slack/update': { preview: { commits: [], access: [] } } });
  const all = page.document.createElement('button'); all.className = 'pl-policy-all';
  void required.handlePolicyPluginClick({ target: all, stopPropagation() {} });
  await page.settle(4);
  const form = openTypedForm(page.document);
  answerGone(); await page.settle(4);
  t.mock.timers.tick(1000); await page.settle(4);
  assert.deepEqual(dialogs, []);
  form.close();
  t.mock.timers.tick(1000); await page.settle(4);
  assert.deepEqual(dialogs.map((d) => d.title), ['Update slack']);
});

test('Install all opens one dialog after another; two pages keep their own', async () => {
  const consents = [];
  const { required } = requiredRig({ requirements: [{ name: 'jira', state: 'missing' }, { name: 'jira', state: 'ok' }, { name: 'jira', state: 'missing' }] }, { openInstallConsent: (entry) => { consents.push(entry.name); $('#plugin-modal').classList.remove('hidden'); } });
  const all = page.document.createElement('button'); all.className = 'pl-policy-all';
  const done = required.handlePolicyPluginClick({ target: all, stopPropagation() {} });
  await page.settle(4);
  assert.deepEqual(consents, ['jira']);
  $('#plugin-modal').classList.add('hidden');
  await waitFor(() => consents.length === 2, 'the next one opens once the first is closed');
  $('#plugin-modal').classList.add('hidden');
  assert.equal(await done, true);
  assert.equal(await required.handlePolicyPluginClick({ target: page.document.body, stopPropagation() {} }), false, 'any other click is not its own');
  const second = requiredRig({ requirements: [] });
  await second.required.paintPluginsPolicy();
  assert.equal(second.asked.length, 0);
});
