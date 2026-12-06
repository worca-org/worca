// test/ui-chat-run-line-row.test.mjs — chat flow plan C18: a run's one line in the conversation. The word and the step
// the card beside the chat says, the time, Stop by the old card's rule (a run this tab has live while it works, asks or
// is paused; any other run only while paused; never an interrupted one), View run, a sequence's View runs, a run that
// is gone, and the three data attributes the moment track reads. Also the run source the line reads (run-source.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

import { createRunLineRow, buildRunLineCard } from '../ui/public/chat/run-line-row.mjs';
import { progressIdent, runRefOf, resolveRun, adoptLink, createRunSource } from '../ui/public/chat/run-source.mjs';
import { cardStatus } from '../ui/public/chat/moments.mjs';
import { NO_PROJECT_KEY, NO_PROJECT_NAME } from '../src/shared/no-project.mjs';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { cssRules } from './helpers/css-rules.mjs';

const RUN_ID = '0f0f0f0f-0000-4000-8000-0000000000aa';
const PID = 'a1b2c3d4';
const SEQ_ID = 'seq_0123456789ab';
const settle = async (n = 6) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0)); };
const click = (el) => el.dispatchEvent(new el.ownerDocument.defaultView.Event('click', { bubbles: true }));

// ---- the planning run of a growing sequence: Read → Write the plans (fans out over plans) → Check
const port = (id, extra = {}) => ({ id, type: 'md', required: false, loop: false, expands: false, ...extra });
const node = (id, label, x, inputs = [port('in')]) => ({ id, kind: 'agent', key: id.slice(2), label, x, y: 0, ports: { inputs, outputs: [], await: false } });
const wire = (id, from, fromPort, to, toPort) => ({ id, from: { node: from, port: fromPort }, to: { node: to, port: toPort }, loop: false });
const PLANNER = { version: 2, graph: {
  nodes: [{ id: 'n_task', kind: 'task', label: 'Task', x: 0, y: 0 }, node('n_read', 'Read the task', 200),
    node('n_write', 'Write the plans', 400, [port('in'), port('plan', { type: 'json', expands: true })]),
    node('n_check', 'Check', 600), { id: 'n_end', kind: 'end', label: 'End', x: 800, y: 0 }],
  wires: [wire('w1', 'n_task', 'task', 'n_read', 'in'), wire('w2', 'n_read', 'plans', 'n_write', 'plan'),
    wire('w3', 'n_write', 'out', 'n_check', 'in'), wire('w4', 'n_check', 'pass', 'n_end', 'result')],
} };
const TITLES = ['Roles and permissions', 'Invites', 'Billing data', 'Billing page'];
const row = (nodeId, n, over = {}) => ({ executionId: `x:${nodeId}:${n}`, nodeId, kind: 'cycle', ordinal: n, cycle: n, status: 'done', ...over });
const slice = (t, status) => row('n_write', 1, { executionId: `x:n_write:1:p1t${t}`, kind: 'task', taskId: `t${t}`, title: TITLES[t - 1],
  phaseOrdinal: 1, taskIndex: t, taskTotal: 4, parentExecutionId: 'x:n_write:1', status });

/** A run as app.js's askRunStore hands it out (`source: 'live'`), or as a REST read gives it (`source: 'rest'`). */
function snap(status, { source = 'live', run = {}, ...extra } = {}) {
  return { source, runId: RUN_ID, pipelineId: PID, title: 'Fix the login bug', status, projectKey: 'acme-0001', workspaceId: null,
    projectDir: '/repos/acme', branch: 'worca-cc/fix-login', terminal: ['done', 'stopped', 'error', 'interrupted'].includes(status),
    run: { status, active: status === 'running' ? [{ nodeId: 'n_impl' }] : [], ...run }, ...extra };
}

function makeCtx({ runs = new Map(), fetch = null, readSequence = null } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><main id="m"></main></body></html>', { url: 'http://localhost/' });
  const doc = dom.window.document;
  const rec = { opened: [], stops: [], fetches: [], reads: [], subs: 0, unsubs: 0 };
  const listeners = new Set();
  const runStore = {
    get: (id) => runs.get(id) || null,
    byPipeline: (pid) => [...runs.values()].find((s) => s.pipelineId === pid) || null,
    subscribe: (fn) => { rec.subs += 1; listeners.add(fn); return () => { rec.unsubs += 1; listeners.delete(fn); }; },
  };
  const ctx = {
    doc, win: dom.window, runStore,
    openRun: (ref, opts) => rec.opened.push({ ref, opts }),
    fetch: async (url) => { rec.fetches.push(url); const r = fetch ? fetch(url) : { status: 404, body: {} };
      return { ok: r.status < 400, status: r.status, json: async () => r.body }; },
    readSequence: async (id) => { rec.reads.push(id); return readSequence ? readSequence(id) : null; },
  };
  const controls = { stop: (ref, onStopped) => rec.stops.push({ ref, onStopped }) };
  return { dom, doc, ctx, rec, runs, controls, poke: (id, type) => { for (const fn of [...listeners]) fn(id, type); } };
}

async function line(t, { ident = { runId: RUN_ID, pipelineId: PID, projectKey: 'acme-0001' }, link = null, controls = t.controls, now } = {}) {
  const r = createRunLineRow({ doc: t.doc, win: t.dom.window, ctx: t.ctx, controls, ident, link, title: 'Fix the login bug', ...(now ? { now } : {}) });
  t.doc.getElementById('m').appendChild(r.el);
  await settle();
  const q = (s) => r.el.querySelector(s);
  return { row: r, el: r.el, q, words: () => [q('.rpc-line-word').textContent, q('.rpc-line-step').textContent, q('.rpc-line-time').textContent] };
}
const shown = (b) => !!b && !b.hidden;

