// test/ui-chat-run-card-facts.test.mjs — the data of the run cards beside a chat (chat flow plan C11, C7): a run the
// tab holds moves with the run store; one it does not hold is read over REST (`live` fills the question, the activity
// and the error) and read again while it works; a run with no row yet shows the Worca row; a sequence's run is a run
// like any other (no sequence is ever read), and its planning run reads its tasks for the Plans card; the clocks tick
// for shown cards only. A fake run store and `fetch`, mocked timers, the run
// line's own fixtures. The last test boots the real app once: its run store hands on what a step does now (C7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRunCardFacts } from '../ui/public/chat/run-card-facts.mjs';
import { moment } from './helpers/run-line-fixtures.mjs';
import { bootChat, hello, liveRun } from './helpers/chat-panel-boot.mjs';

const P = '3f9a1c2e';
const Q = 'c3d4e5f6';
const SEQ = 'seq_5b7c9d1e0f12';
const NOW = Date.parse('2026-12-05T12:00:00.000Z');

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

/** A live snapshot as app.js askRunSnapshot gives it: `run` is the tab's own run. */
const held = (run, over = {}) => ({
  source: 'live', runId: 'r1', pipelineId: P, title: 'Fix the login', projectKey: null, workspaceId: null,
  projectDir: '/w/app', status: run.status, pendingQuestion: run.pendingQuestion || null,
  terminal: ['done', 'stopped', 'error'].includes(run.status), branch: 'feat/login', run, ...over,
});
/** A REST detail state over a run-line moment (artifacts.mjs rowToState: what snapshotFromState reads). */
const restState = (run, over = {}) => ({ id: P, title: 'Fix the login', projectKey: 'app-0001', target: 'project', ...run, ...over });
/** `live` of GET /api/ask/runs/:id (askRunLive). */
const live = (over = {}) => ({ runId: 'r9', status: 'running', activity: {}, asking: null, error: null, setupStage: null,
  execEnvWaiting: null, lastAction: null, pauseReason: null, limitResetAt: null, elapsedMs: null, elapsedSince: null, ...over });

function store(snaps = []) {
  const byRun = new Map(snaps.map((s) => [s.runId, s]));
  const subs = new Set();
  return {
    byRun, subs,
    get: (runId) => byRun.get(runId) || null,
    byPipeline: (pid) => [...byRun.values()].find((s) => s.pipelineId === pid) || null,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    poke(runId, type) { for (const fn of [...subs]) fn(runId, type); },
  };
}

/** `answers[url]` is a response or a function of the call count; any other URL answers 404. */
function rig({ snaps = [], answers = {}, shown = () => true, canCreatePr = () => false } = {}) {
  const runStore = store(snaps);
  const calls = [];
  const fetch = async (url) => {
    calls.push(String(url));
    const a = answers[String(url)];
    const n = calls.filter((c) => c === String(url)).length;
    const ans = typeof a === 'function' ? a(n) : a;
    return ans || json(404, { error: 'not found' });
  };
  let changes = 0;
  let clock = NOW;
  const facts = createRunCardFacts({ runStore, fetch, now: () => clock, onChange: () => { changes += 1; }, shown, canCreatePr });
  return { runStore, calls, facts, answers, changes: () => changes, setNow: (t) => { clock = t; },
    asked: (url) => calls.filter((c) => c === url).length };
}

const follow = (over = {}) => ({ key: `run:${P}`, kind: 'run', run: P, liveId: null, sequence: null, title: 'Fix the login',
  project: 'app', origin: 'propose', cardId: null, ended: false, at: '2026-12-05T11:00:00.000Z', ...over });
const RUN_URL = `/api/ask/runs/${P}`;

