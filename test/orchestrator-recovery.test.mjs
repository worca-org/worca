import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { hostname } from 'node:os';
import { execSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readPipelineForResume, reconcileStaleRunning } from '../src/core/artifacts.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { getDb } from '../src/core/db.mjs';
import { checkRows } from './helpers/rows.mjs';
import { limitResetAt } from '../src/core/recoverable-error.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
process.env.WORCA_RECOVERY_BACKOFF_MS = '0';
// Why: With WORCA_MAX_PARALLEL=1 in the shell the graph branches run one by one, and a test here fails.
process.env.WORCA_MAX_PARALLEL = '4';

function gitDir() {
  const dir = tmpDir('worca-cc-recovery-');
  execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: dir });
  return dir;
}

const AUTH_ERR = () => new Error('claude exited with code 1: Failed to authenticate. API Error: 401 Invalid authentication credentials');
const NET_ERR = () => new Error('request to https://api.anthropic.com failed, reason: ECONNRESET');
const LIMIT_ERR = () => new Error("claude exited with code 1: You've hit your session limit · resets 6pm (Europe/Sofia)");
const QUOTA_ERR = () => new Error('claude exited with code 1: Your credit balance is too low to access the Anthropic API');
const okVerifier = async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' });

function authOnceProducer() {
  let thrown = false;
  return async () => {
    if (!thrown) { thrown = true; throw AUTH_ERR(); }
    return { status: 'ok', summary: 'done' };
  };
}

function answerOnceTheEventIsOver(getOrch, recoveryDecision) {
  return ({ id, kind, questions }) => {
    queueMicrotask(() => {
      const orch = getOrch();
      if (kind === 'clarify') {
        orch.answer(id, { answers: (questions || []).map((q) => ({ id: q.id, choice: (q.options || ['auto'])[0] })) });
      } else if (kind === 'recovery') {
        orch.answer(id, { decision: recoveryDecision });
      } else {
        orch.answer(id, { decision: 'continue' });
      }
    });
  };
}

test('interactive: recoverable error -> Retry re-runs the node, run completes', async () => {
  const dir = gitDir();
  let orch;
  orch = createOrchestrator({
    projectDir: dir, prompt: 'demo', auto: false, claude: { mock: true },
    runners: { producer: authOnceProducer(), verifier: okVerifier },
  });
  orch.on('question', answerOnceTheEventIsOver(() => orch, 'retry'));
  const res = await orch.run();
  assert.equal(res.status, 'done');
});

test('auto: bounded retry then PAUSE when a transient error never clears', async () => {
  const dir = gitDir();
  let calls = 0;
  const alwaysNet = async () => { calls++; throw NET_ERR(); };
  const orch = createOrchestrator({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    runners: { producer: alwaysNet, verifier: okVerifier },
  });
  const res = await orch.run();
  assert.equal(res.status, 'paused');
  assert.equal(res.reason, 'recoverable');
  assert.equal(calls, 4);
});

test('auto: auth and quota errors pause immediately, after one call', async () => {
  await checkRows([
    { name: 'auto: auth error pauses immediately — a 7s backoff cannot re-login', run: async () => {
      const dir = gitDir();
      let calls = 0;
      const alwaysAuth = async () => { calls++; throw AUTH_ERR(); };
      const orch = createOrchestrator({
        projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
        runners: { producer: alwaysAuth, verifier: okVerifier },
      });
      const res = await orch.run();
      assert.equal(res.status, 'paused', JSON.stringify(res));
      assert.equal(res.reason, 'recoverable');
      assert.equal(calls, 1, 'auth is NOT retried — it pauses on the first hit');
    } },
    { name: 'auto: quota error pauses immediately — retrying cannot top up the balance', run: async () => {
      const dir = gitDir();
      let calls = 0;
      const alwaysQuota = async () => { calls++; throw QUOTA_ERR(); };
      const orch = createOrchestrator({
        projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
        runners: { producer: alwaysQuota, verifier: okVerifier },
      });
      const res = await orch.run();
      assert.equal(res.status, 'paused');
      assert.equal(res.reason, 'recoverable');
      assert.equal(calls, 1, 'quota is NOT retried — it pauses on the first hit');
    } },
  ]);
});

