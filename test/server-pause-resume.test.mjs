import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { addProject } from '../src/core/projects.mjs';
import { RunHarness } from '../src/core/run-harness.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { graphResumePoint } from './helpers/graph-templates.mjs';
import { stopAndSettle } from './helpers/stop-and-settle.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let homeDir, srv, base, prevHome, doneId, pausedNoWtId, app, runs, _testing;
let resumableId, liveWt;



before(async () => {
  homeDir = tmpDir('worca-cc-pauseapi-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  _resetForTests();

  const projA = tmpDir('worca-cc-pauseapi-projA-');
  ({ id: doneId } = await seedPipeline(projA, { title: 'done run', status: 'done' }));

  const projB = tmpDir('worca-cc-pauseapi-projB-');
  const goneWt = tmpDir('worca-cc-pauseapi-wt-');
  await rm(goneWt, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  ({ id: pausedNoWtId } = await seedPipeline(projB, {
    title: 'paused run', status: 'paused',
    branch: { source: 'main', feature: 'f', worktreeDir: goneWt, reusedExisting: false },
    resumePoint: { version: 2, kind: 'boundary', stepIndex: 0, stepCycle: [], loopState: {},
      bus: null, stepModels: null, workflowId: 'wf_default', plan: null, nodes: [], gate: null,
      pipelineDir: projB, pausedAt: '2026-06-09T00:00:00Z' },
  }));

  const projC = tmpDir('worca-cc-pauseapi-projC-');
  liveWt = tmpDir('worca-cc-pauseapi-livewt-');
  await addProject({ name: 'pauseapi-projC', path: projC });
  ({ id: resumableId } = await seedPipeline(projC, {
    title: 'resumable run', status: 'paused',
    branch: { source: 'main', feature: 'f', worktreeDir: liveWt, reusedExisting: false },
    resumePoint: graphResumePoint({ pipelineDir: projC }),
  }));

  const mod = await import('../ui/server.mjs');
  ({ app, _testing: { ctx: { runs } } } = mod);
  ({ _testing } = mod);
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rm(homeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  if (liveWt) await rm(liveWt, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

function post(path, body) {
  return fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

test('POST /api/pause: unknown runId -> 400', async () => {
  const res = await post('/api/pause', { runId: 'nope' });
  assert.equal(res.status, 400);
});

const pauseEntry = (id, pauseResult) => {
  runs.set(id, { id, orch: { pause: () => pauseResult }, status: 'running', events: [], pendingQuestion: null });
  return id;
};

test('pauseRun signals CANNOT_PAUSE via err.code, not message text', async () => {
  const runId = pauseEntry('r-cannot', false);
  await assert.rejects(async () => _testing.chatActions.pause(runId), (err) => err.code === 'CANNOT_PAUSE');
});

test('POST /api/pause: a run that is not running -> 400 with code CANNOT_PAUSE and the status it has instead', async () => {
  const runId = pauseEntry('r-cannot-http', false);
  runs.get(runId).status = 'paused';
  const res = await post('/api/pause', { runId });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'cannot pause in the current state', code: 'CANNOT_PAUSE', status: 'paused' });
});

test('pauseRun happy path still marks the entry pausing and resolves the pending question', async () => {
  const okRunId = pauseEntry('r-ok', true);
  runs.get(okRunId).pendingQuestion = { id: 'q-1', kind: 'gate' };
  _testing.chatActions.pause(okRunId);
  assert.equal(runs.get(okRunId).status, 'pausing');
  assert.equal(runs.get(okRunId).pendingQuestion, null);
});

test('a run asked for by its pipeline id is the entry that works now, not an ended one before or after it', () => {
  const statuses = { 'r-ended': 'error', 'r-works': 'running', 'r-late': 'done' };
  for (const [id, status] of Object.entries(statuses)) runs.set(id, { id, orch: {}, status, pipelineId: 'pl_thrice', events: [] });
  try {
    assert.equal(_testing.liveRunEntry('pl_thrice').id, 'r-works');
  } finally { for (const id of Object.keys(statuses)) runs.delete(id); }
});

test('POST /api/resume: unknown pipelineId -> 404', async () => {
  const res = await post('/api/resume', { pipelineId: 'pl_missing' });
  assert.equal(res.status, 404);
});

test('POST /api/resume: non-paused pipeline -> 400', async () => {
  const res = await post('/api/resume', { pipelineId: doneId });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /not resumable/i);
});

test('POST /api/resume: paused row with missing worktree -> 400', async () => {
  const res = await post('/api/resume', { pipelineId: pausedNoWtId });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /worktree/i);
});

test('chat /resume works without a loopback self-fetch (direct helper call)', async () => {
  const out = await _testing.chatActions.resume(pausedNoWtId);
  assert.equal(out.ok, false);
  assert.match(out.error, /worktree missing/);
});

test('/api/resume still answers { ok, runId, pipelineId }', async () => {
  const res = await post('/api/resume', { pipelineId: resumableId, mock: true });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.ok(body.runId);
  assert.equal(body.pipelineId, resumableId);
});

test('resumeRun re-attaches the Ask follower of a linked paused run: link moves to the new runId and reaches a terminal status', async () => {
  const { createThread, linkRun, listRunLinks, listMessages, appendMessage, findCard } = await import('../src/core/ask/store.mjs');
  const projD = tmpDir('worca-cc-pauseapi-projD-');
  const wtD = tmpDir('worca-cc-pauseapi-livewtD-');
  await addProject({ name: 'pauseapi-projD', path: projD });
  const { id } = await seedPipeline(projD, {
    title: 'linked paused run', status: 'paused',
    branch: { source: 'main', feature: 'f', worktreeDir: wtD, reusedExisting: false },
    resumePoint: graphResumePoint({ pipelineDir: projD }),
  });
  const t = createThread();
  appendMessage(t.id, { role: 'assistant', blocks: [{ kind: 'card', id: 'card_resumed', state: 'started', runId: 'dead-lineage-uuid', card: { title: 'linked paused run' } }] });
  linkRun(t.id, { runId: 'dead-lineage-uuid', cardId: 'card_resumed', pipelineId: id, status: 'paused' });

  const out = await _testing.resumeRun(id, { mock: true });
  assert.equal(out.ok, true);
  const links = listRunLinks(t.id);
  assert.equal(links.length, 1, 'one link row, taken over — not duplicated');
  assert.equal(links[0].runId, out.runId, 'the link follows the resumed run');
  const card = findCard(t.id, 'card_resumed').block;
  assert.equal(card.state, 'started');
  assert.equal(card.runId, out.runId, 'the card follows the resumed run too');
  assert.ok(listMessages(t.id).some((m) => /Run resumed/.test(m.text)), 'the thread hears about the resume');

  const t0 = Date.now();
  let last = null;
  const notified = () => listMessages(t.id).some((m) => /Run finished|Run failed/.test(m.text));
  while (Date.now() - t0 < 15000) {
    const st = listRunLinks(t.id)[0].status;
    // Why: The link turns terminal before the finish notice is posted: without notified() this test flakes.
    if (/^(done|error|stopped)$/.test(st) && notified()) break;
    const pq = runs.get(out.runId)?.pendingQuestion;
    if (pq && pq !== last) {
      last = pq;
      const payload = (pq.kind === 'clarify' || pq.kind === 'questions')
        ? { answers: (pq.questions || []).map((q) => ({ id: q.id, choice: (q.options || []).find((o) => o && o.trim()) || 'auto' })) }
        : { decision: 'continue' };
      await post('/api/answer', { runId: out.runId, id: pq.id, payload });
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  const final = listRunLinks(t.id)[0];
  assert.match(final.status, /^(done|error|stopped)$/, `follower reported a terminal status, got ${final.status}`);
  assert.ok(listMessages(t.id).some((m) => /Run finished|Run failed/.test(m.text)), 'terminal notice posted by the re-attached follower');
  await rm(wtD, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

test('resumeRun: a resumed run that fails leaves its applied Changes card applied', async () => {
  const { appendMessage, createThread, findCard, linkRun, listMessages } = await import('../src/core/ask/store.mjs');
  const projCard = tmpDir('worca-cc-pauseapi-projCard-');
  const wtCard = tmpDir('worca-cc-pauseapi-livewtCard-');
  await addProject({ name: 'pauseapi-projCard', path: projCard });
  const { id } = await seedPipeline(projCard, {
    title: 'follow-up run', status: 'paused',
    branch: { source: 'main', feature: 'f', worktreeDir: wtCard, reusedExisting: false },
    resumePoint: graphResumePoint({ pipelineDir: projCard }),
  });
  const t = createThread();
  const cardId = 'card_0000c4a1';
  appendMessage(t.id, { role: 'assistant', text: '', status: 'done', blocks: [{ kind: 'card', id: cardId, state: 'applied',
    card: { type: 'changes', text: 'smaller legend', landing: { kind: 'follow-up', title: 'Changes to Invites · from main', start: 'Start', target: {} },
      run: { prompt: 'smaller legend', projectDir: projCard }, featureId: null, pipelineId: 'aaaa0001', result: { runId: 'dead-lineage-uuid-card', verb: 'start', where: null } } }] });
  linkRun(t.id, { runId: 'dead-lineage-uuid-card', cardId, pipelineId: id, status: 'paused', origin: 'card' });

  const wake = await import('../ui/server/run-events.mjs');
  const prevStart = wake._testing.start;
  const woke = [];
  wake._testing.start = async (o) => { woke.push({ threadId: o.threadId, notice: o.synthetic?.notice }); return { ok: true, assistantMessageId: null, job: null }; };
  let runId = null;
  try {
    const out = await _testing.resumeRun(id, { mock: true });
    runId = out.runId || null;
    assert.equal(out.ok, true);
    runs.get(out.runId).orch.emit('error', { message: 'boom' });
    const failedWakes = () => woke.filter((w) => w.threadId === t.id && / failed$/.test(w.notice || ''));
    // Why: The wake reads start late: put back too early, start is the real one and runs a real claude turn.
    for (let i = 0; i < 200 && !failedWakes().length; i++) await new Promise((r) => setTimeout(r, 25));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(failedWakes().length, 1, 'the failure wakes the chat once');
    assert.ok(listMessages(t.id).some((m) => /Run failed: boom/.test(m.text)), 'the resumed run is followed: the thread hears the failure');
    assert.equal(findCard(t.id, cardId).block.state, 'applied', 'the card stays applied when its resumed run fails');
  } finally {
    for (const f of [...(_testing.askFollowers.get(t.id) || [])]) f.detach();
    if (runId) await stopAndSettle(runs, (e) => e.id === runId);
    wake._testing.start = prevStart;
  }
  await rm(wtCard, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

test('POST /api/resume: a v1 resume point is refused with 409 ENGINE_RETIRED', async () => {
  const projE = tmpDir('worca-cc-pauseapi-projE-');
  const { id } = await seedPipeline(projE, {
    title: 'v1 point', status: 'paused',
    resumePoint: { version: 1, kind: 'boundary', pipelineDir: projE },
  });
  const res = await post('/api/resume', { pipelineId: id });
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.code, 'ENGINE_RETIRED');
  assert.equal(body.error, 'paused on the v1 engine before the graph rework, so it is not resumable');
  assert.equal(getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(id).status, 'paused',
    'refusing does not mutate the run');
});

const until = async (fn, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return v; await new Promise((r) => setTimeout(r, 25)); }
};
test('POST /api/resume confirmModel: 409 when nothing waits, 400 on a mismatch or with a model; each refusal leaves resume_point byte-equal', async () => {
  const projF = tmpDir('worca-cc-pauseapi-projF-');
  const wt = tmpDir('worca-cc-pauseapi-wtF-');
  await addProject({ name: 'pauseapi-projF', path: projF });
  const FABLE = 'claude-fable-5-2';
  const { id } = await seedPipeline(projF, {
    title: 'confirm run', status: 'paused',
    branch: { source: 'main', feature: 'f', worktreeDir: wt, reusedExisting: false },
    resumePoint: { ...graphResumePoint({ pipelineDir: projF }), pauseReason: 'model_confirm', pauseDetail: `Paused before Plan: it would run on ${FABLE}, a premium model nobody chose.`,
      modelConfirm: { nodeId: 'n_plan', stepKey: 'e1', model: FABLE, requested: FABLE, at: 'pre' } },
  });
  const rpOf = (pid) => getDb().prepare('SELECT resume_point FROM pipelines WHERE id = ?').get(pid).resume_point;
  const before = rpOf(id);
  const mismatch = await post('/api/resume', { pipelineId: id, confirmModel: 'claude-fable-5-1', mock: true });
  assert.equal(mismatch.status, 400);
  assert.deepEqual(await mismatch.json(), { code: 'confirm-mismatch', error: `The run is waiting to confirm ${FABLE}, not claude-fable-5-1.` });
  const both = await post('/api/resume', { pipelineId: id, confirmModel: FABLE, model: 'claude-opus-5-5', mock: true });
  assert.equal(both.status, 400);
  assert.equal((await both.json()).code, 'confirm-and-switch');
  const waiting = await freshResumable('confirm');
  const notPending = await post('/api/resume', { pipelineId: waiting.id ?? waiting, confirmModel: FABLE, mock: true });
  assert.equal(notPending.status, 409);
  assert.deepEqual(await notPending.json(), { code: 'confirm-not-pending', error: 'This run is not waiting for a model confirmation.' });
  const { id: ended } = await seedPipeline(projF, { title: 'ended run', status: 'done', branch: { source: 'main', feature: 'g' } });
  const said = await Promise.all([{ confirmModel: FABLE }, {}].map(async (extra) => {
    const r = await post('/api/resume', { pipelineId: ended, mock: true, ...extra });
    return [r.status, await r.json()];
  }));
  assert.deepEqual(said, Array(2).fill([400, { error: 'pipeline is "done", not resumable' }]));
  assert.equal(rpOf(id), before, 'a refused confirm changes nothing');
  assert.equal(getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(id).status, 'paused');

  const ok = await post('/api/resume', { pipelineId: id, confirmModel: FABLE, mock: true });
  assert.equal(ok.status, 200, await ok.clone().text());
  const line = await until(() => getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ?').all(id)
    .map((r) => r.text).find((t) => t.startsWith('Pipeline **resumed**: continued on Fable 5.2 (premium)')));
  assert.ok(line, 'the confirmation is audited: ' + JSON.stringify(getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ?').all(id)));
  await rm(wt, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

async function freshResumable(tag) {
  const proj = tmpDir(`worca-cc-pauseapi-${tag}-`);
  const wt = tmpDir(`worca-cc-pauseapi-${tag}wt-`);
  await addProject({ name: `pauseapi-${tag}`, path: proj });
  const { id } = await seedPipeline(proj, {
    title: `${tag} run`, status: 'paused',
    branch: { source: 'main', feature: 'f', worktreeDir: wt, reusedExisting: false },
    resumePoint: graphResumePoint({ pipelineDir: proj }),
  });
  return { id, wt };
}
function fakeSocket() {
  const got = [];
  const ws = { OPEN: 1, readyState: 1, send: (t) => got.push(JSON.parse(t)) };
  _testing.sockets.add(ws);
  return { got, close: () => _testing.sockets.delete(ws) };
}
const entriesOf = (id) => [...runs.values()].filter((e) => e.pipelineId === id);

async function pausedRun(name, resumePoint = {}) {
  const [proj, worktreeDir] = [tmpDir(`worca-cc-pauseapi-${name}-`), tmpDir(`worca-cc-pauseapi-${name}-wt-`)];
  await addProject({ name: `pauseapi-${name}`, path: proj });
  return (await seedPipeline(proj, { title: name, status: 'paused', branch: { source: 'main', feature: 'f', worktreeDir, reusedExisting: false },
    resumePoint: graphResumePoint({ pipelineDir: proj, ...resumePoint }) })).id;
}
const settle = (id) => stopAndSettle(runs, (e) => e.pipelineId === id);

test('a paused run resumes although its workflow is gone since: it goes on with what it saved', async () => {
  const id = await pausedRun('gone-workflow', { workflowId: 'wf_deleted' });
  assert.equal((await _testing.resumeRun(id, { mock: true })).ok, true);
  await settle(id);
});

test('the resume of a paused automatic re-scan is an automatic re-scan too', async () => {
  const id = await pausedRun('rescan');
  runs.set('rescan-paused', { id: 'rescan-paused', kind: 'workspace-run', orch: {}, status: 'paused', autoRescan: true, pipelineId: id, events: [], settled: true });
  const { runId } = await _testing.resumeRun(id, { mock: true });
  assert.deepEqual([runs.has('rescan-paused'), runs.get(runId).autoRescan], [false, true]);
  await settle(id);
});

test('a chat that cannot be written does not keep a resumed run from its launch', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { createThread, linkRun } = await import('../src/core/ask/store.mjs');
  const id = await pausedRun('chat-full');
  linkRun(createThread().id, { runId: 'chat-full-old', pipelineId: id, status: 'paused' });
  getDb().exec("CREATE TEMP TRIGGER chat_full BEFORE INSERT ON ask_messages BEGIN SELECT RAISE(ABORT, 'the disk is full'); END");
  try {
    const { runId } = await _testing.resumeRun(id, { mock: true });
    assert.ok(runs.get(runId).launch, 'the run is launched');
  } finally {
    getDb().exec('DROP TRIGGER chat_full');
    await settle(id);
  }
});

test('two concurrent resumes of one paused run: one registers, the other is refused as already live and leaves no entry', async () => {
  const { id, wt } = await freshResumable('dbl');
  const sock = fakeSocket();
  try {
    const res = await Promise.allSettled([_testing.resumeRun(id, { mock: true }), _testing.resumeRun(id, { mock: true })]);
    assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
    const lost = res.find((r) => r.status === 'rejected').reason;
    assert.equal(lost.status, 400);
    assert.equal(lost.body.error, 'pipeline is already live');
    assert.equal(entriesOf(id).length, 1);
    const winner = res.find((r) => r.status === 'fulfilled').value;
    assert.equal(sock.got.filter((f) => f.type === 'run-created' && f.runId === winner.runId).length, 1);
    assert.ok(!sock.got.some((f) => f.type === 'error' && f.runId === winner.runId));
  } finally {
    sock.close();
    await rm(wt, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('a resume takes the run in one go: whoever comes next after its last check finds the run live', async (t) => {
  const id = await pausedRun('one-go');
  let found = null;
  const { execEnvStartRefusal } = RunHarness.prototype;
  t.mock.method(RunHarness.prototype, 'execEnvStartRefusal', function (...args) {
    queueMicrotask(() => { found ??= _testing.liveRunEntry(id)?.id ?? 'nobody'; });
    return execEnvStartRefusal.apply(this, args);
  });
  const { runId } = await _testing.resumeRun(id, { mock: true });
  assert.equal(found, runId);
  await settle(id);
});

test('a run archived while its resume is checked is not resumed: 409, and no entry', async () => {
  const { id, wt } = await freshResumable('arch');
  try {
    const resume = _testing.resumeRun(id, { mock: true });
    getDb().prepare('UPDATE pipelines SET archived_at = ? WHERE id = ?').run(new Date().toISOString(), id);
    await assert.rejects(resume, (e) => e.status === 409 && e.body.error === 'pipeline is archived');
    assert.equal(entriesOf(id).length, 0);
    assert.equal(getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(id).status, 'paused');
  } finally { await rm(wt, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('a resume that loses the claim to another resumer is dropped quietly: no entry, no error frame, the winner\'s entry unchanged', async () => {
  const { claimForResume } = await import('../src/core/artifacts.mjs');
  const { id, wt } = await freshResumable('lost');
  const sock = fakeSocket();
  const origSet = runs.set.bind(runs);
  let loser = null;
  runs.set = (k, v) => {
    if (v && v.pipelineId === id && !loser && k !== 'winner-run') {
      loser = v;
      const hook = v.orch._engineRehydrate.bind(v.orch);
      let first = true;
      v.orch._engineRehydrate = (...a) => {
        if (first) {
          first = false;
          origSet('winner-run', { id: 'winner-run', pipelineId: id, status: 'running', kind: 'run', events: [] });
          claimForResume(id, { pid: 4242, host: 'winner-host' });
        }
        return hook(...a);
      };
    }
    return origSet(k, v);
  };
  try {
    await _testing.resumeRun(id, { mock: true });
    assert.ok(loser, 'the loser registered');
    await loser.launch;
    assert.equal(runs.has(loser.id), false);
    assert.ok(!sock.got.some((f) => f.type === 'error' && f.runId === loser.id), 'no error frame');
    assert.ok(sock.got.some((f) => f.type === 'pipelines-changed' && JSON.stringify(f.withdrawnRunIds) === JSON.stringify([loser.id])));
    const w = runs.get('winner-run');
    assert.equal(w.status, 'running');
    assert.deepEqual(w.events, []);
    const row = getDb().prepare('SELECT status, owner_pid FROM pipelines WHERE id = ?').get(id);
    assert.equal(row.status, 'running');
    assert.equal(row.owner_pid, 4242);
  } finally {
    runs.set = origSet;
    runs.delete('winner-run');
    sock.close();
    await rm(wt, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