test('the markup: p.rpc-line[data-line=started] with the dot, the word, the title, the step, the time, Stop and View run', async () => {
  const t = makeCtx({ runs: new Map([[RUN_ID, snap('running')]]) });
  const l = await line(t);
  assert.equal(l.el.tagName, 'P');
  assert.equal(l.el.dataset.line, 'started');
  assert.deepEqual([...l.el.children].map((c) => c.className.split(' ').find((k) => k.startsWith('rpc-line') || k === 'status-dot')),
    ['status-dot', 'rpc-line-word', 'rpc-line-title', 'rpc-line-step', 'rpc-line-time', 'rpc-line-stop', 'rpc-line-act']);
  assert.equal(l.q('.rpc-line-title').textContent, 'Fix the login bug');
  assert.equal(l.q('.rpc-line-stop').textContent, 'Stop');
  assert.equal(l.q('.rpc-line-act').textContent, 'View run');
  assert.ok(l.q('.rpc-line-stop').classList.contains('link-btn') && l.q('.rpc-line-act').classList.contains('link-btn'));
  assert.equal(l.q('.rpc-line-stop').type, 'button');
});

test('it says the step and the time: Planning · 1 of 4 plans · 3:20', async () => {
  const view = { id: SEQ_ID, title: 'Team accounts', state: 'working', grow: { state: 'pending', workflowId: 'wf_build' },
    members: [{ position: 1, title: 'Plan: Team accounts', state: 'working', run: 'p_plan01', plans: true, dependsOn: [] }] };
  const planning = { source: 'live', runId: 'r-plan', pipelineId: 'p_plan01', status: 'running', terminal: false,
    run: { stepper: PLANNER, status: 'running', steps: [row('n_read', 1), slice(1, 'done'), slice(2, 'start')],
      active: [{ nodeId: 'n_write', executionId: 'x:n_write:1' }], elapsedMs: 200_000 } };
  const t = makeCtx({ runs: new Map([['r-plan', planning]]), readSequence: () => view });
  const l = await line(t, { ident: { sequenceId: SEQ_ID } });
  assert.deepEqual(t.rec.reads, [SEQ_ID]);
  assert.deepEqual(l.words(), ['Planning', '1 of 4 plans', '3:20']);
  assert.equal(l.el.dataset.text, 'Planning · 1 of 4 plans');
  assert.equal(l.el.dataset.state, 'working');
  // A run (not a sequence) with a manifest says its status line's headline: the step's label and where it is.
  const r = makeCtx({ runs: new Map([[RUN_ID, snap('running', { run: planning.run })]]) });
  const one = await line(r);
  assert.deepEqual(one.words(), ['Write the plans', 'task 2 of 4', '3:20']);
  // Without a manifest: runModel's word and no step.
  const plain = makeCtx({ runs: new Map([[RUN_ID, snap('running', { run: { elapsedMs: 65_000 } })]]) });
  const p = await line(plain);
  assert.deepEqual(p.words(), ['Working', '', '1:05']);
  assert.equal(p.q('.rpc-line-step').hidden, true);
});

test('the time ticks once a second through update(), and an hour reads 1h 12m', async () => {
  let at = 1_000_000;
  const s = snap('running', { run: { elapsedMs: 10_000, elapsedSince: 1_000_000 } });
  const t = makeCtx({ runs: new Map([[RUN_ID, s]]) });
  const l = await line(t, { now: () => at });
  assert.equal(l.words()[2], '0:10');
  at += 1000;
  l.row.update();
  assert.equal(l.words()[2], '0:11');
  at += 72 * 60_000;
  l.row.update();
  assert.equal(l.words()[2], '1h 12m');
});

test("Stop shows while a run this tab has live works, asks or is paused, and calls the stop control with the run's ref (its project and branch)", async () => {
  for (const [status, extra] of [['running', {}], ['running', { pendingQuestion: { id: 'q1' } }], ['paused', {}], ['starting', {}], ['pausing', {}]]) {
    const t = makeCtx({ runs: new Map([[RUN_ID, snap(status, extra)]]) });
    const l = await line(t);
    assert.equal(shown(l.q('.rpc-line-stop')), true, `${status} ${JSON.stringify(extra)}`);
  }
  const t = makeCtx({ runs: new Map([[RUN_ID, snap('running')]]) });
  const l = await line(t);
  click(l.q('.rpc-line-stop'));
  assert.equal(t.rec.stops.length, 1);
  assert.deepEqual(t.rec.stops[0].ref, { runId: RUN_ID, pipelineId: PID, projectKey: 'acme-0001', workspaceId: null,
    projectDir: '/repos/acme', title: 'Fix the login bug', branch: 'worca-cc/fix-login', status: 'running' });
  // Once stopped, the line reads its run again.
  t.ctx.fetch = async (url) => { t.rec.fetches.push(url); return { ok: false, status: 500, json: async () => ({}) }; };
  t.rec.stops[0].onStopped();
  await settle();
  assert.ok(t.rec.fetches.includes(`/api/ask/runs/${PID}`), 'the stop reads the run again');
  // No controls: no Stop.
  const none = await line(makeCtx({ runs: new Map([[RUN_ID, snap('running')]]) }), { controls: null });
  assert.equal(shown(none.q('.rpc-line-stop')), false);
});