test('a run the tab holds moves with its frames, and no run is read over REST', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const r = rig({ snaps: [held(moment(3))] });
  const f = follow({ liveId: 'r1' });
  r.facts.want([f]);
  const a = r.facts.cardOf(f);
  assert.equal(a.state, 'working');
  assert.equal(a.word, 'Building');
  assert.equal(r.asked(RUN_URL), 0, 'a held run is not read');
  await flush(20);
  // The run's next frame: the store holds the new run; its poke repaints.
  const before = r.changes();
  r.runStore.byRun.set('r1', held(moment(4)));
  r.runStore.poke('r1', 'state');
  await flush();
  assert.equal(r.changes(), before + 1, 'a frame of the run changes the cards');
  assert.equal(r.facts.cardOf(f).word, 'Reviewing');
  // A log frame does not: the cards' tick reads new activity (C7).
  r.runStore.poke('r1', 'log');
  await flush();
  assert.equal(r.changes(), before + 1);
  // Another run's frame does not either.
  r.runStore.byRun.set('r2', held(moment(1), { runId: 'r2', pipelineId: Q }));
  r.runStore.poke('r2', 'state');
  await flush();
  assert.equal(r.changes(), before + 1);
  // The ref the controls read: the held run's project folder, branch and title.
  assert.deepEqual(r.facts.refOf(f), { runId: 'r1', pipelineId: P, projectKey: null, workspaceId: null, projectDir: '/w/app',
    title: 'Fix the login', branch: 'feat/login', status: 'running' });
  r.facts.destroy();
});

test('a run it does not hold is read, and read again after 30 s while it works; not once it ended', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let state = restState(moment(3));
  const r = rig({ answers: { [RUN_URL]: () => json(200, { state, live: live(), extras: null }) } });
  const f = follow();
  r.facts.want([f]);
  assert.equal(r.facts.cardOf(f), null, 'nothing to draw while the first read is out');
  await flush();
  assert.equal(r.asked(RUN_URL), 1);
  assert.equal(r.facts.cardOf(f).word, 'Building');
  t.mock.timers.tick(29_999);
  await flush();
  assert.equal(r.asked(RUN_URL), 1);
  state = restState(moment(7));
  t.mock.timers.tick(1);
  await flush();
  assert.equal(r.asked(RUN_URL), 2, 'read again after 30 s');
  assert.equal(r.facts.cardOf(f).state, 'ready');
  t.mock.timers.tick(120_000);
  await flush();
  assert.equal(r.asked(RUN_URL), 2, 'a finished run is not read again');
  // A run no longer wanted is not read again either.
  r.facts.want([]);
  r.facts.destroy();
});

test('a finished run read over REST offers Create PR once a store poke with no run (the History load) says a PR host exists', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let host = false;
  const r = rig({ canCreatePr: () => host, answers: { [RUN_URL]: json(200, { state: restState(moment(7)), live: null, extras: null }) } });
  const f = follow({ ended: true });
  r.facts.want([f]);
  await flush(60);
  assert.deepEqual(r.facts.cardOf(f).result.act, { id: 'open', label: 'Open' }, 'no PR host known yet');
  await flush(60);                                    // the card's files read (started by cardOf) lands
  const before = r.changes();
  await flush(60);
  assert.equal(r.changes(), before, 'every read has landed: nothing repaints before the poke');
  host = true;
  // A finished run gets no frames and no tick: only the History load's poke (app.js pokeAskRuns(null, 'history')) repaints.
  r.runStore.poke(null, 'history');
  await flush();
  assert.equal(r.changes(), before + 1, 'a poke with no run repaints the cards');
  assert.deepEqual(r.facts.cardOf(f).result.act, { id: 'create-pr', label: 'Create PR' });
  assert.equal(r.asked(RUN_URL), 1, 'the finished run is not read again');
  r.facts.destroy();
});

test('a run read over REST draws its send-back and its agent\'s line (a page reloaded mid-run)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const run = moment(5);
  const exec = run.active[0].executionId;
  const body = { state: restState(run), extras: null,
    live: live({ activity: { [exec]: { text: 'Edit src/login.mjs', desc: '', at: NOW - 3000 } }, elapsedMs: 120000, elapsedSince: new Date(NOW - 5000).toISOString() }) };
  const r = rig({ answers: { [RUN_URL]: json(200, body) } });
  const f = follow();
  r.facts.want([f]);
  await flush();
  const c = r.facts.cardOf(f);
  assert.ok(c.line && c.line.arrow, 'the line carries the send-back');
  assert.equal(c.agents.length, 1);
  assert.equal(c.agents[0].key, exec);
  assert.equal(c.agents[0].doing, 'Editing src/login.mjs', 'what the agent does, from the server\'s live entry');
  assert.equal(c.clock.ms, 120000);
  assert.ok(c.clock.since > 0, 'the clock runs on from the server\'s anchor');
  r.facts.destroy();
});

