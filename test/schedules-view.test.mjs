// test/schedules-view.test.mjs — the view's ticket accessors: every model ticket (upcoming() drops
// the ones more than a window out), an optimistic upsert by id, and a forget.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { assertRunIcon, assertNoRunIcon } from './helpers/run-icon.mjs';

const { window } = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost:4317/#schedules' });
for (const k of ['document', 'location', 'DOMParser']) Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
const { createSchedulesView } = await import('../ui/public/schedules-view.mjs');

const summary = { target: 'project', workflowId: 'wf_default', prompt: 'p', source: null, sourceBranch: null, mock: false };
const ticketAt = (id, ms, extra = {}) => ({ id, kind: 'once', scheduleId: null, title: id, runAt: new Date(Date.now() + ms).toISOString(),
  scheduledFor: new Date(Date.now() + ms).toISOString(), status: 'scheduled', ifMissed: 'run', graceMin: 360, summary, ...extra });
const SOON = ticketAt('t_soon', 3600_000);
const WEEK = ticketAt('t_week', 3 * 86400_000, { resumePipelineId: 'p_1' });

async function mount(extra = {}) {
  globalThis.fetch = async (url) => {
    const key = String(url).split('?')[0];
    const body = key === '/api/schedules' ? { schedules: [], tickets: [SOON, WEEK], counts: {}, ...extra } : { notifications: [], unread: 0 };
    return { ok: true, status: 200, json: async () => body };
  };
  const host = () => document.createElement('div');
  const hosts = { feedHost: host(), onceHost: host(), repeatingHost: host() };
  document.body.replaceChildren(hosts.feedHost, hosts.onceHost, hosts.repeatingHost);
  const view = createSchedulesView({ ...hosts, msgEl: document.createElement('p'), deps: { confirmModal: async () => true, targetLabel: () => '', workflowLabel: () => '' } });
  await view.load();
  return view;
}

test('tickets() lists every model ticket, including ones upcoming() leaves out', async () => {
  const view = await mount();
  try {
    assert.deepEqual(view.tickets().map((t) => t.id), ['t_soon', 't_week']);
    assert.deepEqual(view.upcoming(86400_000).map((t) => t.id), ['t_soon'], 'upcoming() drops a ticket more than 24h out');
  } finally { view.destroy(); }
});

test('noteTicket() upserts by id; forgetTicket() removes one', async () => {
  const view = await mount();
  try {
    view.noteTicket({ ...WEEK, status: 'firing' });
    assert.equal(view.tickets().length, 2, 'same id: replaced, not appended');
    assert.equal(view.tickets().find((t) => t.id === 't_week').status, 'firing');
    view.noteTicket(ticketAt('t_new', 7200_000, { resumePipelineId: 'p_2' }));
    assert.deepEqual(view.tickets().map((t) => t.id), ['t_soon', 't_week', 't_new']);
    view.forgetTicket('t_week');
    assert.deepEqual(view.tickets().map((t) => t.id), ['t_soon', 't_new']);
    view.forgetTicket('nope');
    assert.equal(view.tickets().length, 2, 'an unknown id is a no-op');
  } finally { view.destroy(); }
});

test('chains() is empty without a server list, and reflects the loaded chains otherwise', async () => {
  const bare = await mount();
  try {
    assert.deepEqual(bare.chains(), []);
  } finally { bare.destroy(); }
  const chains = [{ id: 'c_1', tickets: ['t_soon', 't_week'] }];
  const view = await mount({ chains });
  try {
    assert.deepEqual(view.chains(), chains);
    assert.equal(view.chains(), view.chains(), 'the same array until the next load()');
  } finally { view.destroy(); }
});

test('a row that follows a preset names it; a deleted preset says the next run will fail', async () => {
  const live = ticketAt('t_preset', 3600_000, { presetId: 'rp_aaaaaaaaaaaa', presetName: 'Quick fix' });
  const gone = ticketAt('t_gone', 7200_000, { presetId: 'rp_bbbbbbbbbbbb', presetName: null, presetGoneName: 'Old fix' });
  const view = await mount({ tickets: [live, gone] });
  try {
    const text = document.body.textContent;
    assert.match(text, /preset Quick fix/);
    assert.match(text, /Quick fix \(read when the run starts\)/);
    assert.match(text, /preset deleted/);
    assert.match(text, /Old fix \(deleted: the next run will fail\)/);
  } finally { view.destroy(); }
});