test('a working run this tab does not have live has no Stop, a paused one has', async () => {
  const working = makeCtx({ runs: new Map([[RUN_ID, snap('running', { source: 'rest' })]]) });
  assert.equal(shown((await line(working)).q('.rpc-line-stop')), false);
  const asking = makeCtx({ runs: new Map([[RUN_ID, snap('running', { source: 'rest', pendingQuestion: { id: 'q' } })]]) });
  assert.equal(shown((await line(asking)).q('.rpc-line-stop')), false);
  const paused = makeCtx({ runs: new Map([[RUN_ID, snap('paused', { source: 'rest' })]]) });
  const l = await line(paused);
  assert.equal(shown(l.q('.rpc-line-stop')), true);
  click(l.q('.rpc-line-stop'));
  assert.equal(paused.rec.stops[0].ref.status, 'paused');
  // A REST read of the run (the tab holds nothing) answers the same way.
  const t = makeCtx({ fetch: () => ({ status: 200, body: { state: { id: PID, status: 'paused' } } }) });
  const r = await line(t);
  assert.deepEqual(t.rec.fetches, [`/api/ask/runs/${PID}`]);
  assert.equal(shown(r.q('.rpc-line-stop')), true);
});

test('an interrupted run never has Stop', async () => {
  for (const source of ['live', 'rest']) {
    const t = makeCtx({ runs: new Map([[RUN_ID, snap('interrupted', { source })]]) });
    const l = await line(t);
    assert.equal(shown(l.q('.rpc-line-stop')), false, source);
    click(l.q('.rpc-line-stop'));
    assert.equal(t.rec.stops.length, 0);
  }
});

test('View run calls openRun with the run, its pipeline, its project and its workspace', async () => {
  const t = makeCtx({ runs: new Map([[RUN_ID, snap('running')]]) });
  const l = await line(t);
  click(l.q('.rpc-line-act'));
  assert.deepEqual(t.rec.opened, [{ ref: { runId: RUN_ID, pipelineId: PID, projectKey: 'acme-0001', workspaceId: null }, opts: {} }]);
  // Before anything is known: the identity's ids.
  const u = makeCtx();
  const n = await line(u, { ident: { runId: RUN_ID, pipelineId: null, projectKey: NO_PROJECT_KEY } });
  click(n.q('.rpc-line-act'));
  assert.deepEqual(u.rec.opened[0].ref, { runId: RUN_ID, pipelineId: null, projectKey: NO_PROJECT_KEY, workspaceId: null });
});

test('a finished run has no Stop and a fixed time `31m 02s`', async () => {
  let at = 5_000_000;
  const t = makeCtx({ runs: new Map([[RUN_ID, snap('done', { run: { elapsedMs: 31 * 60_000 + 2000 } })]]) });
  const l = await line(t, { now: () => at });
  assert.equal(l.words()[2], '31m 02s');
  assert.equal(shown(l.q('.rpc-line-stop')), false);
  at += 60_000;
  l.row.update();
  assert.equal(l.words()[2], '31m 02s', 'it stands still');
  assert.equal(l.row.finished(), true);
});

test("a sequence's row says View runs and opens `#group/<id>`; its Stop stops the working member", async () => {
  const view = { id: SEQ_ID, title: 'Team', state: 'working', members: [{ position: 1, title: 'Roles', state: 'working', run: 'p_m1' }, { position: 2, title: 'Invites', state: 'waiting', run: null }] };
  const member = { source: 'live', runId: 'r-m1', pipelineId: 'p_m1', status: 'running', terminal: false, projectKey: 'acme-0001', branch: 'worca-cc/roles', run: { status: 'running', active: [{ nodeId: 'n' }] } };
  const t = makeCtx({ runs: new Map([['r-m1', member]]), readSequence: () => view });
  const l = await line(t, { ident: { sequenceId: SEQ_ID } });
  const act = l.q('.rpc-line-act');
  assert.equal(act.tagName, 'A');
  assert.equal(act.textContent, 'View runs');
  assert.equal(act.getAttribute('href'), `#group/${SEQ_ID}`);
  assert.deepEqual(l.words().slice(0, 2), ['Working', 'run 1 of 2']);
  assert.equal(shown(l.q('.rpc-line-stop')), true);
  click(l.q('.rpc-line-stop'));
  assert.equal(t.rec.stops[0].ref.pipelineId, 'p_m1');
  assert.equal(t.rec.stops[0].ref.branch, 'worca-cc/roles');
  // A member's frame reads the sequence again; another run's does not.
  t.poke('r-other', 'state');
  await settle();
  assert.equal(t.rec.reads.length, 1);
  t.poke('r-m1', 'state');
  await settle();
  assert.equal(t.rec.reads.length, 2);
  // A paused member this tab does not hold: Stop, with the paused status the stop dialog reads.
  const paused = { ...view, state: 'needs-you', members: [{ position: 1, title: 'Roles', state: 'paused', run: 'p_m9' }] };
  const p = makeCtx({ readSequence: () => paused });
  const pl = await line(p, { ident: { sequenceId: SEQ_ID } });
  assert.equal(pl.q('.rpc-line-word').textContent, 'Needs you');
  assert.equal(shown(pl.q('.rpc-line-stop')), true);
  click(pl.q('.rpc-line-stop'));
  assert.equal(p.rec.stops[0].ref.status, 'paused');
  assert.equal(p.rec.stops[0].ref.pipelineId, 'p_m9');
});

test('a run that is gone reads `Run not found`', async () => {
  const t = makeCtx();
  const l = await line(t, { link: { runId: RUN_ID, pipelineId: PID, status: 'done' } });
  assert.deepEqual(t.rec.fetches, [`/api/ask/runs/${PID}`]);
  assert.equal(l.q('.rpc-line-word').textContent, 'Run not found');
  assert.equal(shown(l.q('.rpc-line-act')), false);
  assert.equal(shown(l.q('.rpc-line-stop')), false);
  // A link that has not ended: a run with no row yet, its link's own word.
  const w = await line(makeCtx(), { link: { runId: RUN_ID, pipelineId: PID, status: 'paused' } });
  assert.equal(w.q('.rpc-line-word').textContent, 'Paused');
  assert.equal(shown(w.q('.rpc-line-act')), true);
  const s = await line(makeCtx(), { link: { runId: RUN_ID, pipelineId: PID } });
  assert.equal(s.q('.rpc-line-word').textContent, 'Starting');
});

