// test/api-shape-story-edit.test.mjs — the Story's one write route over HTTP: POST /api/shape/pipelines/:pid/story
// (change, remove, Fill in again) while the first step is open. Each applied edit makes one Refiner call from the sent
// message and the kept parts, which sizes the feature again; a refused edit changes nothing. Mock engine; the model
// runner is the Guide's test seam.
// SANDBOX: HOME/USERPROFILE point at a temp dir, so the switch is a real setting. One app boot.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { useTempHome } from './helpers/temp-home.mjs';
import { setCurrentSourceBranch, useSandboxHome } from './helpers/source-branch-current.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { getDb } from '../src/core/db.mjs';
import { createThread, appendMessage, deleteThread, linkRun, listRunLinks } from '../src/core/ask/store.mjs';
import { _setGuideCheckForTest, quotePromptText } from '../src/core/prompt-check/grade.mjs';
import { INTENT_LEADS, shapeRoleLine } from '../src/shared/intent-leads.mjs';
import { storyHead } from '../src/shared/shape/story.mjs';
// A namespace read: the stamp is a new export of the same module.
import * as STORY from '../src/shared/shape/story.mjs';

useTempHome(after);
useSandboxHome(after);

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
  dir = gitDir('api-story-edit');
  await addProject({ name: 'apistoryedit', path: dir });
  await setCurrentSourceBranch(dir);   // a card that names no branch can start
});
afterEach(() => { _setGuideCheckForTest(null); });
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
const BODY_LINES = 'Send each reviewer a Zephyrquill digest\nof their open reviews\nevery Monday';
// The read keeps one part (who) and leaves one open (limits, no proposal).
const REPLY = {
  checks: {
    who: { covered: false, proposal: 'Each reviewer with open reviews' },
    what: { covered: true }, trigger: { covered: true },
    limits: { covered: false },
    done: { covered: true },
  },
  size: 'medium',
};
const FILL_ONE = { proposals: { who: 'Reviewers who have an open review' } };
/** A runner whose first call is the read and whose later calls answer `state.fill`, once `state.hold` (when set)
 *  resolves. */
function stub(fill = FILL_ONE, extra = {}) {
  const state = { calls: [], fill, hold: null };
  _setGuideCheckForTest({ pickModel, ...extra, run: async (o) => {
    state.calls.push(o);
    if (state.calls.length > 1 && state.hold) await state.hold;
    return { text: JSON.stringify(state.calls.length === 1 ? REPLY : state.fill) };
  } });
  return state;
}

const JSONH = { 'Content-Type': 'application/json' };
const asViewer = (who) => (who ? { 'x-forwarded-user': who } : {});
const send = (method, path, body, who) => fetch(`${base}${path}`, { method, headers: { ...JSONH, ...asViewer(who) }, body: JSON.stringify(body) });
const editStory = (pid, body, who) => send('POST', `/api/shape/pipelines/${pid}/story`, body, who);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function withFlags(value, fn) {
  const was = process.env.WORCA_FLAGS;
  if (value === undefined) process.env.WORCA_FLAGS = '-shaperSmallRuns'; else process.env.WORCA_FLAGS = value;
  try { await fn(); } finally {
    if (was === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = was;
  }
}
const on = (fn) => () => withFlags('shaperSmallRuns', fn);
async function shared(fn) {
  process.env.WORCA_IDENTITY_HEADER = 'X-Forwarded-User';
  process.env.WORCA_IDENTITY_TRUSTED_PROXIES = '127.0.0.1';
  try { await fn(); } finally {
    delete process.env.WORCA_IDENTITY_HEADER;
    delete process.env.WORCA_IDENTITY_TRUSTED_PROXIES;
  }
}

let cards = 0;
const sentText = (body = BODY_LINES) => `${INTENT_LEADS.shape}\n\n${shapeRoleLine('qa')}\n\n${body}`;
/** The blocks of a user row sent with the Refiner switch on: the shared module's stamp. */
const sentOnBlocks = () => (STORY.STORY_SWITCH_BLOCK ? [STORY.STORY_SWITCH_BLOCK] : []);
/** A thread holding a message sent with the switch on and the Shaper card proposed for it. */
function seedCard(createdBy = null) {
  const thread = createThread({ title: 'story', createdBy });
  appendMessage(thread.id, { role: 'user', text: sentText(), blocks: sentOnBlocks() });
  const id = `card_5e${String(++cards).padStart(6, '0')}`;
  appendMessage(thread.id, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id, state: 'proposed',
    card: { projectDir: dir, brief: 'Add a digest page.', workflowId: 'wf_shape', guardrailsId: 'normal',
      shape: { perspectives: ['product', 'qa'], lead: 'qa' } } }] });
  return { askThreadId: thread.id, askCardId: id };
}
const runBody = (extra = {}) => ({
  prompt: 'Add a digest page.', projectDir: dir, workflowId: 'wf_shape', shape: { perspectives: ['product', 'qa'] }, ...extra,
});

