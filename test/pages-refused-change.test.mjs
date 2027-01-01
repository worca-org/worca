import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { ok, fail } from './helpers/history-detail-boot.mjs';
import { waitFor } from './helpers/wait.mjs';

const KEY = 'shop-0a1b2c3d';
const SOON = new Date(Date.now() + 864e5).toISOString();
const NODES = [{ id: 'n_task', kind: 'task', x: 60, y: 200, config: {} }, { id: 'n_end', kind: 'end', x: 960, y: 200, config: {} }];
const FLOW = { id: 'wf_g', name: 'Graph one', version: 2, domain: 'coding', nodes: NODES, wires: [] };
const server = (name) => ({ serverId: `manual:${name}`, base: name, copy: `${name}_work`, sourceLabel: 'Added by hand', type: 'http', enabled: true, test: 'none',
  fields: [{ key: 'site', label: 'Site', value: 'https://a.example', state: {} }] });
const script = (key, displayName) => ({ key, displayName, origin: 'user', runtime: 'node', metaVersion: 2, inputs: [], outputs: [] });
const agent = (key, displayName) => ({ key, displayName, origin: 'user', domain: 'coding', color: 'blue', metaVersion: 2, inputs: [{ id: 'task', type: 'md', required: true }], outputs: [{ id: 'out', type: 'md', when: 'always' }] });
const set = (id, name) => ({ id, name, group: 'set', usedBy: [], serverCount: 2 });
const preset = (id, name) => ({ id, name, scope: { kind: 'global' }, setup: { workflowId: 'wf_g' } });
const chat = (id, title) => ({ id, title, messageCount: 1, updatedAt: new Date().toISOString() });
const ticket = (id, title, more = {}) => ({ id, kind: 'once', title, status: 'scheduled', runAt: SOON, projectDir: '/repos/shop', projectKey: KEY, summary: { prompt: 'p' }, ...more });
const series = (id, title, status) => ({ id, kind: 'recurring', title, status, rule: { freq: 'daily', interval: 1, time: '02:00', tz: 'UTC', anchor: '2026-01-01', end: { type: 'never' } }, tz: 'UTC',
  overlap: 'skip', maxFailures: 3, ifMissed: 'run', graceMin: 360, nextRunAt: status === 'active' ? SOON : null, summary: { prompt: 'p' } });
const line = (id, titles) => ({ id, members: [{ title: `${id} first`, pipelineId: `${id}-p`, state: 'current', runStatus: 'running' },
  ...titles.map((title, i) => ({ title, ticketId: `${id}-${i}`, state: 'waiting', ticketStatus: 'scheduled', after: i + 1 }))] });
const memoryLine = (id, text, more) => ({ id, rev: `${id}-r1`, text, from: 'you', at: '2026-12-01', runs: [], proof: [], ...more });
const MEMORY = { text: 'x', size: { lines: 2, tokens: 9 }, projects: [], lists: { everywhere: { removed: [], max: 40, left: [], damaged: null,
  lines: [memoryLine('m1', 'Store prices as whole cents.', { was: { text: 'Store prices as text.', by: 'the chat', why: 'The code keeps cents.', at: '2026-12-01' } }), memoryLine('m2', 'Be brief.')] } } };