test('a read that fails keeps the last words; a failed block says Run failed: {error}', async () => {
  const t = makeCtx({ fetch: () => ({ status: 200, body: { state: { id: PID, status: 'paused' } } }) });
  const l = await line(t);
  assert.equal(l.q('.rpc-line-word').textContent, 'Paused');
  t.ctx.fetch = async () => { throw new Error('offline'); };
  l.row.update({ reread: true });
  await settle();
  assert.equal(l.q('.rpc-line-word').textContent, 'Paused');
  l.row.update({ block: { state: 'failed', runId: RUN_ID, error: 'the worktree is gone' } });
  assert.equal(l.q('.rpc-line-step').textContent, 'Run failed: the worktree is gone');
});

test('the moment track reads its state, its text and its unknown pull request from the row', async () => {
  const t = makeCtx({ runs: new Map([[RUN_ID, snap('done', { prUnknown: true })]]) });
  const l = await line(t);
  assert.equal(l.el.dataset.state, 'ready');
  assert.equal(l.el.dataset.prUnknown, 'true');
  const card = t.doc.createElement('div');
  card.appendChild(l.el);
  const block = { id: 'card_00000001', state: 'started', runId: RUN_ID, card: { title: 'Fix the login bug' } };
  const st = cardStatus({ block, el: card });
  assert.equal(st.tone, 'other', 'an unknown pull request never reads as done');
  assert.equal(st.line, l.el.dataset.text);
  const w = makeCtx({ runs: new Map([[RUN_ID, snap('running', { pendingQuestion: { id: 'q' } })]]) });
  const a = await line(w);
  const host = w.doc.createElement('div');
  host.appendChild(a.el);
  assert.equal(cardStatus({ block, el: host }).tone, 'wait');
  assert.equal(a.el.dataset.prUnknown, undefined);
});

test('frames of its run repaint it at once; a log frame does not; destroy ends the subscription', async () => {
  const t = makeCtx();
  const l = await line(t);
  assert.equal(t.rec.subs, 1);
  assert.equal(l.q('.rpc-line-word').textContent, 'Starting');
  t.runs.set(RUN_ID, snap('running'));
  t.poke(RUN_ID, 'log');
  assert.equal(l.q('.rpc-line-word').textContent, 'Starting');
  t.poke('another-run', 'state');
  assert.equal(l.q('.rpc-line-word').textContent, 'Starting');
  t.poke(RUN_ID, 'state');
  assert.equal(l.q('.rpc-line-word').textContent, 'Working');
  l.row.destroy();
  assert.equal(t.rec.unsubs, 1);
});

test('focusables() hands out the shown buttons; a repaint keeps them, so the focus stays', async () => {
  const t = makeCtx({ runs: new Map([[RUN_ID, snap('running')]]) });
  const l = await line(t);
  assert.deepEqual(l.row.focusables(), [l.q('.rpc-line-stop'), l.q('.rpc-line-act')]);
  l.q('.rpc-line-act').focus();
  t.runs.set(RUN_ID, snap('running', { run: { elapsedMs: 4000 } }));
  t.poke(RUN_ID, 'state');
  l.row.update();
  assert.equal(t.doc.activeElement, l.q('.rpc-line-act'));
  t.runs.set(RUN_ID, snap('done'));
  t.poke(RUN_ID, 'state');
  assert.deepEqual(l.row.focusables(), [l.q('.rpc-line-act')]);
});

test('buildRunLineCard: a track_run card is the line in an .rpc-card; its tick and its link', async () => {
  const t = makeCtx({ runs: new Map([[RUN_ID, snap('running')]]) });
  let link = null;
  t.ctx.runLinkFor = () => link;
  const block = { kind: 'card', id: 'card_00000002', state: 'started', card: { type: 'progress', pipelineId: PID, runId: null, projectKey: 'acme-0001', title: 'Tracked' } };
  const made = buildRunLineCard(block, t.ctx, { controls: t.controls });
  assert.ok(made.el.classList.contains('rpc-card'));
  assert.equal(made.el.querySelector('.rpc-line[data-line="started"] .rpc-line-title').textContent, 'Tracked');
  assert.equal(made.el.querySelector('.rpc-line-word').textContent, 'Working');
  assert.equal(typeof made.handle.tick, 'function');
  link = { runId: 'another-live-id', pipelineId: PID };
  made.handle.linkChanged();
  made.dispose();
  assert.equal(t.rec.unsubs, 1);
});

// ---- who works now: the agents under the run's line ----

/** A task agent of the fan-out step, at work. */
const agent = (t, title) => row('n_write', 1, { executionId: `x:n_write:1:p1t${t}`, kind: 'task', taskId: `t${t}`, title,
  phaseOrdinal: 1, taskIndex: t, taskTotal: 5, parentExecutionId: 'x:n_write:1', status: 'start' });
/** A run this tab has live, with `n` task agents at work (or the rows given) and what each does. */
function atWork(agents, { activity = {}, status = 'running', ...extra } = {}) {
  const rows = typeof agents === 'number' ? Array.from({ length: agents }, (_, i) => agent(i + 1, `Plan ${i + 1}`)) : agents;
  return snap(status, { ...extra, run: { stepper: PLANNER, status, steps: [row('n_read', 1), ...rows],
    active: [{ nodeId: 'n_write', executionId: 'x:n_write:1' }], elapsedMs: 200_000, activity } });
}
const entries = (list) => [...list.querySelectorAll('li.rpc-agent')];
const said = (list) => entries(list).map((li) => [li.querySelector('.rpc-agent-name').textContent,
  li.querySelector('.rpc-agent-item').textContent, li.querySelector('.rpc-agent-doing').textContent]);