const SETTLED = new Set(['done', 'stopped', 'error', 'paused', 'interrupted']);
async function untilCare(runId, ms = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const e = runs.get(runId);
    if (e?.pendingQuestion?.kind === 'care') return e.pendingQuestion;
    if (e && SETTLED.has(String(e.status || ''))) throw new Error(`run settled (${e.status}) before its care question: ${e.error || ''}`);
    await sleep(25);
  }
  throw new Error(`no care question on ${runId}`);
}
async function stop(runId) {
  const e = runs.get(runId);
  if (e && !SETTLED.has(String(e.status || ''))) await send('POST', '/api/stop', { runId });
  const t0 = Date.now();
  while (!SETTLED.has(String(runs.get(runId)?.status || '')) && Date.now() - t0 < 30000) await sleep(25);
}
/** Start a run from a chat card, hand its open first step to `fn`, then stop it. */
async function atFirstStep(fn, { who = null, card = seedCard(who) } = {}) {
  const r = await send('POST', '/api/run', runBody(card), who);
  assert.equal(r.status, 200, await r.clone().text());
  const { runId } = await r.json();
  try {
    const ask = await untilCare(runId);
    const entry = runs.get(runId);
    await fn({ runId, pid: entry.pipelineId, entry, ask, card,
      story: () => runs.get(runId).pendingQuestion.care.story });
  } finally { await stop(runId); }
}
function statsOfRun(runId) {
  const row = getDb().prepare('SELECT shape_stats FROM pipelines WHERE id = ?').get(runs.get(runId)?.pipelineId ?? '');
  assert.ok(row, `run ${runId} has its pipelines row`);
  return JSON.parse(row.shape_stats || 'null');
}
async function answers(res, status, body) {
  const text = await res.text();
  assert.equal(res.status, status, text);
  if (body !== undefined) assert.deepEqual(JSON.parse(text), body);
}
/** The status and the `{ error: { code, message } }` body of a refusal. */
async function refusal(res, status, code, message) {
  const text = await res.text();
  assert.equal(res.status, status, text);
  const { error } = JSON.parse(text);
  assert.deepEqual([error?.code, error?.message], [code, message], text);
  return JSON.parse(text);
}
/** `act` is refused, and the stored story, shape_stats and the pending question are what they were. */
async function changesNothing(runId, act) {
  const stats = statsOfRun(runId);
  const pending = structuredClone(runs.get(runId).pendingQuestion);
  const out = await act();
  assert.deepEqual(statsOfRun(runId), stats, 'shape_stats');
  assert.deepEqual(runs.get(runId).pendingQuestion, pending, 'the pending question');
  return out;
}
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

const NOT_OPEN = [409, 'STORY_NOT_OPEN', 'This story can no longer be changed.'];
const NOT_YOURS = [403, 'STORY_NOT_YOURS', 'Only the person who started this run can change its story.'];
const BAD = [400, 'BAD_STORY_EDIT', 'That change cannot be made.'];
const STALE = [409, 'STORY_STALE', 'The story changed · it is shown as it is now.'];
const SOURCE_GONE = [409, 'STORY_SOURCE_GONE', 'The message this story was read from is gone.'];

