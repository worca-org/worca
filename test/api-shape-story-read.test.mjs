// test/api-shape-story-read.test.mjs — a Shaper send over HTTP: POST /api/run from a chat card makes one Refiner call
// before the first step when the flag and the person's switch are on, none otherwise, and the stored story comes back in
// a fresh hello frame (what a reloaded page reads). Mock engine; the model runner is the Guide's test seam.
// SANDBOX: HOME/USERPROFILE point at a temp dir, so the switch and the cost limit are real settings. One app boot.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { setCurrentSourceBranch, useSandboxHome } from './helpers/source-branch-current.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { getDb } from '../src/core/db.mjs';
import { createThread, appendMessage, listMessages } from '../src/core/ask/store.mjs';
import { recordCostDelta } from '../src/core/cost-budget.mjs';
import { _setGuideCheckForTest, quotePromptText } from '../src/core/prompt-check/grade.mjs';
import { INTENT_LEADS, shapeRoleLine } from '../src/shared/intent-leads.mjs';
// A namespace read, so a missing _setStoryReadForTest fails only its own tests.
import * as STORY_READ from '../src/core/shape/story-read.mjs';
import * as STORY from '../src/shared/shape/story.mjs';

useTempHome(after);
const home = useSandboxHome(after);

const ENV = ['WORCA_TEST_ALLOW_HOME_FALLBACK', 'WORCA_FLAGS', 'WORCA_MOCK', 'WORCA_IDENTITY_HEADER', 'WORCA_IDENTITY_TRUSTED_PROXIES'];
const prevEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
process.env.WORCA_MOCK = '1';
process.env.WORCA_FLAGS = '-shaperSmallRuns';
delete process.env.WORCA_IDENTITY_HEADER;
delete process.env.WORCA_IDENTITY_TRUSTED_PROXIES;