test('a run read over REST asks with the server\'s words, and a failed one says why', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const run = { ...moment(1), status: 'running' };
  const exec = run.active[0].executionId;
  let body = { state: restState(run), extras: null, live: live({ asking: { id: 'q1', kind: 'clarify', heading: 'A question from Refine',
    text: 'Which login page: the old one or the new one?', count: 2, nodeId: run.active[0].nodeId, executionId: exec } }) };
  const r = rig({ answers: { [RUN_URL]: () => json(200, body) } });
  const f = follow();
  r.facts.want([f]);
  await flush();
  const c = r.facts.cardOf(f);
  assert.equal(c.state, 'needs-you');
  assert.deepEqual(c.wait, { kind: 'ask', title: 'A question from Refine', text: 'Which login page: the old one or the new one?',
    act: { id: 'answer', label: 'Answer' } });
  body = { state: restState({ ...run, status: 'error' }), extras: null, live: live({ status: 'error', error: 'git push failed: no remote' }) };
  t.mock.timers.tick(30_000);
  await flush();
  const d = r.facts.cardOf(f);
  assert.equal(d.state, 'failed');
  assert.equal(d.wait.title, 'git push failed: no remote');
  r.facts.destroy();
});

test('a run with no row yet shows the Worca row and is read again after 2 s; a gone run that ended is not', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const r = rig({ answers: { [RUN_URL]: (n) => (n < 3 ? json(404, { error: 'run not found' }) : json(200, { state: restState(moment(1)), live: live(), extras: null })) } });
  const f = follow({ liveId: 'r9' });
  r.facts.want([f]);
  await flush();
  const c = r.facts.cardOf(f);
  assert.equal(c.state, 'starting');
  assert.deepEqual(c.agents.map((a) => [a.name, a.doing]), [['Worca', 'Getting the run ready']]);
  t.mock.timers.tick(1999);
  await flush();
  assert.equal(r.asked(RUN_URL), 1);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(r.asked(RUN_URL), 2, 'read again after 2 s');
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(r.asked(RUN_URL), 3);
  assert.equal(r.facts.cardOf(f).word, 'Planning', 'the row came');
  r.facts.destroy();

  const g = rig();
  const gone = follow({ ended: true });
  g.facts.want([gone]);
  await flush();
  const e = g.facts.cardOf(gone);
  assert.equal(e.state, 'stopped');
  assert.equal(e.word, 'Deleted');
  assert.equal(e.result, null);
  t.mock.timers.tick(10_000);
  await flush();
  assert.equal(g.asked(RUN_URL), 1, 'a gone run is not read again');
  g.facts.destroy();
});

test('the newest file comes from the run\'s artifacts read, every page of it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const files = (from, n) => Array.from({ length: n }, (_, i) => ({ relPath: `out/f${from + i}.md` }));
  const r = rig({ snaps: [held(moment(3))], answers: {
    [`/api/runs/${P}/artifacts`]: json(200, { artifacts: files(0, 200), truncated: true, nextOffset: 200 }),
    [`/api/runs/${P}/artifacts?offset=200`]: json(200, { artifacts: files(200, 3), truncated: false }),
  } });
  const f = follow({ liveId: 'r1' });
  r.facts.want([f]);
  r.facts.cardOf(f);
  await flush(30);
  assert.deepEqual(r.facts.cardOf(f).file, { path: 'out/f202.md', name: 'f202.md', more: 202 });
  // An artifact frame reads them again, a moment later.
  r.answers[`/api/runs/${P}/artifacts`] = json(200, { artifacts: files(0, 2), truncated: false });
  r.runStore.poke('r1', 'artifact');
  t.mock.timers.tick(400);
  await flush(30);
  assert.deepEqual(r.facts.cardOf(f).file, { path: 'out/f1.md', name: 'f1.md', more: 1 });
  r.facts.destroy();
});

test('a run that has only what it was started with shows no file: each artifact\'s kind reaches the card', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const r = rig({ snaps: [held(moment(3))], answers: {
    [`/api/runs/${P}/artifacts`]: json(200, { artifacts: [{ relPath: 'prompt.md', kind: 'prompt' }], truncated: false }),
  } });
  const f = follow({ liveId: 'r1' });
  r.facts.want([f]);
  r.facts.cardOf(f);
  await flush(30);
  assert.equal(r.facts.cardOf(f).file, null, 'the prompt is not the run\'s newest file');
  // Once the run writes one, that is the file, and the prompt is not counted beside it.
  r.answers[`/api/runs/${P}/artifacts`] = json(200, { artifacts: [{ relPath: 'prompt.md', kind: 'prompt' },
    { relPath: 'plans/team-invites.md', kind: 'plan' }], truncated: false });
  r.runStore.poke('r1', 'artifact');
  t.mock.timers.tick(400);
  await flush(30);
  assert.deepEqual(r.facts.cardOf(f).file, { path: 'plans/team-invites.md', name: 'team-invites.md', more: 0 });
  r.facts.destroy();
});