test('R-qa-13: with the flag off the route answers 404 and changes nothing', on(async () => {
  const model = stub();
  await atFirstStep(async ({ runId, pid }) => {
    await withFlags('shaperSmallRuns', async () => {
      assert.equal((await editStory(pid, { revision: 1, action: 'nonsense' })).status, 400, 'on: the route is there');
    });
    await withFlags(undefined, () => changesNothing(runId, async () => {
      assert.equal((await editStory(pid, { revision: 1, action: 'remove', id: 'who' })).status, 404);
    }));
    assert.equal(model.calls.length, 1);
  });
}));

/** The open step once it is the re-emitted frame `version`. */
async function untilVersion(runId, version, ms = 10000) {
  const t0 = Date.now();
  while (runs.get(runId).pendingQuestion.version !== version && Date.now() - t0 < ms) await sleep(25);
  assert.equal(runs.get(runId).pendingQuestion.version, version, 'the open step\'s frame');
  return runs.get(runId).pendingQuestion;
}

test('R-qa-5 / R-qa-4: a change, a removal and a Fill in again each make exactly 1 model call, and the stored story carries the runner\'s size', on(async () => {
  const model = stub({ proposals: {}, size: 'large' });
  await atFirstStep(async ({ runId, pid, story }) => {
    assert.equal(model.calls.length, 1, 'the read');
    assert.equal(story().size, 'medium');
    await answers(await editStory(pid, { revision: 1, action: 'change', id: 'who', text: 'Only team leads' }), 200, { ok: true, revision: 2, version: 2 });
    await untilVersion(runId, '2.1');
    assert.equal(model.calls.length, 2, '1 call for a change');
    assert.ok(model.calls[1].prompt.includes(quotePromptText(BODY_LINES)), 'the route passes the sent message');
    assert.ok(model.calls[1].prompt.includes('Only team leads'), 'with the changed part');
    assert.equal(statsOfRun(runId).story.size, 'large');
    assert.deepEqual(story().parts.map((p) => [p.id, p.text, p.by]), [['who', 'Only team leads', 'person']]);
    model.fill = { proposals: {}, size: 'small' };
    await answers(await editStory(pid, { revision: 2, action: 'remove', id: 'who' }), 200, { ok: true, revision: 3 });
    await untilVersion(runId, '3.1');
    assert.equal(model.calls.length, 3, '1 call for a removal');
    assert.ok(model.calls[2].prompt.includes(quotePromptText(BODY_LINES)), 'the route passes the sent message');
    assert.equal(statsOfRun(runId).story.size, 'small');
    assert.deepEqual(story().parts, []);
    model.fill = { ...FILL_ONE, size: 'medium' };
    await answers(await editStory(pid, { revision: 3, action: 'fill' }), 200, { ok: true, revision: 4, filled: 1 });
    await sleep(50);
    assert.equal(model.calls.length, 4, '1 call for one Fill in again');
    assert.equal(statsOfRun(runId).story.size, 'medium');
    assert.equal(Object.hasOwn(runs.get(runId).pendingQuestion.care, 'sizing'), false);
    assert.deepEqual(statsOfRun(runId).story, story(), 'stored with the planning run');
    assert.doesNotMatch(JSON.stringify(await hello()), /zephyrquill/i, 'the message is not kept on the run');
  });
}));

test('an edit answers while Refiner still sizes; a reload reads "sizing" from the open step until the size lands', on(async () => {
  const model = stub({ proposals: {}, size: 'large' });
  let release;
  model.hold = new Promise((r) => { release = r; });
  await atFirstStep(async ({ runId, pid }) => {
    const row = async () => (await hello()).runs.find((x) => x.runId === runId);
    try {
      await answers(await editStory(pid, { revision: 1, action: 'remove', id: 'who' }), 200, { ok: true, revision: 2, version: 2 });
      const during = await row();
      assert.equal(during.pendingQuestion.care.sizing, true, 'a reload and a second tab read sizing');
      assert.equal(during.pendingQuestion.care.story.size, 'medium', 'with the last size');
      assert.equal(Object.hasOwn(statsOfRun(runId).story, 'sizing'), false);
    } finally { release(); }
    await untilVersion(runId, '2.1');
    const after = await row();
    assert.equal(Object.hasOwn(after.pendingQuestion.care, 'sizing'), false);
    assert.equal(after.pendingQuestion.care.story.size, 'large');
    assert.equal(model.calls.length, 2);
  });
}));