let srv, base, wsBase, runs, dir;
before(async () => {
  const mod = await import('../ui/server.mjs');
  ({ runs } = mod);
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  wsBase = `ws://127.0.0.1:${srv.address().port}/ws`;
  const { addProject } = await import('../src/core/projects.mjs');
  dir = gitDir('api-story');
  await addProject({ name: 'apistory', path: dir });
  await setCurrentSourceBranch(dir);   // a card that names no branch can start
});
afterEach(() => { _setGuideCheckForTest(null); STORY_READ._setStoryReadForTest?.(null); });
after(async () => {
  if (srv) {
    await Promise.race([
      new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }),
      new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); }),
    ]);
  }
  for (const [k, v] of Object.entries(prevEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const MODEL = 'claude-sonnet-5-5';
const pickModel = () => ({ model: MODEL });
const BODY_LINES = 'Send each reviewer a Zephyrquill digest\nof their open reviews\nevery Monday';   // three typed lines
const REPLY = {
  checks: {
    who: { covered: false, proposal: 'Each reviewer with open reviews' },
    what: { covered: true }, trigger: { covered: true },
    limits: { covered: false },
    done: { covered: true },
  },
  size: 'medium',
};
function stub(extra = {}) {
  const calls = [];
  _setGuideCheckForTest({ pickModel, ...extra, run: async (o) => { calls.push(o); return { text: JSON.stringify(REPLY) }; } });
  return calls;
}

const JSONH = { 'Content-Type': 'application/json' };
const send = (method, path, body) => fetch(`${base}${path}`, { method, headers: JSONH, body: JSON.stringify(body) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function withFlags(value, fn) {
  const was = process.env.WORCA_FLAGS;
  if (value === undefined) process.env.WORCA_FLAGS = '-shaperSmallRuns'; else process.env.WORCA_FLAGS = value;
  try { await fn(); } finally {
    if (was === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = was;
  }
}
const on = (fn) => () => withFlags('shaperSmallRuns', fn);

let cards = 0;
const SENT_TEXT = `${INTENT_LEADS.shape}\n\n${shapeRoleLine('qa')}\n\n${BODY_LINES}`;
/** The blocks of a user row sent with the Refiner switch on: the shared module's stamp. */
const sentOnBlocks = () => (STORY.STORY_SWITCH_BLOCK ? [STORY.STORY_SWITCH_BLOCK] : []);
/** The Shaper card proposed for the thread's last message. */
function cardOn(askThreadId) {
  const id = `card_5a${String(++cards).padStart(6, '0')}`;
  appendMessage(askThreadId, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id, state: 'proposed',
    card: { projectDir: dir, brief: 'Add a digest page.', workflowId: 'wf_shape', guardrailsId: 'normal',
      shape: { perspectives: ['product', 'qa'], lead: 'qa' } } }] });
  return { askThreadId, askCardId: id };
}
/** A thread holding a message sent with the switch on and the Shaper card proposed for it. */
function seedCard(createdBy = null) {
  const thread = createThread({ title: 'story', createdBy });
  appendMessage(thread.id, { role: 'user', text: SENT_TEXT, blocks: sentOnBlocks() });
  return cardOn(thread.id);
}
const runBody = (extra = {}) => ({
  prompt: 'Add a digest page.', projectDir: dir, workflowId: 'wf_shape', shape: { perspectives: ['product', 'qa'] }, ...extra,
});

const SETTLED = new Set(['done', 'stopped', 'error', 'paused', 'interrupted']);
/** The run's pending question: the first of `kind`, or any when kind is null (then a settled run gives null). */
async function untilAsk(runId, kind = 'care', ms = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const e = runs.get(runId);
    if (e?.pendingQuestion && (!kind || e.pendingQuestion.kind === kind)) return e.pendingQuestion;
    if (e && SETTLED.has(String(e.status || ''))) {
      if (!kind) return null;
      throw new Error(`run settled (${e.status}) before its ${kind} question: ${e.error || ''}`);
    }
    await sleep(25);
  }
  throw new Error(`no ${kind || 'pending'} question on ${runId}`);
}
async function stop(runId) {
  const e = runs.get(runId);
  if (e && !SETTLED.has(String(e.status || ''))) await send('POST', '/api/stop', { runId });
  const t0 = Date.now();
  while (!SETTLED.has(String(runs.get(runId)?.status || '')) && Date.now() - t0 < 30000) await sleep(25);
}
/** Start a run, hand its first question to `fn`, then stop it. */
async function sending(body, fn, kind = 'care') {
  const r = await send('POST', '/api/run', body);
  assert.equal(r.status, 200, await r.clone().text());
  const { runId } = await r.json();
  try { await fn(await untilAsk(runId, kind), runId); } finally { await stop(runId); }
}
function statsOfRun(runId) {
  const row = getDb().prepare('SELECT shape_stats FROM pipelines WHERE id = ?').get(runs.get(runId)?.pipelineId ?? '');
  assert.ok(row, `run ${runId} has its pipelines row`);
  return JSON.parse(row.shape_stats || 'null');
}
const rowCount = () => getDb().prepare('SELECT COUNT(*) AS n FROM pipelines').get().n;
const noStory = (ask, runId) => {
  assert.equal(Object.hasOwn(ask?.care || {}, 'story'), false, 'no story on the first step');
  assert.equal(Object.hasOwn(statsOfRun(runId) || {}, 'story'), false, 'no story key in shape_stats');
};

test('R-qa-5 (example) / R-qa-7: one send of a three-line message with the switch on makes exactly one Refiner call; each send makes its own', on(async () => {
  const calls = stub();
  await sending(runBody(seedCard()), async (ask, runId) => {
    assert.equal(calls.length, 1, 'exactly one model call for one send');
    assert.ok(calls[0].prompt.includes(quotePromptText(BODY_LINES)), 'the person\'s own message, lead and role line stripped');
    assert.deepEqual(ask.care.story?.parts.map((p) => [p.id, p.text, p.by]), [['who', 'Each reviewer with open reviews', 'refiner']]);
    assert.deepEqual(ask.care.story.removed.map((p) => p.id), ['limits']);
    assert.deepEqual(statsOfRun(runId).story, ask.care.story, 'R-arch-4: stored with the planning run');
  });
  await sending(runBody(seedCard()), async (ask) => {
    assert.ok(ask.care.story);
    assert.equal(calls.length, 2);
  });
}));

test('R-qa-7: the same start without a chat card (the New run form) makes no Refiner call', on(async () => {
  const calls = stub();
  await sending(runBody(), async (ask, runId) => {
    assert.equal(calls.length, 0);
    noStory(ask, runId);
  });
}));

test('R-qa-5 / R-qa-7: with the switch off a send makes no Refiner call and stores no story; switched on again it makes one', on(async () => {
  const calls = stub();
  assert.equal((await send('PUT', '/api/shape/guide/prefs', { on: false })).status, 200);
  try {
    await sending(runBody(seedCard()), async (ask, runId) => {
      assert.equal(calls.length, 0, 'switch off');
      noStory(ask, runId);
    });
  } finally {
    assert.equal((await send('PUT', '/api/shape/guide/prefs', { on: true })).status, 200);
  }
  await sending(runBody(seedCard()), async () => { assert.equal(calls.length, 1, 'switch on'); });
}));

test('R-qa-7: with the flag off a chat-card start makes no Refiner call and stores no story', async () => {
  await withFlags(undefined, async () => {
    const calls = stub();
    await sending(runBody(seedCard()), async (ask, runId) => {
      assert.notEqual(ask?.kind, 'care');
      assert.equal(calls.length, 0);
      noStory(ask, runId);
    }, null);
  });
});

test('R-arch-7: a body carrying shape.refine answers 400, makes no call and creates no run', on(async () => {
  const calls = stub();
  const rows = rowCount();
  const body = runBody({ ...seedCard(), shape: { perspectives: ['product', 'qa'], refine: { text: 'read this', role: null } } });
  const r = await send('POST', '/api/run', body);
  assert.equal(r.status, 400);
  assert.deepEqual(await r.json(), { error: 'shape has unknown field(s): refine' });
  assert.equal(calls.length, 0);
  assert.equal(rowCount(), rows);
}));

test('R-qa-9: a send with no model, or past the rate, makes no call for it and stores no story', on(async () => {
  const none = stub({ pickModel: () => ({ model: null }) });
  await sending(runBody(seedCard()), async (ask, runId) => {
    assert.equal(none.length, 0, 'no model');
    noStory(ask, runId);
  });
  const calls = stub({ ratePerMin: 1 });
  await sending(runBody(seedCard()), async (ask) => {
    assert.ok(ask.care.story, 'the first send is within the rate');
    assert.equal(calls.length, 1);
  });
  await sending(runBody(seedCard()), async (ask, runId) => {
    assert.equal(calls.length, 1, 'the second is past the rate');
    noStory(ask, runId);
  });
}));

test('a start linked to another person\'s chat card makes no Refiner call and stores no story; the owner\'s own does', on(async () => {
  process.env.WORCA_IDENTITY_HEADER = 'X-Forwarded-User';
  process.env.WORCA_IDENTITY_TRUSTED_PROXIES = '127.0.0.1';
  const as = (who, body) => fetch(`${base}/api/run`, { method: 'POST', headers: { ...JSONH, 'x-forwarded-user': who }, body: JSON.stringify(body) });
  const startAs = async (who, body, fn) => {
    const r = await as(who, body);
    assert.equal(r.status, 200, await r.clone().text());
    const { runId } = await r.json();
    try { await fn(await untilAsk(runId), runId); } finally { await stop(runId); }
  };
  try {
    const calls = stub();
    await startAs('bob@example.com', runBody(seedCard('ana@example.com')), async (ask, runId) => {
      assert.equal(calls.length, 0, 'another person\'s card');
      noStory(ask, runId);
    });
    await startAs('ana@example.com', runBody(seedCard('ana@example.com')), async (ask) => {
      assert.equal(calls.length, 1, 'the owner\'s own card');
      assert.ok(ask.care.story);
    });
  } finally {
    delete process.env.WORCA_IDENTITY_HEADER;
    delete process.env.WORCA_IDENTITY_TRUSTED_PROXIES;
  }
}));

/** The first `hello` frame of a new socket: what a reloaded page reads. */
function hello() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsBase);
    const t = setTimeout(() => { ws.terminate(); reject(new Error('no hello')); }, 3000);
    ws.on('message', (data) => {
      const msg = JSON.parse(String(data));
      if (msg.type !== 'hello') return;
      clearTimeout(t);
      ws.close();
      resolve(msg);
    });
    ws.on('error', (e) => { clearTimeout(t); reject(e); });
  });
}