test('the agents list is a ul.rpc-agents the row hands out, named, and hidden while nobody works', async () => {
  const t = makeCtx({ runs: new Map([[RUN_ID, snap('running')]]) });
  const l = await line(t);
  const list = l.row.agents;
  assert.equal(list.tagName, 'UL');
  assert.equal(list.className, 'rpc-agents');
  assert.equal(list.getAttribute('aria-label'), 'Agents working now');
  assert.equal(list.hidden, true);
  assert.equal(list.children.length, 0);
  assert.equal(list.hasAttribute('aria-live'), false, 'never read out as it moves');
});

test('an agent at work: its step, its task and what it does now', async () => {
  const t = makeCtx({ runs: new Map([[RUN_ID, atWork([agent(2, 'Invites')],
    { activity: { 'x:n_write:1:p1t2': { text: 'Read src/billing.mjs', desc: '', at: 1 } } })]]) });
  const l = await line(t);
  const list = l.row.agents;
  assert.equal(list.hidden, false);
  assert.deepEqual(said(list), [['Write the plans', 'Invites', 'Reading src/billing.mjs']]);
  const li = entries(list)[0];
  assert.equal(li.dataset.key, 'x:n_write:1:p1t2');
  assert.equal(li.classList.contains('is-still'), false);
  assert.equal(li.querySelector('.rpc-agent-dot').getAttribute('aria-hidden'), 'true');
  assert.equal(li.querySelector('.rpc-agent-elbow').getAttribute('aria-hidden'), 'true');
  assert.equal(li.querySelector('.rpc-agent-who').textContent, 'Write the plans Invites', 'read as two words');
  assert.equal(list.querySelector('button, a'), null, 'nothing to press');
});

test("a step's own agent has no task; with no tool line yet it reads Working", async () => {
  const s = snap('running', { run: { stepper: PLANNER, status: 'running', steps: [row('n_read', 1, { status: 'start' })],
    active: [{ nodeId: 'n_read', executionId: 'x:n_read:1' }] } });
  const t = makeCtx({ runs: new Map([[RUN_ID, s]]) });
  const l = await line(t);
  assert.deepEqual(said(l.row.agents), [['Read the task', '', 'Working']]);
  assert.equal(l.row.agents.querySelector('.rpc-agent-item').hidden, true);
});

test('the words follow the agent: a new tool line swaps the text and keeps the entry', async () => {
  const s = atWork([agent(1, 'Roles')], { activity: { 'x:n_write:1:p1t1': { text: 'Read a.mjs', desc: '', at: 1 } } });
  const t = makeCtx({ runs: new Map([[RUN_ID, s]]) });
  const l = await line(t);
  const before = entries(l.row.agents)[0];
  s.run.activity['x:n_write:1:p1t1'] = { text: 'Bash npm test', desc: 'Run the invite tests', at: 2 };
  l.row.update();                                    // the panel's one-second tick
  assert.deepEqual(said(l.row.agents), [['Write the plans', 'Roles', 'Running the invite tests']]);
  assert.equal(entries(l.row.agents)[0], before, 'the same entry: its motion does not start again');
});

test('more than three agents: the three newest, then how many more', async () => {
  const t = makeCtx({ runs: new Map([[RUN_ID, atWork(5)]]) });
  const l = await line(t);
  const list = l.row.agents;
  assert.deepEqual(said(list).map((x) => x[1]), ['Plan 5', 'Plan 4', 'Plan 3']);
  const more = list.querySelector('li.rpc-agents-more');
  assert.equal(more.textContent, '+2 more agents');
  assert.equal(list.lastElementChild, more);
  t.runs.set(RUN_ID, atWork(4));
  t.poke(RUN_ID, 'state');
  assert.equal(list.querySelector('li.rpc-agents-more').textContent, '+1 more agent');
  t.runs.set(RUN_ID, atWork(3));
  t.poke(RUN_ID, 'state');
  assert.equal(entries(list).length, 3);
  assert.equal(list.querySelector('li.rpc-agents-more'), null, 'three fit');
});

test('an agent that asks stands still and waits for the answer', async () => {
  const pq = { id: 'q1', kind: 'clarify', nodeId: 'n_write', executionId: 'x:n_write:1:p1t1', questions: [{ id: 'a', question: 'Which plan?' }] };
  const t = makeCtx({ runs: new Map([[RUN_ID, atWork([agent(1, 'Roles'), agent(2, 'Invites')],
    { pendingQuestion: pq, activity: { 'x:n_write:1:p1t1': { text: 'Read a.mjs', desc: '', at: 1 } } })]]) });
  const l = await line(t);
  assert.deepEqual(said(l.row.agents), [['Write the plans', 'Invites', 'Working'], ['Write the plans', 'Roles', 'Waits for your answer']]);
  assert.deepEqual(entries(l.row.agents).map((li) => li.classList.contains('is-still')), [false, true]);
});

test('an agent that stops leaves, the others keep their entries; a run that ended shows none', async () => {
  const t = makeCtx({ runs: new Map([[RUN_ID, atWork([agent(1, 'Roles'), agent(2, 'Invites')])]]) });
  const l = await line(t);
  const list = l.row.agents;
  const [invites] = entries(list);
  t.runs.set(RUN_ID, atWork([{ ...agent(1, 'Roles'), status: 'done' }, agent(2, 'Invites')]));
  t.poke(RUN_ID, 'state');
  assert.deepEqual(said(list).map((x) => x[1]), ['Invites']);
  assert.equal(entries(list)[0], invites);
  t.runs.set(RUN_ID, atWork([{ ...agent(1, 'Roles'), status: 'done' }, { ...agent(2, 'Invites'), status: 'done' }]));
  t.poke(RUN_ID, 'state');
  assert.equal(list.hidden, true);
  assert.equal(list.children.length, 0);
  for (const status of ['paused', 'done', 'stopped', 'error']) {
    const e = makeCtx({ runs: new Map([[RUN_ID, atWork(2, { status })]]) });
    const ended = await line(e);
    assert.equal(ended.row.agents.hidden, true, status);
    assert.equal(ended.row.agents.children.length, 0, status);
  }
});