test('a change and a removal on a run whose chat is deleted answer ok and make 0 model calls', on(async () => {
  const model = stub({ proposals: {}, size: 'large' });
  await atFirstStep(async ({ runId, pid, card }) => {
    assert.equal(deleteThread(card.askThreadId), true);
    await answers(await editStory(pid, { revision: 1, action: 'change', id: 'who', text: 'Only team leads' }), 200, { ok: true, revision: 2, version: 2 });
    await answers(await editStory(pid, { revision: 2, action: 'remove', id: 'who' }), 200, { ok: true, revision: 3, version: 3 });
    await sleep(100);
    assert.equal(model.calls.length, 1, 'the read only: nothing is quoted');
    assert.equal(Object.hasOwn(runs.get(runId).pendingQuestion.care, 'sizing'), false);
    assert.equal(statsOfRun(runId).story.size, 'medium');
  });
}));

test('R-qa-4: a removal reads "· 1 open" after a reload; a Fill in again that fills one of two open parts leaves "· 1 open"', on(async () => {
  const model = stub();
  await atFirstStep(async ({ runId, pid, story }) => {
    // Fill the part the read left open first, so the removal below is the only open one.
    model.fill = { proposals: { limits: 'Open reviews only' } };
    await answers(await editStory(pid, { revision: 1, action: 'fill' }), 200, { ok: true, revision: 2, filled: 1 });
    await answers(await editStory(pid, { revision: 2, action: 'remove', id: 'who' }), 200, { ok: true, revision: 3, version: 3 });
    assert.ok(storyHead(story()).endsWith('· 1 open'), storyHead(story()));
    const row = (await hello()).runs.find((x) => x.runId === runId);
    assert.deepEqual(row.pendingQuestion.care.story, story(), 'a reload and a second tab read the new story');
    await answers(await editStory(pid, { revision: 3, action: 'remove', id: 'limits' }), 200, { ok: true, revision: 4, version: 4 });
    assert.ok(storyHead(story()).endsWith('· 2 open'), storyHead(story()));
    model.fill = FILL_ONE;
    await answers(await editStory(pid, { revision: 4, action: 'fill' }), 200, { ok: true, revision: 5, filled: 1 });
    assert.ok(storyHead(story()).endsWith('· 1 open'), storyHead(story()));
    assert.deepEqual(story().removed.map((p) => p.id), ['limits']);
    const asked = model.calls.at(-1).prompt;
    assert.ok(asked.includes(quotePromptText(BODY_LINES)), 'the sent message, lead and role line stripped, quoted as data');
    assert.doesNotMatch(JSON.stringify(await hello()), /zephyrquill/i, 'the message is not kept on the run');
  });
}));

/** A fill that called and wrote nothing: shape_stats and the open step's body are what they were, on the frame that
 *  ends "sizing" (the second of the revision, after the sizing frame). */
async function keepsStory(runId, act) {
  const stats = statsOfRun(runId);
  const care = structuredClone(runs.get(runId).pendingQuestion.care);
  const out = await act();
  assert.deepEqual(statsOfRun(runId), stats, 'shape_stats');
  assert.deepEqual(runs.get(runId).pendingQuestion.care, care, 'the open step, no longer sizing');
  assert.equal(runs.get(runId).pendingQuestion.version, '1.2');
  return out;
}

test('a Fill in again that fills nothing answers filled 0 and keeps the revision', on(async () => {
  const model = stub({ proposals: {} });
  await atFirstStep(async ({ runId, pid }) => {
    await keepsStory(runId, async () => answers(await editStory(pid, { revision: 1, action: 'fill' }), 200, { ok: true, filled: 0 }));
    assert.equal(model.calls.length, 2);
  });
}));