test('R-arch-4 / R-qa-11: a reload reads the open first step with the same parts, authors and revision, and no message text', on(async () => {
  const calls = stub();
  await sending(runBody(seedCard()), async (ask, runId) => {
    const frame = await hello();
    const row = frame.runs.find((x) => x.runId === runId);
    const read = row?.pendingQuestion?.care?.story;
    assert.ok(read, 'the hello frame carries the story on the pending question');
    assert.deepEqual(read, runs.get(runId).pendingQuestion.care.story);
    assert.equal(read.revision, 1);
    assert.deepEqual(read.parts.map((p) => [p.id, p.by]), [['who', 'refiner']]);
    assert.deepEqual(read.removed.map((p) => [p.id, p.by]), [['limits', 'refiner']]);
    assert.doesNotMatch(JSON.stringify(frame), /zephyrquill/i);
    assert.equal(calls.length, 1, 'a reload reads nothing again');
  });
}));

// ── While Refiner reads: Skip, the switch turned off, "not ready" and the late result ──────────────────────────────
/** A runner that ignores its signal and answers only when released: the read stays in flight, or answers late. */
function heldStub() {
  const gates = [];
  const held = {
    calls: [], released: false,
    release: () => { held.released = true; for (const open of gates.splice(0)) open(); },
  };
  _setGuideCheckForTest({ pickModel, run: (o) => new Promise((resolve) => {
    held.calls.push(o);
    gates.push(() => resolve({ text: JSON.stringify(REPLY) }));
  }) });
  return held;
}
async function until(pred, what, ms = 30000) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error(`waited for ${what}`);
    await sleep(20);
  }
}
const asViewer = (who) => (who ? { 'x-forwarded-user': who } : {});
const call = (method, path, body, who) => fetch(`${base}${path}`, { method, headers: { ...JSONH, ...asViewer(who) }, body: JSON.stringify(body) });
const skipRead = (pid, who) => call('POST', `/api/shape/pipelines/${pid}/story/skip`, {}, who);
const setSwitch = (value, who) => call('PUT', '/api/shape/guide/prefs', { on: value }, who);
async function answers(res, status, body) {
  const text = await res.text();
  assert.equal(res.status, status, text);
  if (body !== undefined) assert.deepEqual(JSON.parse(text), body);
}
/** Sends from a new chat card and hands `fn` the run while the Refiner read is in flight. */
async function whileReading(fn, { who, held = heldStub() } = {}) {
  const before = held.calls.length;
  const r = await call('POST', '/api/run', runBody(seedCard(who ?? null)), who);
  assert.equal(r.status, 200, await r.clone().text());
  const { runId } = await r.json();
  try {
    await until(() => held.calls.length === before + 1 && runs.get(runId)?.pipelineId, 'the read in flight');
    await fn({ runId, pid: runs.get(runId).pipelineId, held });
  } finally { held.release(); await stop(runId); }
}
/** The first step, opened while the runner is still held: no story and no "Story not ready" line. */
async function opensPlainly(runId, held) {
  const ask = await untilAsk(runId, 'care', 5000);
  assert.equal(held.released, false, 'before the runner answers');
  noStory(ask, runId);
  assert.equal(Object.hasOwn(ask.care, 'storyNotReady'), false, 'no "Story not ready" line');
  return ask;
}
/** What a reload (or a second client) reads of the run. */
async function frameRow(runId) {
  const row = (await hello()).runs.find((x) => x.runId === runId);
  assert.ok(row, `hello carries run ${runId}`);
  return row;
}