test('a run this tab no longer holds keeps its words and shows no agents', async () => {
  const t = makeCtx({ runs: new Map([[RUN_ID, atWork(2)]]) });
  const l = await line(t);
  assert.equal(entries(l.row.agents).length, 2);
  t.runs.delete(RUN_ID);
  l.row.update();
  assert.equal(l.words()[0], 'Write the plans', 'the line keeps what it said');
  assert.equal(l.row.agents.hidden, true, 'agents are only ever the ones seen at work now');
});

test("a sequence's line shows the agents of its run at work", async () => {
  const view = { id: SEQ_ID, title: 'Team accounts', state: 'working', grow: { state: 'pending', workflowId: 'wf_build' },
    members: [{ position: 1, title: 'Plan: Team accounts', state: 'working', run: 'p_plan01', plans: true, dependsOn: [] }] };
  const planning = { source: 'live', runId: 'r-plan', pipelineId: 'p_plan01', status: 'running', terminal: false,
    run: { stepper: PLANNER, status: 'running', steps: [row('n_read', 1), slice(1, 'done'), slice(2, 'start')],
      active: [{ nodeId: 'n_write', executionId: 'x:n_write:1' }], elapsedMs: 200_000,
      activity: { 'x:n_write:1:p1t2': { text: 'Grep invite', desc: '', at: 1 } } } };
  const t = makeCtx({ runs: new Map([['r-plan', planning]]), readSequence: () => view });
  const l = await line(t, { ident: { sequenceId: SEQ_ID } });
  assert.deepEqual(said(l.row.agents), [['Write the plans', 'Invites', 'Searching invite']]);
  view.state = 'done';
  view.members[0].state = 'done';
  l.row.update({ reread: true });
  await settle();
  assert.equal(l.row.agents.hidden, true, 'a finished sequence shows none');
});

test('destroy takes the agents list out of the page', async () => {
  const t = makeCtx({ runs: new Map([[RUN_ID, atWork(1)]]) });
  const l = await line(t);
  l.el.after(l.row.agents);
  assert.equal(l.row.agents.isConnected, true);
  l.row.destroy();
  assert.equal(l.row.agents.isConnected, false);
});

test('buildRunLineCard: the agents list sits in the card, right under the line', async () => {
  const t = makeCtx({ runs: new Map([[RUN_ID, atWork(2)]]) });
  const block = { kind: 'card', id: 'card_00000003', state: 'started', card: { type: 'progress', pipelineId: PID, runId: null, projectKey: 'acme-0001', title: 'Tracked' } };
  const made = buildRunLineCard(block, t.ctx, { controls: t.controls });
  assert.deepEqual([...made.el.children].map((c) => `${c.tagName.toLowerCase()}.${c.className}`), ['p.rpc-line', 'ul.rpc-agents']);
  assert.equal(entries(made.el).length, 2);
  made.dispose();
  assert.equal(made.el.querySelector('.rpc-agents'), null);
});

// ---- who works now: the look (run-proposal-card.css, beside the line's own rules) ----

const CARD_CSS = readFileSync(new URL('../ui/public/chat/run-proposal-card.css', import.meta.url), 'utf8');
const CSS_RULES = cssRules(CARD_CSS);
const cssBody = (sel, media = '') => {
  const r = CSS_RULES.find((x) => x.sel === sel && x.media === media);
  assert.ok(r, `${sel} ${media}`);
  return r.body;
};
const hasDecl = (b, decl) => assert.match(b, new RegExp(`(?:^|;)${decl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')};`), decl);
const REDUCED = '@media (prefers-reduced-motion: reduce)';

test('css: the agents are small text under the line: 13px on 18px, 16px in, 8px apart, tokens only', () => {
  const list = cssBody('.rpc-agents');
  for (const d of ['list-style:none', 'margin:8px 0 0', 'padding:0 0 0 16px', 'gap:8px', 'font-size:var(--fs-body)', 'line-height:18px']) hasDecl(list, d);
  hasDecl(cssBody('.rpc-agent-name'), 'font-weight:600');
  hasDecl(cssBody('.rpc-agent-item'), 'color:var(--ink-2)');
  for (const d of ['overflow:hidden', 'text-overflow:ellipsis', 'white-space:nowrap']) {
    hasDecl(cssBody('.rpc-agent-who'), d);
    hasDecl(cssBody('.rpc-agent-doing'), d);
  }
  const more = cssBody('.rpc-agents-more');
  for (const d of ['font-size:var(--fs-meta)', 'color:var(--ink-2)']) hasDecl(more, d);
  for (const r of CSS_RULES.filter((x) => x.sel.includes('.rpc-agent'))) {
    assert.doesNotMatch(r.body, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|!important/i, r.sel);
  }
  assert.ok(readStyleCss().includes('.rpc-agents{'), 'assembled into style.css');
});

