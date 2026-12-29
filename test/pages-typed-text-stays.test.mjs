import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { COMMENT_POKE_MS } from '../ui/public/page-util.mjs';
import { waitFor } from './helpers/wait.mjs';
import { ok, fail, DETAIL, ROW, diffDetail, diffResults } from './helpers/history-detail-boot.mjs';

const KEY = 'shop-0a1b2c3d';
const OLD = 'old words';
const NEWS = 'words from elsewhere';
const AT = '2026-12-01T00:00:01Z';
const CHECK = { status: 'clean', base: 'main', at: AT };
const NODES = [{ id: 'n_task', kind: 'task', x: 60, y: 200, config: {} }, { id: 'n_end', kind: 'end', x: 960, y: 200, config: {} }];
const FLOW = { id: 'wf_g', name: 'Graph one', version: 2, domain: 'coding', nodes: NODES, wires: [] };
const SPEC = { goal: { text: OLD, measure: '' }, actors: [OLD], flow: [], edgeCases: [], rules: [], outOfScope: [], criteria: [], assumptions: [], openQuestions: [], edited: {} };
const TRACKER = { serverId: 'manual:tracker', base: 'tracker', copy: 'tracker_work', sourceLabel: 'Added by hand', type: 'http', enabled: true, test: 'none', fields: [{ key: 'site', label: 'Site', value: OLD, state: {} }] };
const chat = (id, title) => ({ id, title, messageCount: 1, updatedAt: '2026-12-01T10:00:00Z' });
const LISTS = {
  '/api/projects': { projects: [{ name: 'shop', key: KEY, path: '/repos/shop', exists: true }] },
  '/api/workspaces': { workspaces: [{ id: 'wks_1', name: 'Both', description: OLD, projects: [{ name: 'shop', path: '/repos/shop', key: KEY }] }] },
  '/api/team-metrics/scopes': { workspaces: [], projects: [] },
  '/api/policy/scopes': { workspaces: [], projects: [] },
  '/api/mcp/sets': { sets: [{ id: 'work', name: 'Work', group: 'set', usedBy: [], serverCount: 1 }] },
  '/api/mcp/sets/work': { set: { id: 'work', name: 'Work', group: 'set', usedBy: [] }, members: [TRACKER], skills: [] },
  '/api/scripts': { scripts: [] },
  '/api/scripts/runtimes': {},
  '/api/scripts/lint': { meta: { key: 'lint', displayName: 'Lint all', origin: 'user', runtime: 'node', metaVersion: 2, inputs: [], outputs: [] }, source: OLD },
  '/api/memory': { text: OLD, size: { lines: 1, tokens: 3 }, projects: [], lists: { everywhere: { lines: [{ id: 'm1', rev: 'r1', text: OLD, from: 'you', at: '2026-12-01', runs: [], proof: [] }], removed: [], max: 40, left: [], damaged: null } } },
  '/api/presets': { presets: [{ id: 'pr_1', name: OLD, scope: { kind: 'global' }, setup: { workflowId: 'wf_g' } }] },
  '/api/requirements': { features: [] },
  '/api/requirements/1': { turns: [], feature: { seq: 1, id: 'FEAT-1', scopeType: 'project', scopeKey: KEY, title: 'Feature', status: 'your_turn', state: 'your_turn', rounds: 1, costUsd: 0, spec: SPEC,
    readiness: { ok: false, passed: 0, total: 0, checks: [], overridable: false }, starts: [], unaskedRejections: [], changedSinceStart: [], pending: null } },
  '/api/workflows': { workflows: [FLOW] },
  '/api/workflows/wf_g': FLOW,
  '/api/workflows/wf_g/tests': { name: 'Graph one', columns: [{ use: 'draft', label: 'Your draft' }], examples: [], ctx: {}, pastRuns: [] },
  '/api/workflows/wf_g/tests/examples/1': { example: { id: 1, name: 'Example one', request: OLD, answers: [], otherwise: 'pick', basics: {}, checks: [], tries: 3, files: [], note: null, project: null } },
  '/api/models': { models: [{ id: 'far', label: OLD, custom: true, efforts: [], env: { MY_VAR: 'x' } }] },
  '/api/ask/threads': { threads: [chat('ask_00000001', 'Old talk'), chat('ask_00000002', 'Other talk')], groups: [] },
  ...Object.fromEntries([1, 2].map((n) => [`/api/ask/threads/ask_0000000${n}`, { thread: { ...chat(`ask_0000000${n}`, `Talk ${n}`), totals: {} }, messages: [], attachments: [], runLinks: [], inFlight: null }])),
  '/api/history': { pipelines: [{ ...ROW, id: 'r1', projectKey: KEY, baseCheck: CHECK }], ghAvailable: false },
  [`/api/history/${KEY}/r1`]: { ...diffDetail(diffResults({ summary: {}, results: { newFiles: [{ path: 'a.js', status: 'A', added: 1, removed: 0 }], changedFiles: [] } })), state: { ...DETAIL.state, id: 'r1', branch: { ...DETAIL.state.branch, baseCheck: CHECK } } },
  [`/api/history/${KEY}/r1/comments`]: { patchAvailable: true, protectedPaths: [], comments: [{ id: 'c1', path: 'a.js', side: 'new', line: 1, body: OLD, author: 'user', createdAt: '2026-12-01T10:00:00Z' }] },
};
const PATCH = 'diff --git a/a.js b/a.js\n--- /dev/null\n+++ b/a.js\n@@ -0,0 +1,1 @@\n+const n = 1;\n';
const EDITORS = [
  { name: 'a script', at: 'workflows/scripts/lint', field: '[data-field="script:source"]', save: '.script-save', leave: '.script-back' },
  { name: 'a line of the memory', at: 'settings/memory', open: ['Change this line'], field: '[aria-label="Change this line"]', save: 'Save', waits: true },
  { name: 'a new line of the memory', at: 'settings/memory', open: ['Add memory: Everywhere'], field: '[aria-label="New memory"]', save: 'Save', waits: true },
  { name: 'a part of a feature', at: 'requirements/feature/1', open: ['[data-ui="edit-actors"]'], field: 'main > .view:not(.hidden) textarea', save: 'Save' },
  { name: 'a value of a server', at: 'connectors/sets/work', open: ['Show tracker values'], field: 'input[data-field="site"]', save: null, then: 'Test' },
  { name: 'a test example', at: 'workflows/wf_g/tests/1', field: '#wft-ex-request', save: 'Save example', leave: 'Tests' },
  { name: 'a workspace description', at: 'workspaces/wks_1', open: ['Edit description'], field: '.ws-desc-input', save: 'Save' },
  { name: 'a model', at: 'models/model/far', open: ['Edit'], field: '.mv-label', save: 'Save', dialog: true, removes: ['.mv-env-rm', { env: { MY_VAR: null } }] },
  { name: 'the name of a preset', at: 'settings/presets', open: ['Rename'], field: '#confirm-f-name', dialog: true },
  { name: 'a reply on a diff line', at: `history/${KEY}/r1/details/diff`, open: ['.hd-cmt-reply'], field: '.hd-cmt-input', save: '.hd-cmt-save', waits: true },
  { name: 'the name of a new project, then its place comes from the server', at: 'projects', open: ['Add project'], field: '#proj-add-name', dialog: true, comes: '#proj-add-location' },
  { name: 'a message in a chat', at: 'chat/ask_00000001', field: '.ask-input', away: 'chat/ask_00000002' },
  { name: 'a setting', at: 'settings', field: '#settingsRoot', save: '#settingsSave' },
];
const FRAMES = ['scripts-changed', 'requirements-changed', 'projects-changed', 'settings-changed', 'workflows-changed', 'schedules-changed', 'plugins-changed', 'run-groups-changed'].map((type) => ({ type, seq: 1 }))
  .concat({ type: 'memory-changed', scope: 'everywhere' }, { type: 'pipelines-changed' }, { type: 'diff-comments-changed', storeKey: KEY, pipelineId: 'r1' });