test('a held run that ended takes its pull request from the server\'s read', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const PR = { url: 'https://github.com/acme/app/pull/12', number: 12, state: 'open' };
  const r = rig({ snaps: [held(moment(7))], answers: {
    [RUN_URL]: json(200, { state: restState(moment(7)), live: null, extras: { pr: PR, results: null } }) } });
  const f = follow({ liveId: 'r1', ended: true });
  r.facts.want([f]);
  r.facts.cardOf(f);
  await flush();
  assert.equal(r.asked(RUN_URL), 1, 'read once for what the tab does not hold');
  const c = r.facts.cardOf(f);
  assert.equal(c.result.act.id, 'view-pr');
  assert.equal(c.result.act.href, PR.url);
  r.facts.destroy();
});

/** The tab's copy of a run it got from a hello after the run ended (app.js makeRun + onHello): its graph and its
 *  status, none of what it did. */
const helloCopy = (status, over = {}) => ({ stepper: moment(3).stepper, status, steps: [], active: [], tokens: {},
  wireDeliveries: {}, gate: null, pendingQuestion: null, endReached: undefined, elapsedMs: null, elapsedSince: null, ...over });
/** The run as the server saved it: stopped while it built, after 3 min 9 s. */
const stoppedState = (over = {}) => restState({ ...moment(3), status: 'stopped', active: [], elapsedMs: 189000, ...over });

test('an ended run the tab holds without its step rows (a page loaded since) shows the server\'s steps and time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const r = rig({ snaps: [held(helloCopy('stopped'))], answers: {
    [RUN_URL]: json(200, { state: stoppedState(), live: null, extras: null }) } });
  const f = follow({ liveId: 'r1', ended: true });
  r.facts.want([f]);
  assert.equal(r.facts.cardOf(f), null, 'nothing to draw while the read is out: never a run that did nothing');
  await flush();
  assert.equal(r.asked(RUN_URL), 1);
  const c = r.facts.cardOf(f);
  const at = c.line.steps.findIndex((s) => s.id === 'n_implementer');
  assert.equal(c.line.steps[at].state, 'stopped', 'the step it stopped in, not a step never reached');
  assert.equal(c.line.cur, at);
  assert.equal(c.word, `Stopped at ${c.line.steps[at].label}`);
  assert.equal(c.clock.ms, 189000, 'the time it ran');
  assert.equal(r.facts.refOf(f).runId, 'r1', 'its actions still go to the run the tab holds');
  r.facts.destroy();
});

test('a tab\'s empty copy stays until the server\'s read is of this ending; a copy with its own rows is kept', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  // The saved row still reads running (the read came before the ending was saved): the tab knows the run stopped.
  const lag = rig({ snaps: [held(helloCopy('stopped'))], answers: {
    [RUN_URL]: json(200, { state: stoppedState({ status: 'running' }), live: null, extras: null }) } });
  const f = follow({ liveId: 'r1', ended: true });
  lag.facts.want([f]);
  lag.facts.cardOf(f);
  await flush();
  assert.equal(lag.facts.cardOf(f).state, 'stopped', 'never a working card for a run the tab knows has ended');
  lag.facts.destroy();
  // The read failed (offline, refused): the tab's copy still says how the run ended.
  const off = rig({ snaps: [held(helloCopy('stopped'))], answers: { [RUN_URL]: json(500, { error: 'no' }) } });
  off.facts.want([f]);
  await flush();
  assert.equal(off.facts.cardOf(f).state, 'stopped');
  off.facts.destroy();
  // A tab that watched the run keeps its own rows: the server's read adds only what the tab never holds.
  const own = { ...moment(3), status: 'stopped', active: [], elapsedMs: 61000 };
  const seen = rig({ snaps: [held(own)], answers: {
    [RUN_URL]: json(200, { state: stoppedState(), live: null, extras: null }) } });
  seen.facts.want([f]);
  seen.facts.cardOf(f);
  await flush();
  assert.equal(seen.facts.cardOf(f).clock.ms, 61000, 'the tab\'s own run');
  seen.facts.destroy();
});