test('a request that carries a pr shows a Pull request row in Details; one without shows none', async () => {
  const withPr = ticketAt('t_pr', 3600_000, { summary: { ...summary, pr: { open: 'draft', slices: 'one' } } });
  const without = ticketAt('t_nopr', 7200_000);
  const view = await mount({ tickets: [withPr, without] });
  try {
    const rows = (id) => [...document.querySelector(`[data-id="${id}"]`).querySelectorAll('.sched-kv')].map((r) => r.textContent);
    // M5 (08-7b Δ30): a stored request's old slices mode is not shown; the row names the open choice only.
    assert.ok(rows('t_pr').includes('Pull requestCreate a draft PR'), rows('t_pr').join('|'));
    assert.equal(rows('t_nopr').some((t) => t.startsWith('Pull request')), false);
  } finally { view.destroy(); }
});

test('run 4 D22: feed messages read as plain words; the raw detail is kept for the tooltip', async () => {
  const { plainFeedMessage } = await import('../ui/public/schedules-view.mjs');
  assert.deepEqual(plainFeedMessage('paused (drain): Paused while worca was stopping'),
    { text: 'paused · worca was stopping', detail: 'Paused while worca was stopping' });
  assert.deepEqual(plainFeedMessage("paused (usage limit): You've hit your usage limit — resume on Claude, Copilot or Cursor to continue now."),
    { text: 'paused · usage limit reached. Resume on Claude, Copilot or Cursor to continue now.', detail: "You've hit your usage limit" });
  assert.deepEqual(plainFeedMessage('paused (usage limit). resume on Claude to continue now.'),
    { text: 'paused · usage limit reached. Resume on Claude to continue now.', detail: '' });
  assert.deepEqual(plainFeedMessage('ended with an error: spawn ENOENT'), { text: 'ended with an error', detail: 'spawn ENOENT' });
  assert.deepEqual(plainFeedMessage('could not start: project not found.'), { text: 'could not start', detail: 'project not found' });
  assert.deepEqual(plainFeedMessage('finished.'), { text: 'finished.', detail: '' });
  assert.deepEqual(plainFeedMessage('paused (something new): x'), { text: 'paused', detail: 'x' });
});