test('R-po-3 / R-qa-8: on a local boot Skip during the read opens the step plainly, and the next send calls Refiner again (1 → 2)', on(async () => {
  const held = heldStub();
  await whileReading(async ({ runId, pid }) => {
    for (const client of ['first client', 'second client']) {
      assert.equal((await frameRow(runId)).shaping?.storyReading, true, `${client}: the run reads as reading`);
    }
    assert.equal(runs.get(runId).pendingQuestion || null, null, 'no step yet');
    await answers(await skipRead(pid), 200, { ok: true, skipped: true });
    await opensPlainly(runId, held);
    assert.deepEqual(statsOfRun(runId).storyRead, { state: 'skipped', reason: 'skip' });
    assert.equal(Object.hasOwn((await frameRow(runId)).shaping, 'storyReading'), false);
    assert.equal(held.calls.length, 1);
  }, { held });
  await whileReading(async () => { assert.equal(held.calls.length, 2, 'Skip changed no pref: the next send reads again'); }, { held });
}));

test('R-po-3 / R-qa-8: the switch turned off during the read opens the step plainly; the next send makes no call, and one again once it is on', on(async () => {
  const held = heldStub();
  try {
    await whileReading(async ({ runId }) => {
      await answers(await setSwitch(false), 200, { on: false, offerSeen: false, rowsOpen: false });
      await opensPlainly(runId, held);
      assert.deepEqual(statsOfRun(runId).storyRead, { state: 'skipped', reason: 'switch' });
      assert.equal(held.calls.length, 1);
    }, { held });
    await sending(runBody(seedCard()), async (ask, runId) => {
      assert.equal(held.calls.length, 1, 'switched off: no call');
      noStory(ask, runId);
      assert.equal(Object.hasOwn(ask.care, 'storyNotReady'), false);
    });
    assert.equal((await setSwitch(true)).status, 200);
    assert.equal(held.calls.length, 1, 'turning it on restarts nothing');
    await whileReading(async () => { assert.equal(held.calls.length, 2, 'switched on again'); }, { held });
  } finally { await setSwitch(true); }
}));