test('a failed run the tab holds without its step rows keeps the reason only the tab knows', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const r = rig({ snaps: [held(helloCopy('error', { error: 'git push failed: no remote' }))], answers: {
    [RUN_URL]: json(200, { state: stoppedState({ status: 'error' }), live: null, extras: null }) } });
  const f = follow({ liveId: 'r1', ended: true });
  r.facts.want([f]);
  r.facts.cardOf(f);
  await flush();
  const c = r.facts.cardOf(f);
  assert.equal(c.state, 'failed');
  assert.equal(c.wait.title, 'git push failed: no remote');
  assert.equal(c.clock.ms, 189000, 'with the server\'s steps and time');
  r.facts.destroy();
});

/** A sequence's run as the server lists it (followsOf): one run, keyed by its sequence and position. */
const member = (position, over = {}) => follow({ key: `seq:${SEQ}:${position}`, sequence: SEQ, origin: 'sequence', ...over });

test('a sequence\'s run is a run of its own: its own card, its own actions, and no sequence is read', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const r = rig({ answers: {
    [RUN_URL]: json(200, { state: restState(moment(3)), live: live(), extras: null }),
    [`/api/ask/runs/${Q}`]: json(200, { state: restState(moment(1), { id: Q, title: 'Plan the work', status: 'done' }), live: null, extras: null }),
  } });
  const build = member(2, { title: 'Roles' });
  const plan = member(1, { run: Q, title: 'Plan the work', ended: true, plans: true });
  r.facts.want([build, plan]);
  for (let i = 0; i < 4; i++) { r.facts.cardOf(build); r.facts.cardOf(plan); await flush(); }
  const c = r.facts.cardOf(build);
  assert.equal(c.state, 'working');
  assert.equal(c.line.steps.length, moment(3).stepper.graph.nodes.filter((n) => n.kind === 'agent').length, 'its own steps, no stop of another run');
  assert.equal(r.facts.refOf(build).pipelineId, P, 'its actions go to itself');
  assert.equal(r.facts.refOf(plan).pipelineId, Q);
  assert.deepEqual([...r.facts.runsOf(build)], [P]);
  assert.deepEqual([...r.facts.runsOf(plan)], [Q]);
  assert.ok(!r.calls.some((u) => u.startsWith('/api/run-sequences/')), 'no sequence is read: the server lists its runs');
  assert.equal(r.facts.again, undefined);
  r.facts.destroy();
});

test('a sequence\'s first run with no row yet starts: the Worca row, and nothing is read', async () => {
  const r = rig();
  const f = member(1, { run: null, liveId: null });
  r.facts.want([f]);
  await flush();
  const c = r.facts.cardOf(f);
  assert.equal(c.state, 'starting');
  assert.deepEqual(c.agents.map((a) => [a.name, a.doing]), [['Worca', 'Getting the run ready']]);
  assert.deepEqual(r.calls, []);
  assert.equal(r.facts.cardOf(member(1, { run: null, ended: true })).word, 'Deleted', 'ended with no run: gone');
  r.facts.destroy();
});

// Chat flow D23, C9: the Plans card's rows are the planning run's own: the tasks of its step with task cells, by their
// status. A written plan is done; what builds it later is another run's card. None for any other run.
test('plansOf: a planning run\'s plans, from its tasks; a written plan is done; null for any other run', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const r = rig({ answers: {
    [RUN_URL]: json(200, { state: restState(moment(3)), live: live(), extras: null }),
    [`/api/runs/${P}/tasks`]: json(200, { tasks: [
      { node: 'n_implementer', id: 't1', title: 'Roles', status: 'done' }, { node: 'n_reviewer', id: 'x1', title: 'Other step', status: 'pending' },
      { node: 'n_implementer', id: 't2', title: 'Invites', status: 'running' }, { node: 'n_implementer', id: 't3', title: 'Emails', status: 'pending' },
      { node: 'n_implementer', id: 't4', title: 'Billing', status: 'error' } ] }),
  } });
  const f = member(1, { title: 'Plan the work', plans: true });
  r.facts.want([f]);
  for (let i = 0; i < 4; i++) { r.facts.plansOf(f); await flush(); }
  assert.deepEqual(r.facts.plansOf(f), { sub: '1 of 4 done', rows: [
    { mark: 'done', text: 'Roles', end: 'Done' },
    { mark: 'work', text: 'Invites', end: 'Planning' },
    { mark: 'todo', text: 'Emails', end: '' },
    { mark: 'failed', text: 'Billing', end: 'Failed' },
  ] });
  assert.equal(r.asked(`/api/runs/${P}/tasks`), 1, 'read once');
  assert.equal(r.facts.plansOf(member(2)), null, 'a build run has no plans');
  assert.equal(r.facts.plansOf(follow()), null, 'nor has any other run');
  assert.equal(r.facts.plansOf(member(1, { run: null, plans: true })), null, 'nor a planning run with no row yet');
  r.facts.destroy();
  assert.equal(r.facts.plansOf(f), null, 'nothing after destroy');
});

