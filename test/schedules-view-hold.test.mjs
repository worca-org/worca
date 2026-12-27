import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { checkRows } from './helpers/rows.mjs';

const { window } = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost:4317/#schedules' });
for (const k of ['document', 'location', 'DOMParser']) Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
const { createSchedulesView } = await import('../ui/public/schedules-view.mjs');

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };
const SOON = new Date(Date.now() + 3600_000).toISOString();
const summary = { target: 'project', workflowId: 'wf_default', prompt: 'p', source: null, sourceBranch: null, mock: false };
const SERIES = { id: 'sch_1', kind: 'recurring', title: 'Nightly', rule: { freq: 'daily', interval: 1, time: '02:00', tz: 'UTC', anchor: '2026-01-01', end: { type: 'never' } },
  sentence: 'Every day at 02:00', tz: 'UTC', overlap: 'skip', maxFailures: 3, failureStreak: 0, ifMissed: 'run', graceMin: 360, status: 'active', pauseReason: null,
  nextRunAt: SOON, lastResult: null, summary };

function mount(held, { lists = {}, answer = {}, status = 200 } = {}) {
  const calls = [];
  const said = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  globalThis.fetch = async (url, init = {}) => {
    const key = `${init.method || 'GET'} ${String(url).split('?')[0]}`;
    calls.push(key);
    const json = (body) => ({ ok: true, status: 200, json: async () => body });
    if (key === held) { await gate; return json({ status: 'queued' }); }
    if (key === 'GET /api/schedules') return json({ schedules: [SERIES], tickets: [], counts: {}, ...lists });
    if (key === 'GET /api/notifications') return json({ notifications: lists.notifications || [], unread: 0 });
    return key.startsWith('GET') ? json({}) : { ok: status < 400, status, json: async () => answer };
  };
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  const msgEl = document.createElement('p');
  const view = createSchedulesView({ host, msgEl, deps: { confirmModal: async () => true, workflowLabel: () => '', notify: (n) => said.push(n) } });
  return { view, calls, release, host, said, msgEl };
}
const ACT = { 'Run now': 'run', 'Skip next': 'skip' };
const btn = (host, text) => host.querySelector(`.sx-row[data-key="s:sch_1"] .sx-acts [data-act="${ACT[text]}"]`);
const openSeries = (host) => host.querySelector('.sx-row[data-key="s:sch_1"] .sx-row-btn').click();

test('Run now and Skip next send one request per schedule until it and the reload finish', async () => {
  await checkRows(['Run now', 'Skip next'].map((label) => ({ name: `${label}: a double click acts once`, run: async () => {
    const verb = label === 'Run now' ? 'run-now' : 'skip-next';
    const key = `POST /api/schedules/sch_1/${verb}`;
    const m = mount(key);
    try {
      await m.view.load();
      openSeries(m.host);
      const first = btn(m.host, label);
      first.click();
      first.click();
      await settle();
      assert.equal(btn(m.host, 'Run now').disabled, true, 'Run now is held while the request runs');
      assert.equal(btn(m.host, 'Skip next').disabled, true, 'Skip next is held while the request runs');
      await m.view.load();
      assert.equal(btn(m.host, label).disabled, true, 'a repaint keeps the hold');
      btn(m.host, label).dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      await settle();
      assert.equal(m.calls.filter((c) => c === key).length, 1, 'one request, however many clicks');

      m.release();
      await settle();
      assert.equal(btn(m.host, 'Run now').disabled, false, 'free again once the request and reload finish');
      assert.equal(btn(m.host, 'Skip next').disabled, false);
    } finally { m.view.destroy(); }
  } })));
});

const ticket = (id, more) => ({ id, kind: 'once', scheduleId: null, title: `Run ${id}`, projectDir: '/a/web', runAt: SOON, status: 'scheduled', ifMissed: 'run', graceMin: 360, after: null, summary, ...more });
const notice = (id, kind, more) => ({ id, kind, title: 'Notice', message: 'It did not start.', createdAt: new Date().toISOString(), ...more });
const member = (ticketId, more) => ({ ticketId, title: `Run ${ticketId}`, state: 'waiting', ...more });
const LISTS = {
  schedules: [SERIES, { ...SERIES, id: 'sch_2', title: 'Weekly', status: 'paused' }],
  tickets: [ticket('tk_1'), ticket('tk_missed', { status: 'missed', runAt: new Date(Date.now() - 3600_000).toISOString(), failReason: 'Worca was not running.' })],
  stoppedChains: [{ id: 'ch_1', members: [member('tk_stop', { state: 'failed', ticketStatus: 'missed' }), member('tk_next', { ticketStatus: 'scheduled', after: 1 })] }],
  notifications: [notice(1, 'missed', { ticketId: 'tk_missed' }), notice(2, 'missed', { scheduleId: 'sch_1' }), notice(3, 'paused', { scheduleId: 'sch_2' })],
};
const START = ['s:sch_1 run', 's:sch_2 run', 't:tk_1 run', 'n:1 run', 'n:2 run-series', 'stop:ch_1 start-anyway'];
const CHANGE = ['s:sch_1 skip', 's:sch_1 switch', 's:sch_2 switch', 's:sch_1 delete', 't:tk_1 cancel', 'n:1 cancel', 'n:3 resume-series', 'n:3 dismiss', 'ch_1 cancel-waiting'];
const WHY = 'the team limit is reached';

test('an action on a schedule that the server turns down says why, and never that it was done', async () => {
  const refusals = [{ status: 409, answer: { error: WHY } }, { status: 500, answer: { error: WHY } }];
  const notStarted = ['failed', 'skipped'].map((status) => ({ status: 200, answer: { runId: 'tk_9', status, failReason: WHY } }));
  const cases = [...[...START, ...CHANGE].flatMap((act) => refusals.map((r) => [act, r])), ...START.flatMap((act) => notStarted.map((r) => [act, r]))];
  await checkRows(cases.map(([what, reply]) => ({ name: `${what}, answered ${reply.status} ${reply.answer.status || ''}`, run: async () => {
    const [key, act] = what.split(' ');
    const m = mount(null, { lists: LISTS, ...reply });
    try {
      await m.view.load();
      m.host.querySelector(`[data-key="${key}"] .sx-row-btn`)?.click();
      m.host.querySelector(`[data-key="${key}"] [data-act="${act}"]`).click();
      await settle(); await settle();
      const words = [...m.said.map((n) => `${n.tone}: ${n.title} ${n.detail}`), m.msgEl.textContent && `${m.msgEl.className}: ${m.msgEl.textContent}`, m.host.querySelector('.sx-note')?.textContent].filter(Boolean);
      assert.equal(words.length, 1, `one message: ${words.join(' | ') || 'none'}`);
      assert.match(words[0], /\berr: .*the team limit is reached/);
    } finally { m.view.destroy(); }
  } })));
});