test('css: the 6px amber dot breathes and the words shimmer; an agent that waits, and reduced motion, stand still', () => {
  const dot = cssBody('.rpc-agent-dot');
  for (const d of ['width:6px', 'height:6px', 'border-radius:50%', 'background:var(--amber)']) hasDecl(dot, d);
  assert.match(dot, /animation:rpc-agent-breathe 2s ease-in-out infinite/);
  assert.match(CARD_CSS, /@keyframes rpc-agent-breathe\{0%,100%\{opacity:1;\}50%\{opacity:\.4;\}\}/, 'its opacity only');
  const doing = cssBody('.rpc-agent-doing');
  for (const d of ['background-clip:text', 'color:transparent']) hasDecl(doing, d);
  assert.match(doing, /animation:rpc-agent-shimmer 2\.4s linear infinite/);
  hasDecl(cssBody('.rpc-agent-elbow'), 'border-bottom-left-radius:var(--r-xs)');
  // Standing still, the words get a real colour back: the sweep painted them through a transparent fill.
  const stillWords = ['animation:none', 'background:none', 'color:var(--ink-2)'];
  hasDecl(cssBody('.rpc-agent.is-still .rpc-agent-dot'), 'animation:none');
  for (const d of stillWords) hasDecl(cssBody('.rpc-agent.is-still .rpc-agent-doing'), d);
  hasDecl(cssBody('.rpc-agent-dot', REDUCED), 'animation:none');
  for (const d of stillWords) hasDecl(cssBody('.rpc-agent-doing', REDUCED), d);
});

test("css: while agents show, the card's look moves to the line, so they read as text under it, not as a bigger card", () => {
  const card = cssBody('.rpc-card:has(> .rpc-agents:not([hidden]))');
  for (const d of ['background:none', 'border-color:transparent', 'box-shadow:none']) hasDecl(card, d);
  const line = cssBody('.rpc-card:has(> .rpc-agents:not([hidden])) > .rpc-line');
  // Its card's own corner (the card keeps it) and its card's one resting shadow.
  for (const d of ['margin:-1px', 'border:1px solid var(--line)', 'border-radius:inherit', 'background:var(--panel)',
    'box-shadow:var(--shadow-raised)']) hasDecl(line, d);
  hasDecl(cssBody('.rpc-card'), 'border-radius:var(--r-lg)');
  // The pill keeps its 42px (the card's two hairlines around the line's 40): boxes are sized by their border here.
  hasDecl(line, 'min-height:42px');
  assert.ok(readStyleCss().includes('\n*{box-sizing:border-box;}'), 'every box is a border box');
});

// ---- the run source (moved from the large card: its identity, its ref, its resolver) ----

test('progressIdent: a track_run card names its run; a started proposal its live run; No project its reserved key', () => {
  assert.deepEqual(progressIdent({ id: 'c1', card: { type: 'progress', pipelineId: PID, runId: 'r', projectKey: 'k', workspaceId: null, title: 'T', label: 'L' } }),
    { cardId: 'c1', pipelineId: PID, runId: 'r', projectKey: 'k', workspaceId: null, title: 'T', label: 'L' });
  assert.deepEqual(progressIdent({ id: 'c2', runId: RUN_ID, card: { title: 'Fix', projectKey: 'k', projectName: 'acme' } }),
    { cardId: 'c2', pipelineId: null, runId: RUN_ID, projectKey: 'k', workspaceId: null, title: 'Fix', label: 'acme' });
  const none = progressIdent({ id: 'c3', runId: RUN_ID, card: { target: 'none', brief: 'Look around' } });
  assert.equal(none.projectKey, NO_PROJECT_KEY);
  assert.equal(none.label, NO_PROJECT_NAME);
  assert.equal(none.title, 'Look around');
  assert.deepEqual(progressIdent({ id: 'c4', card: { type: 'progress', pipelineId: PID, fix: { pr: 3 }, feature: { title: 'F' } } }).fix, { pr: 3 });
});

test("runRefOf: the snapshot's ids first, else the identity's, with the folder, the branch and the status", () => {
  assert.deepEqual(runRefOf({ runId: 'old', pipelineId: PID, projectKey: 'k', title: 'T' }, null),
    { runId: 'old', pipelineId: PID, projectKey: 'k', workspaceId: null, projectDir: '', title: 'T', branch: '', status: '' });
  assert.deepEqual(runRefOf({ runId: 'old', pipelineId: PID }, snap('paused')),
    { runId: RUN_ID, pipelineId: PID, projectKey: 'acme-0001', workspaceId: null, projectDir: '/repos/acme', title: 'Fix the login bug', branch: 'worca-cc/fix-login', status: 'paused' });
});

test('adoptLink: the pipeline id; a live run id, never a pipeline-id-shaped one', () => {
  const id = { runId: RUN_ID, pipelineId: null };
  adoptLink(id, { runId: PID, pipelineId: PID });
  assert.deepEqual(id, { runId: RUN_ID, pipelineId: PID });
  adoptLink(id, { runId: 'new-live-run-id' });
  assert.equal(id.runId, 'new-live-run-id');
  adoptLink(id, null);
  assert.equal(id.runId, 'new-live-run-id');
});

test("resolveRun: the store's live lineage by pipeline id; a finished run's server facts laid over it; the server's alone", () => {
  const live = snap('running');
  const store = { byPipeline: (p) => (p === PID ? live : null), get: () => null };
  const ident = { runId: 'gone', pipelineId: PID };
  assert.equal(resolveRun({ store, ident, rest: null }), live);
  assert.equal(ident.runId, RUN_ID, 'a resume moves the live id');
  const rest = { source: 'rest', pipelineId: PID, status: 'done', terminal: true, results: { filesChanged: 3 }, pr: { url: 'u' }, prUnknown: false, branch: 'b-rest', rounds: [1], watch: null, labels: ['x'] };
  const merged = resolveRun({ store, ident, rest });
  assert.equal(merged.source, 'live');
  assert.deepEqual([merged.results, merged.pr, merged.branch, merged.labels], [{ filesChanged: 3 }, { url: 'u' }, 'worca-cc/fix-login', ['x']]);
  // Both finished the same way: the server's state paints, with the live id.
  const done = { ...snap('done'), terminal: true };
  const same = resolveRun({ store: { byPipeline: () => done, get: () => null }, ident: { pipelineId: PID }, rest });
  assert.equal(same.source, 'rest');
  assert.equal(same.runId, RUN_ID);
  // A read taken before a resume never paints over the new lineage's end.
  const older = resolveRun({ store: { byPipeline: () => done, get: () => null }, ident: { pipelineId: PID }, rest: { ...rest, status: 'interrupted' } });
  assert.equal(older.source, 'live');
  assert.equal(resolveRun({ store: null, ident: { pipelineId: PID }, rest }), rest);
  assert.equal(resolveRun({ store, ident: { pipelineId: 'other' }, rest: null }), null);
});