test('a hidden card\'s clock does not tick; a shown one\'s does, once a second', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let visible = false;
  const r = rig({ snaps: [held(moment(3))], shown: () => visible });
  const f = follow({ liveId: 'r1' });
  r.facts.want([f]);
  r.facts.cardOf(f);
  await flush(20);
  const base = r.changes();
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(r.changes(), base, 'nothing ticks while the card is hidden');
  visible = true;
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(r.changes(), base + 1);
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(r.changes(), base + 2);
  // An ended follow does not tick.
  r.facts.want([follow({ liveId: 'r1', ended: true })]);
  await flush();
  const after = r.changes();
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(r.changes(), after);
  r.facts.destroy();
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(r.changes(), after, 'nothing after destroy');
});

// C7 in the real app: onLog keeps what each step does now, onError keeps why it failed, and the run store hands both on.
test('app: the run store hands on a step\'s last tool line and the error', async () => {
  const ctx = await bootChat({ arms: () => null });
  hello(ctx, [liveRun({ runId: 'r7', pipelineId: Q, title: 'Build it' })]);
  await ctx.settle(4);
  const log = (o) => ctx.dispatch({ type: 'log', runId: 'r7', source: 'implementer', level: 'debug', ts: 5, ...o });
  log({ text: '→ Read src/a.mjs', executionId: 'x:n_impl:1' });
  log({ text: '→ Grep login', executionId: 'x:n_impl:1', sub: true, source: 'implementer ▸ Explore the login', ts: 6 });   // a helper's line: the agent's own stays
  log({ text: '→ Grep nobody', executionId: 'x:n_impl:1', sub: true });               // a helper's line that names no helper
  log({ text: 'Thinking about it', executionId: 'x:n_impl:1' });                     // no arrow: not a tool line
  log({ text: '→ Edit src/b.mjs', executionId: 'x:n_impl:1', level: 'info' });       // not the debug line
  log({ text: '→ Bash npm test', desc: 'Run the tests', executionId: 'x:n_rev:1', ts: 9 });
  log({ text: '→ Read src/c.mjs' });                                                  // no execution
  await ctx.settle(2);
  const snap = () => ctx.window.__np.askRunStore.get('r7');
  assert.deepEqual(snap().run.activity, {
    'x:n_impl:1': { text: 'Read src/a.mjs', desc: '', at: 5, subs: { 'Explore the login': { text: 'Grep login', desc: '', at: 6 } } },
    'x:n_rev:1': { text: 'Bash npm test', desc: 'Run the tests', at: 9 },
  });
  // Written again, an execution is the newest: the cap drops the quietest one, here the reviewer.
  log({ text: '→ Edit src/a.mjs', executionId: 'x:n_impl:1', ts: 11 });
  for (let i = 0; i < 63; i++) log({ text: `→ Read f${i}`, executionId: `x:n_s${i}:1` });
  await ctx.settle(2);
  const ids = Object.keys(snap().run.activity);
  assert.equal(ids.length, 64, 'the newest 64 executions');
  assert.equal(ids.at(-1), 'x:n_s62:1');
  assert.equal(ids.includes('x:n_rev:1'), false, 'the quietest went first');
  assert.deepEqual(snap().run.activity['x:n_impl:1'], { text: 'Edit src/a.mjs', desc: '', at: 11,
    subs: { 'Explore the login': { text: 'Grep login', desc: '', at: 6 } } }, 'the one written again stays, with its helpers');
  ctx.dispatch({ type: 'error', runId: 'r7', message: 'push refused: the remote has new work\n    at stack' });
  await ctx.settle(2);
  assert.equal(snap().run.error, 'push refused: the remote has new work', 'its first line');
  ctx.dispatch({ type: 'error', runId: 'r7', message: `push refused: ${'x'.repeat(300)}` });
  await ctx.settle(2);
  assert.equal(snap().run.error, `push refused: ${'x'.repeat(300)}`.slice(0, 200), 'at most 200 characters');
});