test('a resolved problem in the feed reads as resolved, says what happened next, opens its run, and counts nowhere', async () => {
  const at = new Date(Date.now() - 3600_000).toISOString();
  const row = (extra) => ({ scope: 'schedule', scheduleId: null, projectDir: '/p', createdAt: at, readAt: null, resolvedAt: null, ...extra });
  const feed = [
    row({ id: 3, kind: 'started', severity: 'info', ticketId: 't_res', pipelineId: 'p_run2', title: 'Run 2', message: 'started after all, when ‘Chat MCP’ finished.', unread: false }),
    row({ id: 2, kind: 'missed', severity: 'problem', ticketId: 't_open', pipelineId: null, title: 'Still missed', message: 'was waiting for ‘A’, which was stopped.', unread: true }),
    // `unread: true` on a resolved row: an older server, or a row marked unread again — the view still never counts it.
    row({ id: 1, kind: 'missed', severity: 'problem', ticketId: 't_res', pipelineId: 'p_run2', title: 'Run 2', message: 'was waiting for ‘Chat MCP’, which was interrupted.', unread: true, resolvedAt: at }),
  ];
  globalThis.fetch = async (url) => {
    const key = String(url).split('?')[0];
    const body = key === '/api/schedules' ? { schedules: [], tickets: [ticketAt('t_open', -3600_000, { status: 'missed' })], counts: {} } : { notifications: feed, unread: 1 };
    return { ok: true, status: 200, json: async () => body };
  };
  const opened = [];
  const tabsHost = document.createElement('div');
  for (const t of ['activity', 'once', 'repeating']) { const b = document.createElement('button'); b.dataset.tab = t; tabsHost.append(b); }
  const hosts = { feedHost: document.createElement('div'), onceHost: document.createElement('div'), repeatingHost: document.createElement('div') };
  document.body.replaceChildren(tabsHost, hosts.feedHost, hosts.onceHost, hosts.repeatingHost);
  const view = createSchedulesView({ tabsHost, ...hosts, msgEl: document.createElement('p'),
    deps: { confirmModal: async () => true, targetLabel: () => '', workflowLabel: () => '', openRun: (x) => opened.push(x) } });
  try {
    await view.load();
    const item = (id) => hosts.feedHost.querySelector(`.sched-feed-item[data-id="${id}"]`);
    const buttons = (id) => [...item(id).querySelectorAll('button')].map((b) => b.textContent);
    const res = item(1);
    assert.ok(res.classList.contains('resolved'));
    assert.ok(!res.classList.contains('unread'), 'never painted as unread');
    assert.equal(res.querySelector('.badge').className, 'badge grey', 'neutral, not amber');
    assert.equal(res.querySelector('.sched-feed-resolved').textContent, 'Resolved · started after all, when ‘Chat MCP’ finished.');
    assert.deepEqual(buttons(1), ['Open run']);
    res.querySelector('.sched-feed-open').click();
    assert.deepEqual(opened, [{ pipelineId: 'p_run2', projectDir: '/p' }]);
    assert.equal(item(3).querySelector('.badge').textContent, 'Started');
    // The open miss is still a problem: amber, unread, Run now + Mark read.
    const open = item(2);
    assert.ok(open.classList.contains('unread')); assert.ok(!open.classList.contains('resolved'));
    assert.equal(open.querySelector('.badge').className, 'badge amber');
    assert.equal(open.querySelector('.sched-feed-resolved'), null);
    assert.deepEqual(buttons(2), ['Run now', 'Mark read']);
    // Counts: only the open problem.
    assert.equal(tabsHost.querySelector('[data-tab="activity"]').textContent, 'Activity · 1');
    const seg = (label) => [...hosts.feedHost.querySelectorAll('.seg button')].find((b) => b.textContent.startsWith(label));
    assert.equal(seg('Unread').textContent, 'Unread · 1');
    seg('Problems').click();
    assert.deepEqual([...hosts.feedHost.querySelectorAll('.sched-feed-item')].map((r) => r.dataset.id), ['2']);
    seg('Unread').click();
    assert.deepEqual([...hosts.feedHost.querySelectorAll('.sched-feed-item')].map((r) => r.dataset.id), ['2']);
  } finally { view.destroy(); }
});

test('a resolved miss with no run says only Resolved; one whose run is known but has no started entry says it started', async () => {
  const at = new Date(Date.now() - 3600_000).toISOString();
  const feed = [
    { id: 5, scope: 'schedule', kind: 'missed', severity: 'problem', ticketId: 't_a', scheduleId: null, pipelineId: null, projectDir: '/p', title: 'A', message: 'was due.', createdAt: at, unread: false, resolvedAt: at },
    { id: 4, scope: 'schedule', kind: 'failed', severity: 'problem', ticketId: 't_b', scheduleId: null, pipelineId: 'p_b', projectDir: '/p', title: 'B', message: 'could not start: x.', createdAt: at, unread: false, resolvedAt: at },
  ];
  globalThis.fetch = async (url) => ({ ok: true, status: 200, json: async () => (String(url).startsWith('/api/schedules') ? { schedules: [], tickets: [], counts: {} } : { notifications: feed, unread: 0 }) });
  const hosts = { feedHost: document.createElement('div'), onceHost: document.createElement('div'), repeatingHost: document.createElement('div') };
  document.body.replaceChildren(hosts.feedHost, hosts.onceHost, hosts.repeatingHost);
  const view = createSchedulesView({ ...hosts, msgEl: document.createElement('p'), deps: { confirmModal: async () => true, targetLabel: () => '', workflowLabel: () => '', openRun: () => {} } });
  try {
    await view.load();
    const note = (id) => hosts.feedHost.querySelector(`.sched-feed-item[data-id="${id}"] .sched-feed-resolved`).textContent;
    assert.equal(note(5), 'Resolved.');
    assert.equal(note(4), 'Resolved · the run started after all.');
    assert.equal(hosts.feedHost.querySelector('.sched-feed-item[data-id="5"] .sched-feed-open'), null, 'no run: no Open run');
  } finally { view.destroy(); }
});