const app = useSharedApp({ before, beforeEach, after }, { level: 'expert', flags: { workflowTests: true, requirements: true } });
const visible = (n) => { for (let x = n; x && x !== app.document.body; x = x.parentElement) if (x.hidden || x.classList.contains('hidden') || (x.tagName === 'DIALOG' && !x.hasAttribute('open'))) return false; return true; };
const nameOf = (n) => (n.getAttribute('aria-label') || n.textContent).replace(/\s+/g, ' ').trim();
const all = (sel) => [...app.document.querySelectorAll(sel)].filter(visible);
async function press(what) {
  const hit = /^[.[#]/.test(what) ? all(what)[0] : all('button').filter((n) => nameOf(n) === what).at(-1);
  assert.ok(hit, `there is no ${what}`);
  hit.click();
  await app.settle(6);
}

test('words typed and not saved stay in their field through live news, Escape, a refused save and a lost answer', async () => {
  await checkRows(EDITORS.map(({ name, at, open = [], field, save, dialog, comes, then, leave, waits, away, removes }) => ({ name, run: async () => {
    let answer = (body) => ok({ displayPath: `~/Worca/${JSON.parse(body).name}` });
    let news = false;
    const said = (body) => ok(news ? JSON.parse(JSON.stringify(body).replaceAll(OLD, NEWS).replaceAll(AT, '2026-12-03T00:00:01Z')) : body);
    await app.fresh({ fetchHandler: (url, { method = 'GET', body } = {}) => {
      const { pathname } = new URL(url, 'http://localhost');
      if (method !== 'GET' && !pathname.endsWith('preview')) return answer(body);
      if (pathname.endsWith('/diff')) return Promise.resolve({ ok: true, status: 200, text: async () => PATCH });
      return LISTS[pathname] ? said(LISTS[pathname]) : null;
    } });
    app.go(`#${at}`);
    await app.settle(20);
    for (const o of open) await press(o);
    const box = () => all(field)[0];
    const typed = 'typed by hand';
    assert.ok(box(), 'the field is there');
    box().focus();
    box().value = typed;
    box().dispatchEvent(new app.window.Event('input', { bubbles: true }));
    const kept = (when) => assert.equal(box()?.value, typed, when);
    if (removes) await press(removes[0]);
    if (comes) await waitFor(() => all(comes)[0].value.includes(typed));
    news = true;
    const hear = async () => {
      for (const f of FRAMES) app.recv(f);
      if (waits) await new Promise((r) => setTimeout(r, COMMENT_POKE_MS + 20));
      await app.settle(15);
    };
    await hear();
    kept('after live news');
    if (away) {
      app.go(`#${away}`);
      await app.settle(15);
      assert.equal(box().value, '', 'the other chat has its own words');
      app.go(`#${at}`);
      await app.settle(15);
      kept('back again');
    }
    if (dialog) {
      box().dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await app.settle(6);
      kept('Escape closed the dialog');
      await press('Keep editing');
    }
    if (save === undefined) return;
    for (const [how, reply] of [['refused', () => fail(409, { error: 'the moon is full' })], ['lost', () => Promise.reject(new TypeError('Failed to fetch'))]]) {
      answer = reply;
      app.calls.length = 0;
      app.document.querySelector('#toasts').replaceChildren();
      if (save) await press(save); else box().dispatchEvent(new app.window.Event('change', { bubbles: true }));
      await app.settle(12);
      const writes = app.calls.filter((c) => (c.opts.method || 'GET') !== 'GET' && !c.url.endsWith('preview'));
      assert.equal(writes.length, 1, `${how}: ${writes.map((c) => c.url)}`);
      assert.ok(String(writes[0].opts.body).includes(typed), `${how}: sent ${writes[0].opts.body}`);
      if (removes) assert.partialDeepStrictEqual(JSON.parse(writes[0].opts.body), removes[1], 'what was removed is named, so it does not stay stored');
      kept(how);
      if (how === 'refused') assert.match(app.document.body.textContent, /the moon is full/i);
      await hear();
      kept(`${how}, then live news`);
    }
    box().blur();
    await app.settle(6);
    if (then) { await press(then); kept(`${then} was pressed`); }
    if (leave) {
      await press(leave);
      const ask = all('#confirm-modal, dialog[open]').at(-1);
      assert.match(ask?.textContent || '', /discard|unsaved|not saved/i, 'leaving asks first');
      [...ask.querySelectorAll('button')].find((b) => /^(Cancel|Keep editing)$/.test(nameOf(b))).click();
      await app.settle(6);
      kept('stayed on the page');
    }
  } })));
});