for (const [name, end, outcome] of [
  ['Skip', async (pid) => { await answers(await skipRead(pid), 200, { ok: true, skipped: true }); }, { state: 'skipped', reason: 'skip' }],
  ['the time limit', null, { state: 'not-ready', reason: 'timeout' }],
  ['the switch-off', async () => { assert.equal((await setSwitch(false)).status, 200); }, { state: 'skipped', reason: 'switch' }],
]) {
  test(`R-arch-5 / R-qa-9: a result delivered after ${name} changes nothing for a reload and a second client`, on(async () => {
    if (!end) {
      assert.equal(typeof STORY_READ._setStoryReadForTest, 'function', 'story-read.mjs exports _setStoryReadForTest');
      STORY_READ._setStoryReadForTest({ timeoutMs: 60 });
    }
    try {
      await whileReading(async ({ runId, pid, held }) => {
        if (end) await end(pid);
        await untilAsk(runId, 'care', 5000);
        assert.equal(held.released, false);
        const before = await frameRow(runId);
        const stats = statsOfRun(runId);
        assert.deepEqual(stats.storyRead, outcome);
        assert.equal(before.pendingQuestion.care.storyNotReady, outcome.state === 'not-ready' ? true : undefined);
        held.release();
        await sleep(150);
        for (const client of ['after a reload', 'in a second client']) {
          const row = await frameRow(runId);
          assert.deepEqual(row.pendingQuestion.care, before.pendingQuestion.care, client);
          assert.equal(Object.hasOwn(row.pendingQuestion.care, 'story'), false, client);
          assert.equal(Object.hasOwn(row.shaping, 'storyReading'), false, client);
        }
        assert.deepEqual(statsOfRun(runId), stats, 'shape_stats');
      });
    } finally { await setSwitch(true); }
  }));
}

test('R-arch-5 / R-qa-9: the switch turned off while the first step is open answers 200 and changes nothing on that card', on(async () => {
  stub();
  try {
    await sending(runBody(seedCard()), async (ask, runId) => {
      assert.ok(ask.care.story, 'a story is shown');
      const before = await frameRow(runId);
      const stats = statsOfRun(runId);
      assert.equal((await setSwitch(false)).status, 200);
      await sleep(100);
      const after = await frameRow(runId);
      assert.deepEqual(after.pendingQuestion.care, before.pendingQuestion.care);
      assert.equal(after.pendingQuestion.id, before.pendingQuestion.id);
      assert.deepEqual(statsOfRun(runId), stats);
    });
  } finally { await setSwitch(true); }
}));

test('R-qa-11: Skip with no read in flight, twice, after the run ends and for an unknown pipeline answers skipped:false; flag off 404', on(async () => {
  stub();
  const none = { ok: true, skipped: false };
  let ended = null;
  await sending(runBody(seedCard()), async (ask, runId) => {
    ended = runs.get(runId).pipelineId;
    const stats = statsOfRun(runId);
    await answers(await skipRead(ended), 200, none);
    await answers(await skipRead(ended), 200, none);
    assert.deepEqual(runs.get(runId).pendingQuestion.care, ask.care, 'the open step is unchanged');
    assert.deepEqual(statsOfRun(runId), stats);
  });
  await answers(await skipRead(ended), 200, none);
  await answers(await skipRead('0badf00d'), 200, none);
  await withFlags(undefined, async () => { assert.equal((await skipRead(ended)).status, 404, 'flag off'); });
}));