test('#1706: the three Run now buttons (waiting row, series row, missed notice) show the run icon; Resume now does not', async () => {
  const SERIES = { id: 'sch_1', kind: 'recurring', title: 'Nightly', rule: { freq: 'daily', interval: 1, time: '02:00', tz: 'UTC' }, sentence: 'Every day at 02:00',
    tz: 'UTC', overlap: 'skip', maxFailures: 3, failureStreak: 0, ifMissed: 'run', graceMin: 360, status: 'active', pauseReason: null,
    nextRunAt: new Date(Date.now() + 3600_000).toISOString(), lastResult: null, summary };
  const missed = ticketAt('t_missed', -3600_000, { status: 'missed' });
  const feed = [{ id: 1, kind: 'missed', severity: 'problem', scope: 'schedule', scheduleId: null, ticketId: 't_missed', pipelineId: null, projectDir: '/p',
    title: 'Missed', message: 'was due while worca was off.', unread: true, readAt: null, resolvedAt: null, createdAt: new Date().toISOString() }];
  globalThis.fetch = async (url) => {
    const key = String(url).split('?')[0];
    const body = key === '/api/schedules' ? { schedules: [SERIES], tickets: [SOON, WEEK, missed], counts: {} } : { notifications: feed, unread: 1 };
    return { ok: true, status: 200, json: async () => body };
  };
  const hosts = { feedHost: document.createElement('div'), onceHost: document.createElement('div'), repeatingHost: document.createElement('div') };
  document.body.replaceChildren(hosts.feedHost, hosts.onceHost, hosts.repeatingHost);
  const view = createSchedulesView({ ...hosts, msgEl: document.createElement('p'),
    deps: { confirmModal: async () => true, targetLabel: () => '', workflowLabel: () => '', labelResumeTarget: () => 'x' } });
  try {
    await view.load();
    const buttons = (host) => [...host.querySelectorAll('button')];
    const named = (host, text) => buttons(host).filter((b) => b.textContent === text);
    const once = (id) => hosts.onceHost.querySelector(`[data-id="${id}"]`);
    assertRunIcon(named(once('t_soon'), 'Run now')[0], 'Run now');
    assertNoRunIcon(named(once('t_week'), 'Resume now')[0]);
    assertRunIcon(named(hosts.repeatingHost, 'Run now')[0], 'Run now');
    assertRunIcon(named(hosts.feedHost, 'Run now')[0], 'Run now');
    const others = [hosts.feedHost, hosts.onceHost, hosts.repeatingHost].flatMap(buttons).filter((b) => b.textContent !== 'Run now');
    assert.ok(others.length > 3);
    for (const b of others) assertNoRunIcon(b);
  } finally { view.destroy(); }
});

test('a run sequence member: If it fails says it waits for its sequence, and it has no Run now, Change… or Cancel (Δ6)', async () => {
  const held = ticketAt('t_held', 0, { runAt: '9999-12-31T00:00:00.000Z', after: { kind: 'ticket', id: 't_soon', title: 'Roles', policy: 'hold', status: 'scheduled' } });
  const plain = ticketAt('t_chain', 0, { runAt: '9999-12-31T00:00:00.000Z', after: { kind: 'ticket', id: 't_soon', title: 'Roles', policy: 'done', status: 'scheduled' } });
  globalThis.fetch = async (url) => {
    const key = String(url).split('?')[0];
    const body = key === '/api/schedules' ? { schedules: [], tickets: [SOON, held, plain, { ...held, id: 't_mheld', status: 'missed' }], counts: {} } : { notifications: [], unread: 0 };
    return { ok: true, status: 200, json: async () => body };
  };
  const hosts = { feedHost: document.createElement('div'), onceHost: document.createElement('div'), repeatingHost: document.createElement('div') };
  const msgEl = document.createElement('p');
  document.body.replaceChildren(hosts.feedHost, hosts.onceHost, hosts.repeatingHost, msgEl);
  const view = createSchedulesView({ ...hosts, msgEl, deps: { confirmModal: async () => true, targetLabel: () => '', workflowLabel: () => '' } });
  try {
    await view.load();
    const card = (id) => hosts.onceHost.querySelector(`[data-id="${id}"]`);
    const rows = (id) => [...card(id).querySelectorAll('.sched-kv')].map((r) => r.textContent);
    assert.ok(rows('t_held').includes('If it failsWait for its run sequence'), rows('t_held').join('|'));
    assert.ok(rows('t_chain').includes('If it failsDo not start'));
    // Plan 04 Δ6: the server refuses a member's Run now, change and cancel (SEQUENCE_TICKET_REFUSAL): the page offers none;
    // the sequence is answered from its group page (Retry, Skip, Cancel the rest). A plain after-ticket keeps all three.
    const buttons = (id) => [...card(id).querySelectorAll('.sched-acts button')].map((b) => b.textContent);
    assert.deepEqual(buttons('t_held'), ['Schedule next…']);
    assert.deepEqual(buttons('t_chain'), ['Run now', 'Change…', 'Cancel', 'Schedule next…']);
    assert.deepEqual(buttons('t_mheld'), [], 'a missed member: none either (a missed ticket offers no Schedule next…)');
  } finally { view.destroy(); document.body.replaceChildren(); }
});