test('resume after an error-pause re-invokes the paused execution WITH its session and completes', async () => {
  const dir = gitDir();
  let boom = true;
  const seen = [];
  const mkRunners = () => ({
    producer: async (ctx) => {
      ctx.onEvent({ type: 'session', sessionId: `sess-${ctx.nodeId}` });
      seen.push({ nodeId: ctx.nodeId, resume: ctx.resumeSessionId || null });
      if (boom) { boom = false; throw new Error('claude exited with code 1: disk full'); }
      return { status: 'ok', summary: 'ok' };
    },
    verifier: okVerifier,
  });
  const orch1 = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true }, runners: mkRunners() });
  const r1 = await orch1.run();
  assert.equal(r1.status, 'paused');
  const failed = seen[0];
  const saved = readPipelineForResume(orch1.state.id);
  assert.equal(saved.steps.find((s) => s.nodeId === failed.nodeId)?.status, 'paused');

  const orch2 = createOrchestrator({ projectDir: dir, auto: true, claude: { mock: true }, runners: mkRunners(), resume: saved });
  const r2 = await orch2.resume();
  assert.equal(r2.status, 'done', JSON.stringify(r2));
  assert.ok(seen.some((s) => s.nodeId === failed.nodeId && s.resume === `sess-${failed.nodeId}`), 'the failed execution re-ran with its session re-attached');
  assert.equal(orch2.pauseReason, null); assert.equal(orch2.getState().pauseDetail, null);
  const after2 = readPipelineForResume(orch1.state.id);
  assert.equal(after2.row.status, 'done');
  assert.equal(after2.row.resume_point, null);
});

test('the user stop still ends the run STOPPED even when the child dies with a plain error', async () => {
  const dir = gitDir();
  let orch;
  orch = createOrchestrator({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    runners: {
      producer: async () => {
        orch.stop();
        await new Promise((r) => setTimeout(r, 5));
        throw new Error('claude exited with code 143');
      },
      verifier: okVerifier,
    },
  });
  const res = await orch.run();
  assert.equal(res.status, 'stopped', JSON.stringify(res));
  const row = getDb().prepare('SELECT status, resume_point FROM pipelines WHERE id = ?').get(orch.state.id);
  assert.equal(row.status, 'stopped');
  assert.equal(row.resume_point, null, 'a stopped run is never resumable');
});