test('R-qa-11 / R-arch-13: another viewer\'s Skip answers 403 and their switch-off leaves the read alone; the reader\'s own end it', on(async () => {
  process.env.WORCA_IDENTITY_HEADER = 'X-Forwarded-User';
  process.env.WORCA_IDENTITY_TRUSTED_PROXIES = '127.0.0.1';
  const ana = 'ana@example.com';
  const bob = 'bob@example.com';
  try {
    await whileReading(async ({ runId, pid, held }) => {
      await answers(await skipRead(pid, bob), 403,
        { error: { code: 'STORY_READ_NOT_YOURS', message: 'Only the person who sent the message can skip its read.' } });
      assert.equal((await setSwitch(false, bob)).status, 200);
      await sleep(100);
      assert.equal(runs.get(runId).pendingQuestion || null, null, 'still reading');
      assert.equal(runs.get(runId).orch.state.shaping.storyReading, true);
      await answers(await skipRead(pid, ana), 200, { ok: true, skipped: true });
      await opensPlainly(runId, held);
      assert.deepEqual(statsOfRun(runId).storyRead, { state: 'skipped', reason: 'skip' });
      await answers(await skipRead(pid, bob), 200, { ok: true, skipped: false });
    }, { who: ana });
    await whileReading(async ({ runId, held }) => {
      assert.equal((await setSwitch(false, ana)).status, 200);
      await opensPlainly(runId, held);
      assert.deepEqual(statsOfRun(runId).storyRead, { state: 'skipped', reason: 'switch' });
    }, { who: ana });
  } finally {
    await setSwitch(true, ana);
    await setSwitch(true, bob);
    delete process.env.WORCA_IDENTITY_HEADER;
    delete process.env.WORCA_IDENTITY_TRUSTED_PROXIES;
  }
}));

for (const [name, reason, arrange] of [
  ['no result within the limit', 'timeout', () => {
    assert.equal(typeof STORY_READ._setStoryReadForTest, 'function', 'story-read.mjs exports _setStoryReadForTest');
    STORY_READ._setStoryReadForTest({ timeoutMs: 40 });
    heldStub();
  }],
  ['a failing runner', 'model call failed', () => _setGuideCheckForTest({ pickModel, run: async () => { throw new Error('vexilloerr'); } })],
  ['no model', 'no model', () => stub({ pickModel: () => ({ model: null }) })],
]) {
  test(`R-po-4 / R-qa-7: with ${name} the first step is listed storyNotReady and Start requirements is accepted`, on(async () => {
    arrange();
    await sending(runBody(seedCard()), async (ask, runId) => {
      noStory(ask, runId);
      assert.equal(ask.care.storyNotReady, true);
      assert.equal((await frameRow(runId)).pendingQuestion.care.storyNotReady, true, 'a reload reads it too');
      assert.deepEqual(statsOfRun(runId).storyRead, { state: 'not-ready', reason });
      await answers(await send('POST', '/api/answer', { runId, id: ask.id, payload: { care: { position: ask.care.pick.position } } }), 200);
      assert.equal(statsOfRun(runId).story, undefined);
    });
  }));
}

// ── A message sent while the first step is open is ordinary: it never changes that card's story ─────────────────────
test('R-po-6: a chat message sent while the first step is open, with a client story field, leaves the story and its revision unchanged and makes 0 more Refiner calls', on(async () => {
  const calls = stub();
  const card = seedCard();
  await sending(runBody(card), async (ask, runId) => {
    assert.equal(ask.care.story?.revision, 1, 'a story is shown');
    const stats = statsOfRun(runId);
    const forged = { revision: 99, register: 'technical', parts: [{ id: 'who', text: 'Forged', by: 'person' }], removed: [] };
    const r = await send('POST', `/api/ask/threads/${card.askThreadId}/messages`,
      { text: 'Also send it on Fridays', model: MODEL, effort: 'medium', context: {}, story: forged });
    assert.equal(r.status, 202, await r.clone().text());
    await sleep(500);
    assert.deepEqual(statsOfRun(runId), stats, 'shape_stats');
    assert.equal(statsOfRun(runId).story.revision, 1);
    assert.deepEqual(runs.get(runId).pendingQuestion.care.story, ask.care.story, 'the open step is unchanged');
    assert.equal((await frameRow(runId)).pendingQuestion.care.story.revision, 1, 'a reload reads the same');
    assert.equal(calls.length, 1, 'no further Refiner call');
  });
}));