test('R-sec-2: Fill in again works with the switch off, with exactly 1 call', on(async () => {
  const model = stub({ proposals: { limits: 'Open reviews only' } });
  try {
    await atFirstStep(async ({ pid }) => {
      assert.equal((await send('PUT', '/api/shape/guide/prefs', { on: false })).status, 200);
      await answers(await editStory(pid, { revision: 1, action: 'fill' }), 200, { ok: true, revision: 2, filled: 1 });
      assert.equal(model.calls.length, 2);
    });
  } finally { assert.equal((await send('PUT', '/api/shape/guide/prefs', { on: true })).status, 200); }
}));

test('R-sec-2 (example) / R-qa-5: a message sent with the switch off makes no Refiner call, and its run has no story to fill', on(async () => {
  const model = stub();
  assert.equal((await send('PUT', '/api/shape/guide/prefs', { on: false })).status, 200);
  try {
    await atFirstStep(async ({ runId, pid }) => {
      for (const body of [{ action: 'fill' }, { action: 'remove', id: 'who' }, { action: 'change', id: 'who', text: 'x' }]) {
        await changesNothing(runId, async () => refusal(await editStory(pid, { revision: 1, ...body }), ...NOT_OPEN));
      }
      assert.equal(model.calls.length, 0, '0 calls for a message sent with the switch off');
      assert.equal(Object.hasOwn(statsOfRun(runId), 'story'), false);
    });
  } finally { assert.equal((await send('PUT', '/api/shape/guide/prefs', { on: true })).status, 200); }
}));

test('R-qa-13: a stale revision answers 409 STORY_STALE and the story stays at revision 1 with the same parts', on(async () => {
  const model = stub();
  await atFirstStep(async ({ runId, pid, story }) => {
    const was = structuredClone(story());
    for (const body of [{ action: 'remove', id: 'who' }, { action: 'change', id: 'who', text: 'x' }, { action: 'fill' }]) {
      await changesNothing(runId, async () => refusal(await editStory(pid, { revision: 2, ...body }), ...STALE));
    }
    assert.equal(story().revision, 1);
    assert.deepEqual(story(), was);
    assert.equal(model.calls.length, 1, 'a stale Fill in again calls nothing');
  });
}));

test('a bad body or id answers 400 BAD_STORY_EDIT and the story is unchanged', on(async () => {
  const model = stub();
  await atFirstStep(async ({ runId, pid }) => {
    for (const body of [
      {}, { action: 'remove', id: 'who' }, { revision: 0, action: 'remove', id: 'who' }, { revision: 1.5, action: 'remove', id: 'who' },
      { revision: '1', action: 'remove', id: 'who' }, { revision: 1, action: 'drop', id: 'who' }, { revision: 1, action: 'remove' },
      { revision: 1, action: 'remove', id: 'nope' }, { revision: 1, action: 'remove', id: 'limits' },
      { revision: 1, action: 'change', id: 'who' }, { revision: 1, action: 'change', id: 'who', text: 7 },
      { revision: 1, action: 'change', id: 'who', text: '   ' },
    ]) {
      await changesNothing(runId, async () => refusal(await editStory(pid, body), ...BAD));
    }
    assert.equal(model.calls.length, 1);
  });
}));

test('an unknown pipeline, and a run whose first step is gone, answer 409 STORY_NOT_OPEN', on(async () => {
  stub();
  let ended = null;
  await atFirstStep(async ({ pid }) => { ended = pid; });
  for (const pid of [ended, '0badf00d']) await refusal(await editStory(pid, { revision: 1, action: 'remove', id: 'who' }), ...NOT_OPEN);
}));

test('a refused Refiner call answers 409 STORY_FILL_REFUSED with its reason and changes nothing', on(async () => {
  stub();
  await atFirstStep(async ({ runId, pid }) => {
    const none = stub(FILL_ONE, { pickModel: () => ({ model: null }) });
    const out = await keepsStory(runId, async () => refusal(await editStory(pid, { revision: 1, action: 'fill' }),
      409, 'STORY_FILL_REFUSED', 'Refiner could not fill it in · try again.'));
    assert.equal(out.reason ?? out.error.reason, 'no model');
    assert.equal(none.calls.length, 0);
  });
}));