const LISTS = {
  '/api/projects': { projects: [{ name: 'shop', key: KEY, path: '/repos/shop', exists: true }, { name: 'site', key: 'site-1', path: '/repos/site', exists: true }] },
  '/api/workspaces': { workspaces: [{ id: 'wks_1', name: 'Both', projects: [{ name: 'shop', path: '/repos/shop', key: KEY }, { name: 'site', path: '/repos/site', key: 'site-1' }] }] },
  '/api/team-metrics/scopes': { workspaces: [], projects: [] },
  '/api/policy/scopes': { workspaces: [], projects: [] },
  '/api/mcp/sets': { sets: [set('work', 'Work'), set('home', 'Home')] },
  '/api/mcp/sets/work': { set: set('work', 'Work'), members: [server('tracker'), server('wiki')], skills: [] },
  '/api/mcp/servers': { servers: ['tracker', 'wiki'].map((name) => ({ id: `manual:${name}`, base: name, source: 'manual', sourceLabel: 'Added by hand', type: 'http', def: {}, inSets: [set('work', 'Work')] })) },
  '/api/scripts': { scripts: [script('lint', 'Lint all'), script('deploy', 'Deploy it')] },
  '/api/scripts/runtimes': {},
  '/api/scripts/lint': { meta: script('lint', 'Lint all'), source: '// lint' },
  '/api/agents': { agents: [agent('one', 'Agent one'), agent('two', 'Agent two')] },
  '/api/memory': MEMORY,
  '/api/presets': { presets: [preset('pr_1', 'Night work'), preset('pr_2', 'Day work')] },
  '/api/labels': { labels: [{ label: 'web', count: 3 }, { label: 'api', count: 1 }] },
  '/api/history': { pipelines: [], ghAvailable: false },
  '/api/workflows': { workflows: [FLOW] },
  '/api/workflows/wf_g': FLOW,
  '/api/workflows/wf_g/tests': { name: 'Graph one', columns: [{ use: 'draft', label: 'Your draft' }], examples: [{ id: 1, name: 'Example one', tries: 3, cells: [], checks: [] }, { id: 2, name: 'Example two', tries: 3, cells: [], checks: [] }], ctx: {}, pastRuns: [] },
  '/api/guardrails': { guardrails: [{ id: 'gr_1', name: 'Tight', settings: {} }, { id: 'gr_2', name: 'Loose', settings: {} }] },
  '/api/automations': { repo: 'acme/shop', forge: 'github', switches: [], events: [], defaultLimits: {}, rules: ['ru_1', 'ru_2'].map((id) => ({ id, event: 'issue.opened', action: 'fix', enabled: true, filter: {}, limits: {} })) },
  '/api/ask/threads': { threads: [chat('ask_00000001', 'Old talk'), chat('ask_00000002', 'Other talk')], groups: [] },
  '/api/schedules': { schedules: [series('sch_1', 'Nightly', 'active'), series('sch_2', 'Weekly', 'paused')], tickets: [ticket('t1', 'Early run'), ticket('t2', 'Late run')], chains: [line('c1', ['A']), line('c2', ['A', 'B', 'C'])], counts: {},
    stoppedChains: [{ id: 'c3', members: [{ title: 'Broke', pipelineId: 'p3', state: 'failed', runStatus: 'error' }, { title: 'Left behind', ticketId: 'c3-1', state: 'waiting', ticketStatus: 'missed', after: 1 }] }] },
  '/api/schedules/dependents': { dependents: [{ title: 'Waits for it' }] },
  '/api/notifications': { notifications: [7, 8].map((id) => ({ id, kind: 'failed', title: `Report ${id}`, message: `Report ${id} is bad`, scope: 'schedule', createdAt: new Date().toISOString() })), unread: 0 },
  '/api/models': { models: ['far', 'near'].map((id) => ({ id, label: `Model ${id}`, custom: true, efforts: [] })) },
  '/api/models/far/refs': { jobs: [{ key: 'plan' }, { key: 'review' }], steps: [], nodes: [] },
};
const app = useSharedApp({ before, beforeEach, after }, { fetchHandler: (url) => (url.startsWith('/api/ask/threads?') ? ok(LISTS['/api/ask/threads']) : null), level: 'expert', flags: { workflowTests: true, requirements: true, runLabels: true },
  setup: (window) => { globalThis.DOMParser = window.DOMParser; } });