test('the feed words a sequence_stopped item Stopped in red, with Open when its group is known', async () => {
  // Plan 04 C10 / Δ5: one Open, the group page (deps.groupHrefOf from app.js's run groups); never Open run; no group, no button.
  const at = new Date(Date.now() - 3600_000).toISOString();
  const row = (extra) => ({ scope: 'schedule', scheduleId: null, projectDir: '/p', createdAt: at, readAt: null, resolvedAt: null, severity: 'problem',
    kind: 'sequence_stopped', title: 'Onboarding', message: '“Invites” failed. 2 runs after it are waiting.', ...extra });
  const feed = [
    row({ id: 3, ticketId: 't_known', pipelineId: 'p_known', unread: true }),
    row({ id: 2, ticketId: 't_gone', pipelineId: 'p_gone', unread: false }),
    row({ id: 1, ticketId: 't_known', pipelineId: 'p_known', unread: false, resolvedAt: at }),
    // Another kind on the same ticket keeps Open run: only a sequence_stopped item asks for its group.
    row({ id: 4, kind: 'failed', ticketId: 't_known', pipelineId: 'p_known', unread: false, message: 'could not start: x.' }),
  ];
  globalThis.fetch = async (url) => ({ ok: true, status: 200, json: async () => (String(url).startsWith('/api/schedules') ? { schedules: [], tickets: [], counts: {} } : { notifications: feed, unread: 1 }) });
  const hosts = { feedHost: document.createElement('div'), onceHost: document.createElement('div'), repeatingHost: document.createElement('div') };
  document.body.replaceChildren(hosts.feedHost, hosts.onceHost, hosts.repeatingHost);
  const asked = [];
  const opened = [];
  const groupHrefOf = (n) => { asked.push([n.pipelineId, n.ticketId]); return n.ticketId === 't_known' ? '#group/seq_0a1b2c3d' : null; };
  const prev = location.hash;
  const view = createSchedulesView({ ...hosts, msgEl: document.createElement('p'),
    deps: { confirmModal: async () => true, targetLabel: () => '', workflowLabel: () => '', openRun: (x) => opened.push(x), groupHrefOf } });
  try {
    await view.load();
    const item = (id) => hosts.feedHost.querySelector(`.sched-feed-item[data-id="${id}"]`);
    const buttons = (id) => [...item(id).querySelectorAll('button')].map((b) => b.textContent);
    assert.equal(item(3).querySelector('.badge').className, 'badge red');
    assert.equal(item(3).querySelector('.badge').textContent, 'Stopped');
    assert.equal(item(3).querySelector('.sched-feed-text').textContent, 'Onboarding “Invites” failed. 2 runs after it are waiting.');
    assert.deepEqual(buttons(3), ['Open', 'Mark read']);
    assert.deepEqual(buttons(2), [], 'its group is not known: no button, never Open run');
    assert.ok(asked.some(([p, t]) => p === 'p_gone' && t === 't_gone'), 'the notice is handed over whole');
    item(3).querySelector('.sched-feed-open').click();
    assert.equal(location.hash, '#group/seq_0a1b2c3d');
    assert.deepEqual(opened, [], 'not the run page');
    // Resolved (a verb answered it): grey, "Resolved.", and still one Open.
    assert.equal(item(1).querySelector('.badge').className, 'badge grey');
    assert.equal(item(1).querySelector('.sched-feed-resolved').textContent, 'Resolved.');
    assert.deepEqual(buttons(1), ['Open']);
    assert.deepEqual(buttons(4), ['Open run']);
    item(4).querySelector('.sched-feed-open').click();
    assert.deepEqual(opened, [{ pipelineId: 'p_known', projectDir: '/p' }]);
  } finally { view.destroy(); location.hash = prev; document.body.replaceChildren(); }
});