test('R-po-6: a Shaper send while the first step is open starts a card with its own story and 1 Refiner call, and the first story\'s revision is unchanged', on(async () => {
  const calls = stub();
  await sending(runBody(seedCard()), async (first, firstRun) => {
    const stats = statsOfRun(firstRun);
    assert.equal(calls.length, 1);
    await sending(runBody(seedCard()), async (second, secondRun) => {
      assert.equal(calls.length, 2, 'exactly 1 more Refiner call');
      assert.notEqual(runs.get(secondRun).pipelineId, runs.get(firstRun).pipelineId, 'its own run');
      assert.equal(second.care.story.revision, 1);
      assert.deepEqual(statsOfRun(secondRun).story, second.care.story, 'its own record');
    });
    assert.deepEqual(statsOfRun(firstRun), stats);
    assert.equal(statsOfRun(firstRun).story.revision, first.care.story.revision);
  });
}));

// ── The switch as it was at Send: a real send over HTTP, then Start from the card proposed for it ───────────────────
const STAMP = { kind: 'story-switch', on: true };
/** The user row of a send, as stored. */
const sentRow = (threadId) => listMessages(threadId).filter((m) => m.role === 'user').at(-1);
const stampsOf = (threadId) => (sentRow(threadId).blocks || []).filter((b) => b.kind === 'story-switch');
/** POST the message to a new chat, wait for its turn to settle, and propose the Shaper card for it. */
async function sendMessageThenCard(extra = {}) {
  const thread = createThread({ title: 'story' });
  const r = await send('POST', `/api/ask/threads/${thread.id}/messages`,
    { text: SENT_TEXT, model: MODEL, effort: 'medium', context: {}, ...extra });
  assert.equal(r.status, 202, await r.clone().text());
  for (let i = 0; ; i += 1) {
    const snap = await (await fetch(`${base}/api/ask/threads/${thread.id}`)).json();
    if (!snap.inFlight) break;
    assert.ok(i < 1000, 'the turn never settled');
    await sleep(20);
  }
  return cardOn(thread.id);
}
const switchTo = async (value) => assert.equal((await setSwitch(value)).status, 200);
/** Start from `card` and prove nothing was read: no call, no story, no storyRead and no Refiner line in the run's log. */
async function startsUnread(card, calls) {
  await sending(runBody(card), async (ask, runId) => {
    assert.equal(calls.length, 0, '0 Refiner calls');
    noStory(ask, runId);
    assert.equal(Object.hasOwn(ask.care, 'storyNotReady'), false, 'no "Story not ready" line');
    assert.equal(Object.hasOwn(statsOfRun(runId) || {}, 'storyRead'), false, 'no read outcome either');
    const log = runs.get(runId).events.filter((ev) => ev.type === 'log').map((ev) => String(ev.text || ''));
    assert.ok(log.length > 0, 'the run\'s log was captured');
    assert.deepEqual(log.filter((t) => t.startsWith('Refiner:')), [], 'no Refiner read entry in the run log');
  });
}
/** Start from `card` and expect the one read. */
async function startsRead(card, calls) {
  await sending(runBody(card), async (ask, runId) => {
    assert.equal(calls.length, 1, 'exactly 1 Refiner call');
    assert.ok(ask.care.story, 'a story is shown');
    const log = runs.get(runId).events.filter((ev) => ev.type === 'log').map((ev) => String(ev.text || ''));
    assert.ok(log.some((t) => t.startsWith('Refiner:')), 'the read is in the run log');
  });
}