const D = 'DELETE';
const ROWS = [
  { at: 'connectors/sets/work', clicks: ['More for tracker', 'Remove from set'], names: ['tracker', 'Work', 'Site'], sent: [D, '/api/mcp/sets/work/members/manual%3Atracker'] },
  { at: 'connectors/sets/work', clicks: ['More for Work', 'Delete set'], names: ['Work'], sent: [D, '/api/mcp/sets/work'] },
  { at: 'connectors/servers', clicks: ['More for wiki', /^Remove/], names: ['wiki', 'Work'], sent: [D, '/api/mcp/servers/manual%3Awiki'] },
  { at: 'workflows/scripts/lint', clicks: ['.script-delete'], names: ['Lint all'], sent: [D, '/api/scripts/lint'] },
  { at: 'workflows/agents/two', clicks: ['.agent-card[data-agent-key="two"] .agent-delete'], names: ['Agent two'], sent: [D, '/api/agents/two'] },
  { at: 'workflows', clicks: ['More for "Graph one"', 'Delete…'], names: ['Graph one'], sent: [D, '/api/workflows/wf_g'] },
  { at: 'settings/presets', clicks: ['Delete'], names: ['Day work'], sent: [D, '/api/presets/pr_2'] },
  { at: 'settings/tags', clicks: ['More for web', 'Delete'], names: ['web', '3 runs'], sent: [D, '/api/labels/web'] },
  { at: 'settings/guardrails', clicks: ['Delete'], names: ['Loose'], sent: [D, '/api/guardrails/gr_2'] },
  { at: 'models/model/far', clicks: ['.mdl-act-more', 'Delete'], names: ['far', '2 jobs'], sent: [D, '/api/models/far'] },
  { at: `projects/${KEY}`, clicks: ['.pd-remove'], names: ['shop', 'Waits for it'], sent: [D, '/api/projects?name=shop'] },
  { at: 'workspaces/wks_1', clicks: ['.ws-delete'], names: ['Both', 'Waits for it'], sent: [D, '/api/workspaces/wks_1'] },
  { at: `projects/${KEY}/automations`, clicks: ['.automations-rule[data-rule="ru_1"] .pl-actions button:last-child'], names: ['rule'], sent: [D, '/api/automations/rules/ru_1'], stays: 'acme/shop' },
  { at: 'workflows/wf_g/tests', clicks: ['More for Example two', 'Delete'], names: ['Example two'], sent: [D, '/api/workflows/wf_g/tests/examples/2'] },
  { at: 'chat/ask_00000001', clicks: ['More for Old talk', /^Delete/], names: ['Old talk'], sent: [D, '/api/ask/threads/ask_00000001'] },
  { at: 'schedules', clicks: ['[data-key="s:sch_1"] .sx-row-btn', '[data-key="s:sch_1"] [data-act="delete"]'], names: ['Nightly'], sent: [D, '/api/schedules/sch_1'] },
  { at: 'schedules', clicks: ['[data-key="t:t2"] .sx-row-btn', '[data-key="t:t2"] [data-act="cancel"]'], names: ['Late run', 'Waits for it'], sent: [D, '/api/schedules/t2'] },
  { at: 'schedules', clicks: ['[data-chain="c1"] .sx-cancel-waiting'], names: ['1 run'], sent: ['POST', '/api/schedules/chains/cancel-waiting', { chainId: 'c1', expect: 1 }], stays: 'c1 first' },
  { at: 'schedules', clicks: ['[data-chain="c2"] .sx-cancel-waiting'], names: ['3 runs'], sent: ['POST', '/api/schedules/chains/cancel-waiting', { chainId: 'c2', expect: 3 }], stays: 'c2 first' },
  { at: 'settings/tags', clicks: ['More for web', 'Rename'], typed: 'API', names: ['web', 'api', '3 runs'], sent: ['POST', '/api/labels/rename', { from: 'web', to: 'API' }] },
  { at: 'running/live-one', clicks: ['.rd-stop'], no: 'Keep running', names: ['Run one'], sent: ['POST', '/api/stop', { runId: 'live-one' }] },
];
const QUIET = [
  { at: 'settings/memory', clicks: ['[data-line="m2"] [data-act="forget"]'], sent: [D, '/api/memory/lines/m2', { where: 'everywhere', rev: 'm2-r1' }], stays: 'Be brief.' },
  { at: 'settings/memory', clicks: ['[data-line="m1"] [data-act="more"]', '[data-line="m1"] [data-act="back"]'], sent: ['POST', '/api/memory/lines/m1/back', { where: 'everywhere', rev: 'm1-r1' }], stays: 'Store prices as whole cents.' },
  { at: 'running/live-two', clicks: ['.rd-pause'], sent: ['POST', '/api/pause', { runId: 'live-two' }], stays: 'Run two' },
  { at: 'schedules', clicks: ['[data-key="s:sch_1"] .sx-row-btn', '[data-key="s:sch_1"] [data-act="switch"]'], sent: ['POST', '/api/schedules/sch_1/pause'], stays: 'Nightly' },
  { at: 'schedules', clicks: ['[data-key="s:sch_2"] .sx-row-btn', '[data-key="s:sch_2"] [data-act="switch"]'], sent: ['POST', '/api/schedules/sch_2/resume'], stays: 'Weekly' },
  { at: 'schedules', clicks: ['[data-key="s:sch_1"] .sx-row-btn', '[data-key="s:sch_1"] [data-act="skip"]'], sent: ['POST', '/api/schedules/sch_1/skip-next'], stays: 'Nightly' },
  { at: 'schedules', clicks: ['[data-key="t:t2"] .sx-row-btn', '[data-key="t:t2"] [data-act="run"]'], sent: ['POST', '/api/schedules/t2/run-now'], stays: 'Late run' },
  { at: 'schedules', clicks: ['Start the next anyway'], sent: ['POST', '/api/schedules/chains/start-anyway', { chainId: 'c3' }], stays: 'Broke' },
  { at: 'schedules', clicks: ['Dismiss'], sent: ['POST', '/api/notifications/7/resolve', {}], stays: 'Report 7' },
  { at: 'schedules', clicks: ['Dismiss all'], sent: ['POST', '/api/notifications/resolve', { ids: [8, 7] }], stays: 'Report 7' },
  { at: `projects/${KEY}/automations`, clicks: ['.automations-rule[data-rule="ru_2"] .pl-actions button:nth-last-child(2)'], sent: ['PATCH', '/api/automations/rules/ru_2', { enabled: false }], stays: 'acme/shop' },
  { at: 'workspaces', clicks: ['.ws-sync-all'], sent: ['POST', `/api/projects/${KEY}/sync`, { mode: 'ff' }], stays: 'Both', more: {
    '/api/workspaces': { workspaces: [{ id: 'wks_1', name: 'Both', projectKeys: [KEY] }] },
    '/api/sync/projects': { projects: { [KEY]: { base: 'main', remote: 'origin', state: 'behind', behind: 2 } } } } },
];
const visible = (n) => { for (let x = n; x && x !== app.document.body; x = x.parentElement) if (x.hidden || x.classList.contains('hidden') || (x.tagName === 'DIALOG' && !x.hasAttribute('open'))) return false; return true; };
const nameOf = (n) => (n.getAttribute('aria-label') || n.textContent).replace(/\s+/g, ' ').trim();
const all = (sel) => [...app.document.querySelectorAll(sel)].filter(visible);
const isThere = (what) => typeof what === 'string' && /^[.[#]/.test(what) && all(what).length > 0;
async function press(what) {
  const hit = typeof what === 'string' && /^[.[#]/.test(what) ? all(what)[0]
    : all('button, [role=menuitem]').filter((n) => (what instanceof RegExp ? what.test(nameOf(n)) : nameOf(n) === what)).at(-1);
  assert.ok(hit, `there is no ${what}`);
  hit.click();
  await app.settle(6);
}
const question = () => all('#confirm-modal, dialog[open], #stop-modal, [role=dialog], [role=alertdialog]').at(-1);
const told = () => app.document.querySelector('#toasts').textContent + all('main > .view, #ask-panel, #stop-modal').map((v) => v.textContent).join(' ');

const LOST = () => Promise.reject(new TypeError('Failed to fetch'));
const REFUSED = () => fail(409, { error: 'the moon is full' });

async function pageOf({ at, clicks, stays, typed, more }) {
  let answer = null;
  const lists = { ...LISTS, ...more };
  await app.fresh({ fetchHandler: (url, { method = 'GET' } = {}) => {
    const { pathname } = new URL(url, 'http://localhost');
    if (method !== 'GET' && !pathname.endsWith('preview')) return answer();
    return lists[pathname] ? ok(lists[pathname]) : null;
  } });
  for (const x of ['one', 'two', 'three']) app.recv({ type: 'run-created', runId: `live-${x}`, pipelineId: `p-${x}`, title: `Run ${x}`, projectDir: '/repos/shop', status: 'running', kind: 'run', startedAt: '2026-01-01T00:00:00Z' });
  app.go(`#${at}`);
  await app.settle(20);
  app.recv({ type: 'state', runId: 'live-two', id: 'p-two', status: 'running', steps: [{ key: 's1', nodeId: 'n1', label: 'Plan', status: 'running' }], active: [{ nodeId: 'n1', key: 's1' }] });
  await app.settle(3);
  if (more) await waitFor(() => isThere(clicks[0]));
  const writes = () => app.calls.filter((c) => (c.opts.method || 'GET') !== 'GET' && !/preview$|history\/pr$/.test(c.url)).map((c) => [c.opts.method, c.url, ...(c.opts.body ? [JSON.parse(c.opts.body)] : [])]);
  const [last, ...first] = [...clicks].reverse();
  first.reverse();
  return {
    writes,
    start: async () => {
      if (!isThere(last)) for (const c of first) await press(c);
      await press(last);
      if (typed) { all('#confirm-modal input')[0].value = typed; await press('Save'); }
    },
    tellsBoth: async (sent, go) => {
      for (const [how, reply] of [['refused', REFUSED], ['lost', LOST]]) {
        answer = reply;
        app.calls.length = 0;
        app.document.querySelector('#toasts').replaceChildren();
        const before = told();
        await go();
        await app.settle(12);
        assert.deepEqual(writes(), [sent], how);
        if (how === 'refused') assert.match(told(), /the moon is full/i, 'the reason of the server');
        else assert.notEqual(told(), before, 'nothing says that the answer is lost');
        assert.equal(all('#toasts .toast.ok, #toasts [data-tone="ok"]').length, 0, `${how}: ${told()}`);
        assert.ok(all('main > .view, #side-chats').some((v) => v.textContent.includes(stays)), `${how}: ${stays} is gone from the page`);
        assert.ok(app.window.location.hash.startsWith(`#${at}`), `${how}: it went to ${app.window.location.hash}`);
      }
    },
  };
}

test('what a page deletes: No sends nothing, Yes sends the named thing once, and a refusal or a lost answer is told', async () => {
  await checkRows(ROWS.map((row) => ({ name: `${row.at} ${row.clicks.at(-1)}`, run: async () => {
    const page = await pageOf({ stays: row.names[0], ...row });
    const ask = async () => {
      await page.start();
      const box = question();
      assert.ok(box, 'it does not ask');
      for (const n of row.names) assert.ok(box.textContent.includes(n), `the question does not say "${n}": ${box.textContent}`);
      return [...box.querySelectorAll('button')].filter(visible);
    };
    (await ask()).find((b) => nameOf(b) === (row.no || 'Cancel')).click();
    await app.settle(6);
    assert.deepEqual(page.writes(), [], 'No is no');
    await page.tellsBoth(row.sent, async () => (await ask()).at(-1).click());
  } })).concat({ name: 'a project whose folder is of Worca, not known to the page', run: async () => {
    let sent = [];
    await app.fresh({ fetchHandler: (url, { method = 'GET' } = {}) => {
      if (method === 'DELETE') { sent.push(url); return fail(409, { code: 'DELETE_FOLDER_REQUIRED', displayPath: '~/Worca/shop' }); }
      const { pathname } = new URL(url, 'http://localhost');
      return LISTS[pathname] ? ok(LISTS[pathname]) : null;
    } });
    app.go(`#projects/${KEY}`);
    await app.settle(20);
    await press('.pd-remove');
    await press('#confirm-ok');
    assert.match(question().textContent, /~\/Worca\/shop.*deleted permanently/s, 'it asks again, with the folder');
    await press('Cancel');
    assert.deepEqual(sent, ['/api/projects?name=shop'], 'without a second yes the folder stays');
    await press('.pd-remove');
    await press('#confirm-ok');
    await press('#confirm-ok');
    assert.deepEqual(sent.at(-1), '/api/projects?name=shop&deleteFolder=1');
  } }, { name: 'a plugin, without and with its data', run: async () => {
    const sent = [];
    await app.fresh({ fetchHandler: (url, { method = 'GET' } = {}) => {
      if (method === 'DELETE') { sent.push(url); return ok({}); }
      const { pathname } = new URL(url, 'http://localhost');
      if (pathname === '/api/plugins') return ok({ plugins: [{ name: 'notes' }] });
      return LISTS[pathname] ? ok(LISTS[pathname]) : null;
    } });
    app.go('#marketplace/installed');
    await app.settle(20);
    for (const box of [[], ['.mk-purge-box']]) for (const what of ['More actions for notes', 'Remove…', ...box, '.mk-confirm']) await press(what);
    assert.deepEqual(sent, ['/api/plugins/notes', '/api/plugins/notes?purge=1'], 'its data goes only when that was asked for');
  } }));
});

test('what a page switches, starts or puts away goes out for the row that was clicked, and a refusal or a lost answer is told', async () => {
  await checkRows(QUIET.map((row) => ({ name: `${row.sent[1]}`, run: async () => {
    const page = await pageOf(row);
    await page.tellsBoth(row.sent, page.start);
  } })));
});