test('an error-pause that lands AFTER the End card fired still PAUSES the run (D17); resume re-invokes the straggler and completes', { timeout: 60_000 }, async () => {
  const dir = gitDir();
  const wf = await writeGraphWorkflow({
    id: 'wf_straggler', name: 'Straggler',
    nodes: [
      { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
      { id: 'n_review', kind: 'agent', key: 'reviewer', x: 240, y: 0, config: {} },
      { id: 'n_side', kind: 'agent', key: 'planner', x: 240, y: 200, config: {} },
      { id: 'n_end', kind: 'end', x: 480, y: 0, config: {} },
    ],
    wires: [
      { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_review', port: 'plan' } },
      { id: 'w2', from: { node: 'n_task', port: 'task' }, to: { node: 'n_side', port: 'task' } },
      { id: 'w3', from: { node: 'n_review', port: 'pass' }, to: { node: 'n_end', port: 'result' } },
    ],
  });
  let sideCalls = 0;
  let endFired;
  const endReached = new Promise((r) => { endFired = r; });
  const mk = () => ({
    verifier: okVerifier,
    producer: async () => {
      sideCalls++;
      if (sideCalls === 1) {
        await endReached;
        await new Promise((r) => setTimeout(r, 10));
        throw new Error('claude exited with code 1: side blew up');
      }
      return { status: 'ok', summary: 'ok' };
    },
  });
  const orch1 = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true }, workflowId: wf.id, runners: mk() });
  orch1.on('exec', (p) => { if (p.nodeId === 'n_end' && p.status === 'done') endFired(); });
  const r1 = await orch1.run();
  assert.equal(r1.status, 'paused', JSON.stringify(r1));
  assert.equal(r1.reason, 'error');
  assert.equal(sideCalls, 1, 'the straggler DID run (both branches fire together: defaultMaxParallel is 4)');
  const saved = readPipelineForResume(orch1.state.id);
  assert.equal(saved.row.status, 'paused');
  assert.ok(saved.resumePoint.snapshot?.ended, 'the frozen point already carries End');
  assert.equal(saved.resumePoint.snapshot.execs.find((e) => e.executionId === 'x:n_side:1')?.status, 'start',
    'the straggler is NON-terminal in the frozen point (onSnapshot froze when pause() ran)');

  const orch2 = createOrchestrator({ projectDir: dir, auto: true, claude: { mock: true }, runners: mk(), resume: saved });
  const r2 = await orch2.resume();
  assert.equal(r2.status, 'done', JSON.stringify(r2));
  assert.equal(sideCalls, 2, 'reattach re-invoked the straggler; nothing else re-ran');
  assert.equal(orch2.getState().endReached, true);
  assert.equal(readPipelineForResume(orch1.state.id).row.status, 'done');
});

async function limitPausedPoint(dir, err = LIMIT_ERR) {
  const orch = createOrchestrator({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    runners: { producer: async () => { throw err(); }, verifier: okVerifier },
  });
  const res = await orch.run();
  assert.equal(res.status, 'paused', JSON.stringify(res));
  return { orch, res };
}

test('auto: a session-limit pause carries the parsed reset time (done payload + resume point)', async () => {
  const dir = gitDir();
  const expected = new Date(limitResetAt(LIMIT_ERR())).toISOString();
  const { orch, res } = await limitPausedPoint(dir);
  assert.equal(res.reason, 'usage_limit');
  assert.equal(res.limitResetAt, expected);
  assert.equal(orch.getState().limitResetAt, expected);
  assert.equal(readPipelineForResume(orch.state.id).resumePoint.limitResetAt, expected);
});

test('auto-limit-resume counter: streak continues only on an automatic resume that hits the limit again', async () => {
  const dir = gitDir();
  const { orch: orch1 } = await limitPausedPoint(dir);
  const again = async (autoLimitResume) => {
    const saved = readPipelineForResume(orch1.state.id);
    saved.resumePoint.autoLimitResumes = 1;
    const orch = createOrchestrator({
      projectDir: dir, auto: true, claude: { mock: true },
      runners: { producer: async () => { throw LIMIT_ERR(); }, verifier: okVerifier },
      resume: saved, ...(autoLimitResume ? { autoLimitResume: true } : {}),
    });
    const res = await orch.resume();
    assert.equal(res.status, 'paused', JSON.stringify(res));
    assert.equal(res.reason, 'usage_limit');
    return readPipelineForResume(orch1.state.id).resumePoint;
  };
  assert.equal((await again(true)).autoLimitResumes, 2);
  assert.equal('autoLimitResumes' in await again(false), false, 'a manual resume restarts the streak');
});

const okVerifierF5 = async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' });