test('R-qa-13: on a shared deployment only the starter may edit: another person gets 403 and changes nothing', on(() => shared(async () => {
  const ana = 'ana@example.com';
  const bob = 'bob@example.com';
  const model = stub({ proposals: { limits: 'Open reviews only' } });
  await atFirstStep(async ({ runId, pid }) => {
    for (const body of [{ action: 'remove', id: 'who' }, { action: 'change', id: 'who', text: 'x' }, { action: 'fill' }]) {
      await changesNothing(runId, async () => refusal(await editStory(pid, { revision: 1, ...body }, bob), ...NOT_YOURS));
    }
    assert.equal(model.calls.length, 1, 'no call for another person');
    await answers(await editStory(pid, { revision: 1, action: 'fill' }, 'Ana@Example.com'), 200, { ok: true, revision: 2, filled: 1 });
    await answers(await editStory(pid, { revision: 2, action: 'remove', id: 'who' }, ana), 200, { ok: true, revision: 3, version: 3 });
  }, { who: ana });
})));

test('R-qa-13: on a shared deployment a run with no starter refuses an edit with 403', on(() => shared(async () => {
  stub();
  const ana = 'ana@example.com';
  await atFirstStep(async ({ runId, pid, entry }) => {
    entry.orch.opts.startedBy = null;
    await changesNothing(runId, async () => refusal(await editStory(pid, { revision: 1, action: 'remove', id: 'who' }, ana), ...NOT_YOURS));
  }, { who: ana });
})));

test('Fill in again on a deleted chat answers 409 STORY_SOURCE_GONE, quoting no other run that shares the id\'s first 8 characters', on(async () => {
  const model = stub();
  await atFirstStep(async ({ runId, pid, entry, card }) => {
    assert.equal(deleteThread(card.askThreadId), true);
    // Another run's link whose pipeline id starts with the same 8 characters.
    const other = createThread({ title: 'other' });
    appendMessage(other.id, { role: 'user', text: sentText('Marmotother message of another run') });
    appendMessage(other.id, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: 'card_5eff0001', state: 'tracked', card: {} }] });
    for (const [i, id] of [...new Set([pid, entry.orch.pipeline.id])].entries()) {
      linkRun(other.id, { runId: `other-run-${i}`, cardId: 'card_5eff0001', pipelineId: `${id.slice(0, 8)}-ffff-other` });
    }
    await changesNothing(runId, async () => refusal(await editStory(pid, { revision: 1, action: 'fill' }), ...SOURCE_GONE));
    assert.equal(model.calls.length, 1, 'nothing is quoted: no call');
  });
}));

test('a newer link of the run with no card does not hide the message the story was read from', on(async () => {
  const model = stub({ proposals: { limits: 'Open reviews only' } });
  await atFirstStep(async ({ pid, card }) => {
    const [link] = listRunLinks(card.askThreadId);
    assert.ok(link?.pipelineId, 'the start linked the run to its card');
    const later = createThread({ title: 'later' });
    await sleep(5);
    linkRun(later.id, { runId: 'later-run', pipelineId: link.pipelineId });
    await answers(await editStory(pid, { revision: 1, action: 'fill' }), 200, { ok: true, revision: 2, filled: 1 });
    assert.ok(model.calls[1].prompt.includes(quotePromptText(BODY_LINES)));
  });
}));

test('a throwing edit answers 500 STORY_EDIT_FAILED and the server keeps answering', on(async () => {
  stub();
  await atFirstStep(async ({ pid, entry }) => {
    const orch = entry.orch;
    orch.applyStoryEdit = async () => { throw new Error('disk gone'); };
    try {
      await refusal(await editStory(pid, { revision: 1, action: 'remove', id: 'who' }), 500, 'STORY_EDIT_FAILED', 'That did not work. Try again.');
    } finally { delete orch.applyStoryEdit; }
    await answers(await editStory(pid, { revision: 1, action: 'remove', id: 'who' }), 200, { ok: true, revision: 2, version: 2 });
  });
}));