test('createRunSource: one read per finished status; a done frame re-arms it; a wrong envelope paints nothing', async () => {
  const fetches = [];
  let answer = { status: 200, body: { state: { id: 'other', status: 'done' } } };
  const fetch = async (url) => { fetches.push(url); return { ok: answer.status < 400, status: answer.status, json: async () => answer.body }; };
  const ident = { runId: RUN_ID, pipelineId: PID };
  let changes = 0;
  const src = createRunSource({ store: null, fetch, ident, onChange: () => { changes += 1; } });
  await src.read();
  assert.equal(src.snap(), null, 'another run\'s state is not this run');
  answer = { status: 200, body: { state: { id: PID, status: 'done' }, live: { runId: 'resumed-id' } } };
  await src.read();
  assert.equal(src.snap().status, 'done');
  assert.equal(ident.runId, 'resumed-id');
  src.settle();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(fetches.length, 2, 'the finished status was read already');
  src.frame('resumed-id', 'done');
  src.settle();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(fetches.length, 3, 'a done frame re-arms the read');
  assert.equal(changes, 3);
  src.destroy();
  await src.read();
  assert.equal(fetches.length, 3, 'a destroyed source reads nothing');
});

test('createRunSource: a run going on elsewhere is read every 30 s; a live one never; a 404 is gone', async () => {
  let at = 0;
  const fetches = [];
  let status = 200;
  const fetch = async (url) => { fetches.push(url); return { ok: status < 400, status, json: async () => ({ state: { id: PID, status: 'running' } }) }; };
  const src = createRunSource({ fetch, ident: { runId: null, pipelineId: PID }, now: () => at });
  src.tick(true);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(fetches.length, 1);
  at = 10_000;
  src.tick(true);
  assert.equal(fetches.length, 1, 'not yet due');
  at = 31_000;
  src.tick(false);
  assert.equal(fetches.length, 1, 'off screen');
  src.tick(true);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(fetches.length, 2);
  const live = createRunSource({ store: { byPipeline: () => snap('running'), get: () => null }, fetch, ident: { pipelineId: PID }, now: () => at });
  live.tick(true);
  assert.equal(fetches.length, 2, 'a live run moves with its frames');
  status = 404;
  const gone = createRunSource({ fetch, ident: { pipelineId: 'deadbeef' } });
  await gone.read();
  assert.equal(gone.gone, true);
});

test('createRunSource: a frame while a read is out reads once more after it; a finished run with no results is read once more, never polled; an artifact frame re-arms a finished run with no project', async () => {
  const turn = () => new Promise((r) => setTimeout(r, 0));
  const answer = (state) => ({ ok: true, status: 200, json: async () => ({ state }) });
  // A done frame lands while a read is out: that read may predate the run's end, so one more read follows it.
  const held = [];
  let release = null;
  const heldFetch = (url) => { held.push(url); return new Promise((r) => { release = () => r(answer({ id: PID, status: 'done' })); }); };
  const src = createRunSource({ fetch: heldFetch, ident: { runId: RUN_ID, pipelineId: PID } });
  const first = src.read();
  assert.equal(src.reading, true);
  src.frame(RUN_ID, 'done');
  release();
  await first;
  assert.equal(held.length, 2, 'once more after the read that was out');
  release();
  await turn();
  assert.equal(held.length, 2, 'and only once');
  // A finished run whose results did not make it (a read that raced results.json): one more read when due, then none.
  let at = 0;
  const late = [];
  const lateSrc = createRunSource({ fetch: async (url) => { late.push(url); return answer({ id: PID, status: 'done' }); },
    ident: { runId: RUN_ID, pipelineId: PID }, now: () => at });
  await lateSrc.read();
  assert.equal(lateSrc.snap().results, null);
  at = 31_000;
  lateSrc.tick(true);
  await turn();
  assert.equal(late.length, 2, 'read one more time');
  at = 62_000;
  lateSrc.tick(true);
  await turn();
  assert.equal(late.length, 2, 'never polled');
  // A finished run with no project indexes its files at teardown: its artifact frame re-arms the one-shot read.
  const reads = (state) => {
    const urls = [];
    const s = createRunSource({ fetch: async (url) => { urls.push(url); return answer(state); }, ident: { runId: RUN_ID, pipelineId: PID } });
    return { s, urls };
  };
  const none = reads({ id: PID, status: 'done', projectKey: NO_PROJECT_KEY });
  await none.s.read();
  none.s.settle();
  await turn();
  assert.equal(none.urls.length, 1, 'the finished status was read already');
  none.s.frame(RUN_ID, 'artifact');
  none.s.settle();
  await turn();
  assert.equal(none.urls.length, 2, 'an artifact frame re-arms it');
  const project = reads({ id: PID, status: 'done', projectKey: 'proj-00000001' });
  await project.s.read();
  project.s.frame(RUN_ID, 'artifact');
  project.s.settle();
  await turn();
  assert.equal(project.urls.length, 1, 'a project run\'s artifact frame does not');
});
