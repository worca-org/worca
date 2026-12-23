// test/night-desk.test.mjs — the Away mode desk (night/harness-night.mjs) on a stand-in for the run harness: a plain object
// with a clock, an open question and the few calls the desk makes. No run, no process, no model.
import { test, after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { importClosure } from '../tools/import-graph.mjs';
import { setNightMode, setNightModeToggle } from '../src/core/settings.mjs';
import { createNightDesk, nightDeskOf } from '../src/core/night/harness-night.mjs';

useTempHome(after);
let home; const prev = {};
before(() => {
  home = tmpDir('worca-night-desk-');
  for (const k of ['HOME', 'USERPROFILE']) { prev[k] = process.env[k]; process.env[k] = home; }
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE']) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
  await rm(home, { recursive: true, force: true, maxRetries: 3 });
});
beforeEach(async () => { await setNightMode({ enabled: true, graceMinutes: 1, strategy: 'weights', window: null }); await setNightModeToggle('auto'); });

const PUBLIC = ['nightMayDecideNow', 'nightDecision', 'awayOwner', 'setNightOverride', 'nightConfigChanged'];
const START = Date.parse('2026-09-27T12:00:00Z');
const Q = { id: 'c1', kind: 'clarify', questions: [{ id: 'a', question: 'A?', options: ['x', 'y'], confidence: [90, 10], recommended: 'x' }] };

/** What the desk needs of a harness, with everything it did written down. `answer` says whether an answer is taken. */
function fakeHost({ answer = () => true, ...extra } = {}) {
  const seen = { answers: [], events: [], logs: [] };
  let t = START; let timer = null;
  const host = {
    seen, projectDir: '/tmp/night-desk', opts: {}, auto: false, pipeline: null, pendingQuestion: null, claude: {},
    abort: new AbortController(), pauseAbort: new AbortController(),
    state: { status: 'running', steps: [], subAgents: [] },
    _night: { optIn: true, override: 'auto', q: null, timer: null, openedAt: null, deciding: false, since: null, decisions: new Map(), count: 0, flagged: 0, answers: 0, checks: 0 },
    _nightClock: { now: () => t, setTimeout: (fn, ms) => { timer = { at: t + ms, fn }; return timer; }, clearTimeout: (x) => { if (timer === x) timer = null; } },
    getState() { return this.state; },
    _emit(name, payload) { seen.events.push([name, payload]); },
    _log(source, level, text) { seen.logs.push(`${level} ${text}`); },
    answer(id, payload, by) { if (!answer()) return false; seen.answers.push({ id, payload, by }); this.pendingQuestion = null; return true; },
    /** Open an ask the way the harness does: it is pending first, then the desk hears of it. */
    open(q) { let reject; const p = new Promise((_ok, no) => { reject = no; }); p.catch(() => {}); this.pendingQuestion = { ...q, reject }; this._nightArm(q); return p; },
    async tick(ms) { t += ms; if (timer && timer.at <= t) { const { fn } = timer; timer = null; fn(); } for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); },
    get waiting() { return timer !== null; },
  };
  const desk = nightDeskOf(host);
  for (const [name, fn] of Object.entries(desk)) host[PUBLIC.includes(name) ? name : `_${name}`] = fn;
  return Object.assign(host, extra);
}

test('an open question is answered once the grace time is over, and the answer is on the harness', async () => {
  const host = fakeHost();
  host.open(Q);
  assert.equal(host.waiting, true, 'the countdown runs on the harness\'s clock');
  await host.tick(59_000);
  assert.deepEqual(host.seen.answers, [], 'not before the grace time');
  await host.tick(2_000);
  assert.deepEqual(host.seen.answers, [{ id: 'c1', payload: { answers: [{ id: 'a', choice: 'x' }] }, by: 'night-mode' }]);
  assert.equal(host.nightDecision('c1').strategy, 'weights');
  assert.equal(host._night.count, 1);
  assert.equal(host.state.night.decisions, 1, 'the run\'s state carries the count');
  assert.equal(host.seen.events.filter(([n]) => n === 'night-decision').length, 1);
  assert.ok(host.seen.logs.some((l) => l.startsWith('info Away mode answered clarify c1')), host.seen.logs.join('\n'));
});

test('a person who answers first ends it: no timer is left, and a late one decides nothing', async () => {
  const host = fakeHost();
  host.open(Q);
  host._nightDisarm();
  assert.equal(host.waiting, false);
  host.open(Q);
  host.pendingQuestion = null;             // answered while the timer still runs
  await host.tick(120_000);
  assert.deepEqual(host.seen.answers, []);
  assert.equal(host.nightDecision('c1'), null);
});

test('an unattended run whose question cannot be answered fails with the reason, never waits', async () => {
  const host = fakeHost({ answer: () => false, auto: true });
  const asked = host.open(Q).then(() => 'answered', (e) => e.message);
  await host.tick(0);
  assert.equal(await Promise.race([asked, new Promise((r) => { setImmediate(() => r('still waiting')); })]),
    'Away mode could not answer clarify c1 in an unattended run');
  assert.equal(host.pendingQuestion, null);
  assert.equal(host.nightDecision('c1'), null, 'no record of an answer that never landed');
});

test('a limit pauses the run once and switches Away mode off for it', async () => {
  await setNightMode({ enabled: true, graceMinutes: 1, strategy: 'weights', window: null, maxDecisions: 1 });
  const pauses = [];
  const host = fakeHost({ _pauseFor: (reason, _node, { detail }) => { pauses.push([reason, detail]); return true; } });
  host._night.count = 1;
  host.open(Q);
  await host.tick(61_000);
  assert.deepEqual(host.seen.answers, []);
  assert.deepEqual(pauses, [['night_guardrail', 'Paused: worca answered 1 times on this run, the limit you set. Resume to continue, or raise the limit in Settings › Away mode › Limits.']]);
  assert.equal(host._night.override, 'off');
});

test('the desk calls its own steps through the harness, so one replaced there is the one that runs', async () => {
  for (const step of ['_nightFire', '_nightDecide']) {
    const host = fakeHost();
    let ran = 0;
    host[step] = async () => { ran += 1; };
    host.open(Q);
    await host.tick(61_000);
    assert.equal(ran, 1, step);
    assert.deepEqual(host.seen.answers, [], step);
  }
});

test('one desk per harness, and a harness without Away mode state is left alone', () => {
  const host = fakeHost();
  assert.equal(nightDeskOf(host), nightDeskOf(host));
  assert.notEqual(nightDeskOf(host), nightDeskOf(fakeHost()));
  const bare = {};
  const desk = createNightDesk(bare);
  desk.nightArm(Q); desk.nightDisarm(); desk.nightCancel('c1'); desk.nightPublish();
  assert.equal(desk.nightMayDecideNow(Q), false);
  assert.deepEqual(bare, {});
});

test('the desk loads without the run harness', () => {
  const { modules } = importClosure('src/core/night/harness-night.mjs');
  assert.ok(modules.includes('src/core/night/decider.mjs'), 'the closure was read');
  assert.deepEqual(modules.filter((m) => /\/(run-harness|orchestrator)\.mjs$/.test(m)), []);
});