test('R-sec-2 (example) / R-qa-7: send off, turn the switch on, press Start: 0 Refiner calls, no story key, and no Refiner read entry in the run log', on(async () => {
  const calls = stub();
  try {
    await switchTo(false);
    const card = await sendMessageThenCard();   // the switch off: the composer sends no storySwitch field
    assert.deepEqual(stampsOf(card.askThreadId), []);
    await switchTo(true);
    await startsUnread(card, calls);
  } finally { await switchTo(true); }
}));

test('R-qa-9 / R-qa-10: a POST with storySwitch:true and the switch on writes exactly one story-switch block, and Start makes 1 call', on(async () => {
  const calls = stub();
  const card = await sendMessageThenCard({ storySwitch: true });
  assert.deepEqual(stampsOf(card.askThreadId), [STAMP]);
  await startsRead(card, calls);
}));

test('R-qa-9 / R-arch-8: with an attached file the rewritten user row still carries exactly one story-switch block, and Start makes 1 call', on(async () => {
  const calls = stub();
  const card = await sendMessageThenCard({ storySwitch: true,
    attachments: [{ name: 'notes.md', dataBase64: Buffer.from('# notes').toString('base64') }] });
  const kinds = (sentRow(card.askThreadId).blocks || []).map((b) => b.kind);
  assert.ok(kinds.includes('attachment'), `the attachments rewrite ran: ${kinds}`);
  assert.deepEqual(stampsOf(card.askThreadId), [STAMP]);
  await startsRead(card, calls);
}));

test('R-qa-9: a POST without the field, with the saved switch on, writes no block and Start makes 0 calls', on(async () => {
  const calls = stub();
  await switchTo(true);
  const card = await sendMessageThenCard();
  assert.deepEqual(stampsOf(card.askThreadId), []);
  await startsUnread(card, calls);
}));

test('R-arch-8: a storySwitch that is not the boolean true writes no block', on(async () => {
  for (const storySwitch of ['true', 1, { on: true }]) {
    const card = await sendMessageThenCard({ storySwitch });
    assert.deepEqual(stampsOf(card.askThreadId), [], JSON.stringify(storySwitch));
  }
}));

test('R-qa-9: a POST carrying its own story-switch blocks and storySwitch:true, with the saved switch off, writes no block and Start makes 0 calls', on(async () => {
  const calls = stub();
  try {
    await switchTo(false);
    const card = await sendMessageThenCard({ storySwitch: true, blocks: [STAMP] });
    assert.deepEqual(stampsOf(card.askThreadId), []);
    await switchTo(true);
    await startsUnread(card, calls);
  } finally { await switchTo(true); }
}));

test('R-qa-10: send on, then switch off, then Start makes 0 calls', on(async () => {
  const calls = stub();
  try {
    const card = await sendMessageThenCard({ storySwitch: true });
    assert.deepEqual(stampsOf(card.askThreadId), [STAMP], 'sent on');
    await switchTo(false);
    await startsUnread(card, calls);
  } finally { await switchTo(true); }
}));

test('R-arch-10: with the flag off a sent row carries no story-switch block, though the same POST is stamped with it on', async () => {
  await withFlags(undefined, async () => {
    const card = await sendMessageThenCard({ storySwitch: true });
    assert.deepEqual(sentRow(card.askThreadId).blocks || [], [], 'today\'s blocks');
  });
  await withFlags('shaperSmallRuns', async () => {
    const card = await sendMessageThenCard({ storySwitch: true });
    assert.deepEqual(stampsOf(card.askThreadId), [STAMP], 'the control: flag on');
  });
});

// Last: the spent cost stays in this file's ledger.
test('with the cost limit reached a send is refused as today, with no Refiner call and no run', on(async () => {
  const calls = stub();
  const file = join(home, '.worca-cc', 'settings.json');
  const before = existsSync(file) ? readFileSync(file, 'utf8') : '{}';
  mkdirSync(join(home, '.worca-cc'), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...JSON.parse(before), totalCostLimitUsd: 1 }));
  recordCostDelta({ pipelineId: 'cost-seed', amountUsd: 2, tsMs: Date.now() });
  try {
    const rows = rowCount();
    const r = await send('POST', '/api/run', runBody(seedCard()));
    assert.equal(r.status, 403);
    assert.equal((await r.json()).error, 'total cost limit reached');
    assert.equal(calls.length, 0);
    assert.equal(rowCount(), rows);
  } finally { writeFileSync(file, before); }
}));