test('a done row has NULL resume_point; crash -> reconcile -> resume continues from saved boundary to done', async () => {
  const dir = gitDir();
  const orch = createOrchestrator({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    runners: { producer: okVerifierF5, verifier: okVerifierF5 },
  });
  const res = await orch.run();
  assert.equal(res.status, 'done');
  await checkRows([
    { name: 'done row has NULL resume_point (incremental writes cleared by done arm)', run: () => {
      const saved = readPipelineForResume(orch.state.id);
      assert.equal(saved.resumePoint, null, 'done row must have NULL resume_point');
    } },
    { name: 'crash -> reconcile -> resume continues from saved boundary to done', run: async () => {
      const id = orch.state.id;
      const cols = getDb().prepare('SELECT owner_pid, owner_host, heartbeat_at FROM pipelines WHERE id = ?').get(id);
      assert.equal(cols.owner_pid, null);
      assert.equal(cols.owner_host, null);
      assert.equal(cols.heartbeat_at, null);
      const pDir = orch.state.pipelineDir;

      const point = {
        version: 2, snapshot: null, manifest: orch.getState().stepper,
        nodes: [], planVersion: 0, stepModels: null, workflowId: 'wf_default',
        checkpointRef: null, pipelineDir: pDir, pausedAt: new Date().toISOString(),
      };
      const savedRow = getDb().prepare('SELECT branch FROM pipelines WHERE id = ?').get(id);
      const branchInfo = savedRow?.branch ? JSON.parse(savedRow.branch) : null;
      if (branchInfo?.worktreeDir) mkdirSync(branchInfo.worktreeDir, { recursive: true });
      getDb().prepare(
        `UPDATE pipelines SET status='running', owner_pid=?, owner_host=?, heartbeat_at=?,
     resume_point=? WHERE id=?`,
      ).run(2 ** 31 - 1, hostname(), new Date().toISOString(), JSON.stringify(point), id);

      const rec = reconcileStaleRunning({ host: hostname() });
      assert.ok(rec.ids.includes(id), 'reaper must flip the row');
      const after = readPipelineForResume(id);
      assert.equal(after.row.status, 'interrupted');
      assert.ok(after.resumePoint, 'resume_point preserved across reclassify');
      assert.equal(after.resumePoint.version, 2);

      const orch2 = createOrchestrator({
        projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
        runners: { producer: okVerifierF5, verifier: okVerifierF5 },
        resume: after,
      });
      const res2 = await orch2.resume();
      assert.equal(res2.status, 'done');
    } },
  ]);
});

const okProducer = async () => ({ status: 'ok', summary: 'done' });
function fakeNetClock() {
  let t = Date.parse('2026-10-17T08:00:00Z');
  return { now: () => t, sleep: async (ms, signal) => { if (!signal?.aborted) t += ms; } };
}
function withNetEnv(fn) {
  return async () => {
    const keep = { a: process.env.WORCA_NETWORK_WAIT, b: process.env.WORCA_NETWORK_WAIT_MAX_MS };
    process.env.WORCA_NETWORK_WAIT = '1'; process.env.WORCA_NETWORK_WAIT_MAX_MS = '3600000';
    try { await fn(); } finally {
      for (const [k, v] of [['WORCA_NETWORK_WAIT', keep.a], ['WORCA_NETWORK_WAIT_MAX_MS', keep.b]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  };
}

test('auto + network down: waits for the endpoint, then retries and finishes — no pause', withNetEnv(async () => {
  const dir = gitDir(); let calls = 0; let up = false; let probes = 0; const byNode = new Map(); const saved = [];
  const waits = () => JSON.parse(readPipelineForResume(orch.state.id).row.resume_point).network?.waiting === true;
  const orch = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    networkClock: fakeNetClock(),
    networkProbe: async () => { probes += 1; saved.push(waits()); const r = up; if (probes >= 3) up = true; return r; },
    runners: { producer: async (ctx) => { calls++; byNode.set(ctx.nodeId, (byNode.get(ctx.nodeId) || 0) + 1); if (calls === 1) throw NET_ERR(); return okProducer(ctx); }, verifier: okVerifier } });
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.equal(Math.max(...byNode.values()), 2, 'one failure, one retry after the network came back');
  assert.deepEqual(saved.slice(1), saved.slice(1).map(() => true), 'the saved resume point says it waits, so a crash in the wait resumes');
}));