// ── Start with a changed field open: the reply names the version that one press may answer the first step with ────────
/** Start requirements as a client posts it: the first step answered with the frame `version`. */
const startStep = (runId, version) => send('POST', '/api/answer', { runId, id: 'care-1', payload: { care: { position: 'lean', version } } });
async function until(pred, what, ms = 10000) {
  const t0 = Date.now();
  while (!pred() && Date.now() - t0 < ms) await sleep(25);
  assert.ok(pred(), what);
}
/** A Fill in again that brings only a size: the open step is then the size frame "1.2". */
async function sizedStep(model, runId, pid) {
  model.fill = { proposals: {}, size: 'large' };
  await answers(await editStory(pid, { revision: 1, action: 'fill' }), 200, { ok: true, filled: 0 });
  await untilVersion(runId, '1.2');
}

test('R-po-5: a change with seen at the open frame answers version 2; POST /api/answer with that version is accepted on the first press and the stored story is revision 2', on(async () => {
  const model = stub();
  await atFirstStep(async ({ runId, pid }) => {
    await sizedStep(model, runId, pid);
    let release;
    model.hold = new Promise((r) => { release = r; });   // the change's re-size stays in flight until Start is accepted
    model.fill = { proposals: {}, size: 'small' };
    try {
      await answers(await editStory(pid, { revision: 1, action: 'change', id: 'who', text: 'Only team leads', seen: '1.2' }),
        200, { ok: true, revision: 2, version: 2 });
      await until(() => model.calls.length === 3, 'the change\'s re-size is in flight');
      await answers(await startStep(runId, 2), 200, { ok: true });
      assert.notEqual(runs.get(runId).pendingQuestion?.id, 'care-1', 'the first step is answered');
      await until(() => !!statsOfRun(runId).care, 'the Effort is saved');
    } finally { release(); }
    await sleep(100);
    const { story } = statsOfRun(runId);
    assert.equal(story.revision, 2);
    assert.deepEqual(story.parts.map((p) => [p.id, p.text, p.by]), [['who', 'Only team leads', 'person']]);
    assert.equal(story.size, 'large', 'the size the card showed: the held call writes nothing');
  });
}));

test('R-po-5: a change with seen before a size frame answers no version and still applies the change', on(async () => {
  const model = stub();
  await atFirstStep(async ({ runId, pid, story }) => {
    await sizedStep(model, runId, pid);
    let release;
    model.hold = new Promise((r) => { release = r; });
    try {
      await answers(await editStory(pid, { revision: 1, action: 'change', id: 'who', text: 'Only team leads', seen: '1.1' }),
        200, { ok: true, revision: 2 });
      assert.deepEqual(story().parts.map((p) => [p.id, p.text, p.by]), [['who', 'Only team leads', 'person']]);
      // Start then carries the card's own version and is refused in size words; the change stays saved.
      const refused = await startStep(runId, '1.1');
      assert.equal(refused.status, 422);
      assert.equal((await refused.json()).errors[0]?.message, 'Refiner sized the feature again. Check the new size, then start.');
      assert.equal(runs.get(runId).pendingQuestion.id, 'care-1', 'the step stays open');
      assert.equal(statsOfRun(runId).story.revision, 2);
      // A card that saw the size is given its start version.
      await answers(await editStory(pid, { revision: 2, action: 'change', id: 'who', text: 'Only finance', seen: 2 }),
        200, { ok: true, revision: 3, version: 3 });
    } finally { release(); }
  });
}));

test('R-po-5: a seen of \'x\' or -1 is ignored: the change applies and answers ok', on(async () => {
  stub();
  await atFirstStep(async ({ pid, story }) => {
    let revision = 1;
    // Dropped, so it counts as none sent: with no size frame yet the reply still names the start version.
    for (const seen of ['x', -1, 1.5, '2', {}, null]) {
      const text = `Only team leads, edit ${revision}`;
      await answers(await editStory(pid, { revision, action: 'change', id: 'who', text, seen }),
        200, { ok: true, revision: revision + 1, version: revision + 1 });
      revision += 1;
      assert.equal(story().parts.find((p) => p.id === 'who').text, text);
    }
  });
}));
