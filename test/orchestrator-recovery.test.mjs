import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { execSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readPipelineForResume, reconcileStaleRunning } from '../src/core/artifacts.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { getDb } from '../src/core/db.mjs';
import { checkRows } from './helpers/rows.mjs';
import { NETWORK_ACTOR } from '../src/core/network-wait.mjs';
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

test('interactive: recoverable error -> Pause parks the run as paused (reason error), never error', async () => {
  const dir = gitDir();
  let orch;
  const logs = [];
  orch = createOrchestrator({
    projectDir: dir, prompt: 'demo', auto: false, claude: { mock: true },
    runners: { producer: authOnceProducer(), verifier: okVerifier },
  });
  orch.on('question', answerOnceTheEventIsOver(() => orch, 'pause'));
  orch.on('log', (l) => logs.push(l));
  const res = await orch.run();
  assert.equal(res.status, 'paused', JSON.stringify(res));
  assert.equal(res.reason, 'error');
  assert.match(res.detail, /401 Invalid authentication credentials/);
  assert.equal(orch.getState().status, 'paused');
  assert.equal(orch.getState().pauseReason, 'error', 'getState() carries the reason');
  assert.ok(logs.some((l) => l.level === 'error' && /execution failed: .*401/.test(l.text)), JSON.stringify(logs.filter((l) => l.level === 'error')));
  const row = getDb().prepare('SELECT status, resume_point, branch FROM pipelines WHERE id = ?').get(orch.state.id);
  assert.equal(row.status, 'paused');
  const rp = JSON.parse(row.resume_point);
  assert.equal(rp.pauseReason, 'error');
  assert.match(rp.pauseDetail, /401/);
  assert.ok(existsSync(JSON.parse(row.branch).worktreeDir), 'worktree kept for the resume');
  assert.ok(orch.getState().steps.some((s) => s.status === 'paused'), JSON.stringify(orch.getState().steps.map((s) => [s.key, s.status])));
  assert.ok(!orch.getState().steps.some((s) => s.status === 'error'));
});

test("interactive: the legacy { decision: 'abort' } answer still means Pause", async () => {
  const dir = gitDir();
  let orch;
  orch = createOrchestrator({
    projectDir: dir, prompt: 'demo', auto: false, claude: { mock: true },
    runners: { producer: authOnceProducer(), verifier: okVerifier },
  });
  orch.on('question', answerOnceTheEventIsOver(() => orch, 'abort'));
  const res = await orch.run();
  assert.equal(res.status, 'paused');
  assert.equal(res.reason, 'error');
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
  assert.match(res.detail || '', /^network: .*ECONNRESET/);
  assert.equal(calls, 4);
});

const POOL_ERR = () => new Error('claude exited with code 1: API Error: Request rejected (429) · openai: rate limited (429) — qwen/qwen3.8-27b:free is temporarily rate-limited upstream');

test('auto: a shared-pool 429 retries with logged waits, then pauses naming the shared pool', async () => {
  const dir = gitDir();
  let calls = 0;
  const logs = [];
  const orch = createOrchestrator({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    runners: { producer: async () => { calls++; throw POOL_ERR(); }, verifier: okVerifier },
  });
  orch.on('log', (l) => logs.push(l));
  const res = await orch.run();
  assert.equal(res.status, 'paused');
  assert.equal(res.reason, 'recoverable');
  assert.equal(calls, 4, '1 initial + 3 retries');
  const waits = logs.filter((l) => /retrying in \d+(\.\d+)?s \(retry \d\/\d\)/.test(l.text || ''));
  assert.equal(waits.length, 3, 'each wait is logged');
  assert.match(res.detail || '', /^rate_limit: .*rate-limited upstream/);
  assert.match(res.detail || '', /shared free pool/);
  assert.match(res.detail || '', /not worca's max-concurrent/);
});

test('auto: auth and quota errors pause immediately (one call, reason recoverable, class in the detail; auth logs a warn, never an error)', async () => {
  await checkRows([
    { name: 'auto: auth error pauses immediately — a 7s backoff cannot re-login', run: async () => {
      const dir = gitDir();
      let calls = 0;
      const logs = [];
      const alwaysAuth = async () => { calls++; throw AUTH_ERR(); };
      const orch = createOrchestrator({
        projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
        runners: { producer: alwaysAuth, verifier: okVerifier },
      });
      orch.on('log', (l) => logs.push(l));
      const res = await orch.run();
      assert.equal(res.status, 'paused', JSON.stringify(res));
      assert.equal(res.reason, 'recoverable');
      assert.match(res.detail || '', /^auth: .*401/);
      assert.equal(calls, 1, 'auth is NOT retried — it pauses on the first hit');
      assert.ok(logs.some((l) => l.level === 'warn' && /recoverable auth error; pausing/.test(l.text)), JSON.stringify(logs.map((l) => [l.level, l.text])));
      assert.ok(!logs.some((l) => l.level === 'error'), 'a recoverable pause is not logged as a failure');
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
      assert.match(res.detail || '', /^quota: .*credit balance/i);
      assert.equal(calls, 1, 'quota is NOT retried — it pauses on the first hit');
    } },
  ]);
});

test('auto: a network-paused run resumes to done once the outage clears', async () => {
  const dir = gitDir();
  let calls = 0;
  let healthy = false;
  const flaky = async () => { calls++; if (!healthy) throw NET_ERR(); return { status: 'ok', summary: 'done' }; };
  const orch = createOrchestrator({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    runners: { producer: flaky, verifier: okVerifier },
  });
  const res = await orch.run();
  assert.equal(res.status, 'paused');
  assert.equal(calls, 4, 'the retry budget ran dry before the pause');

  healthy = true;
  const saved = readPipelineForResume(orch.state.id);
  assert.equal(saved.row.status, 'paused');
  assert.ok(saved.resumePoint, 'the pause left a resume point');
  const orch2 = createOrchestrator({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    runners: { producer: flaky, verifier: okVerifier },
    resume: saved,
  });
  const res2 = await orch2.resume();
  assert.equal(res2.status, 'done');
});

test('a NON-recoverable throw pauses the run with reason error + detail (was: status error)', async () => {
  const dir = gitDir();
  const orch = createOrchestrator({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    runners: { producer: async () => { throw new Error('claude exited with code 1: disk full'); }, verifier: okVerifier },
  });
  const res = await orch.run();
  assert.equal(res.status, 'paused', JSON.stringify(res));
  assert.equal(res.reason, 'error');
  assert.equal(res.detail, 'claude exited with code 1: disk full');
  assert.equal(res.error, undefined, 'a paused result has no error field');
  const saved = readPipelineForResume(orch.state.id);
  assert.equal(saved.row.status, 'paused');
  assert.ok(saved.resumePoint?.snapshot, 'the frozen (clean) scheduler snapshot is persisted (the Task card completed before the agent fired)');
  assert.ok(!saved.resumePoint.snapshot.execs.some((e) => e.status === 'error'), 'the scheduler never saw the error');
});

test('a model refusal (MODEL_REFUSAL) pauses the run as an error, once, and logs the refusal', async () => {
  const dir = gitDir();
  let calls = 0;
  const logs = [];
  const msg = 'Model refusal (MODEL_REFUSAL): The model declined this request. Change the prompt or pick another model. — I cannot help.';
  const orch = createOrchestrator({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    runners: {
      producer: async () => {
        calls += 1;
        throw Object.assign(new Error(msg), { code: 'MODEL_REFUSAL', errorClass: 'refusal', stopReason: 'refusal' });
      },
      verifier: okVerifier,
    },
  });
  orch.on('log', (l) => logs.push(l));
  const res = await orch.run();
  assert.equal(res.status, 'paused', JSON.stringify(res));
  assert.equal(res.reason, 'error');
  assert.equal(calls, 1, 'a refusal is never retried');
  assert.ok(logs.some((l) => l.level === 'error' && /execution failed: Model refusal \(MODEL_REFUSAL\)/.test(l.text)),
    JSON.stringify(logs.filter((l) => l.level === 'error')));
  assert.match(res.detail, /MODEL_REFUSAL/);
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
  assert.match(r1.detail, /side blew up/);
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

test('auto: session-limit pauses the run (not error) and is resumable', async () => {
  const dir = gitDir();
  let calls = 0;
  const limit = async () => { calls++; throw LIMIT_ERR(); };
  const orch = createOrchestrator({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    runners: { producer: limit, verifier: okVerifier },
  });
  const res = await orch.run();
  assert.equal(res.status, 'paused');
  assert.equal(res.reason, 'usage_limit', 'a machine-readable reason code');
  assert.match(res.detail || '', /session limit/i, 'the cause rides the detail');
  assert.equal(calls, 1, 'a usage cap is NOT retried — it pauses on the first hit');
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

test('auto: a limit message naming no time pauses with limitResetAt null and logs it', async () => {
  const dir = gitDir();
  const logs = [];
  const orch = createOrchestrator({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    runners: {
      producer: async () => { throw new Error("claude exited with code 1: You've hit your session limit."); },
      verifier: okVerifier,
    },
  });
  orch.on('log', (l) => logs.push(l));
  const res = await orch.run();
  assert.equal(res.status, 'paused', JSON.stringify(res));
  assert.equal(res.reason, 'usage_limit');
  assert.equal(res.limitResetAt, null);
  assert.ok(logs.some((l) => l.level === 'info' && /usage-limit reset time not recognised/.test(l.text)), JSON.stringify(logs.map((l) => l.text)));
  assert.equal('limitResetAt' in readPipelineForResume(orch.state.id).resumePoint, false);
});

test('resume clears limitResetAt from the live state', async () => {
  const dir = gitDir();
  const { orch: orch1 } = await limitPausedPoint(dir);
  const saved = readPipelineForResume(orch1.state.id);
  assert.ok(saved.resumePoint.limitResetAt);
  const orch2 = createOrchestrator({
    projectDir: dir, auto: true, claude: { mock: true },
    runners: { producer: async () => ({ status: 'ok', summary: 'done' }), verifier: okVerifier },
    resume: saved,
  });
  const r2 = await orch2.resume();
  assert.equal(r2.status, 'done', JSON.stringify(r2));
  assert.equal(orch2.getState().limitResetAt, null);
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

test('auto-limit-resume counter: a first-run limit pause has no counter; a finished step ends a streak', async () => {
  const dir = gitDir();
  const { orch: orch1 } = await limitPausedPoint(dir);
  assert.equal('autoLimitResumes' in readPipelineForResume(orch1.state.id).resumePoint, false);

  const saved = readPipelineForResume(orch1.state.id);
  saved.resumePoint.autoLimitResumes = 1;
  let calls = 0;
  const orch2 = createOrchestrator({
    projectDir: dir, auto: true, claude: { mock: true },
    runners: {
      producer: async () => { if (++calls === 1) return { status: 'ok', summary: 'done' }; throw LIMIT_ERR(); },
      verifier: okVerifier,
    },
    resume: saved, autoLimitResume: true,
  });
  const res = await orch2.resume();
  assert.equal(res.status, 'paused', JSON.stringify(res));
  assert.equal(res.reason, 'usage_limit');
  assert.ok(calls >= 2, 'a step finished before the limit hit');
  assert.equal('autoLimitResumes' in readPipelineForResume(orch1.state.id).resumePoint, false);
});

test('auto-limit-resume: a non-limit pause drops both autoLimitResumes and limitResetAt', async () => {
  const dir = gitDir();
  const { orch: orch1 } = await limitPausedPoint(dir);
  const saved = readPipelineForResume(orch1.state.id);
  saved.resumePoint.autoLimitResumes = 1;
  let orch2;
  orch2 = createOrchestrator({
    projectDir: dir, auto: false, claude: { mock: true },
    runners: { producer: authOnceProducer(), verifier: okVerifier },
    resume: saved, autoLimitResume: true,
  });
  orch2.on('question', answerOnceTheEventIsOver(() => orch2, 'pause'));
  const res = await orch2.resume();
  assert.equal(res.status, 'paused', JSON.stringify(res));
  assert.equal(res.reason, 'error');
  const rp = readPipelineForResume(orch1.state.id).resumePoint;
  assert.equal('autoLimitResumes' in rp, false);
  assert.equal('limitResetAt' in rp, false);
});

test('interactive: session-limit pauses WITHOUT opening a recovery prompt', async () => {
  const dir = gitDir();
  let orch;
  let recoveryAsks = 0;
  orch = createOrchestrator({
    projectDir: dir, prompt: 'demo', auto: false, claude: { mock: true },
    runners: { producer: async () => { throw LIMIT_ERR(); }, verifier: okVerifier },
  });
  orch.on('question', ({ id, kind, questions }) => {
    if (kind === 'recovery') { recoveryAsks++; return; }
    queueMicrotask(() => orch.answer(id, {
      answers: (questions || []).map((q) => ({ id: q.id, choice: (q.options || ['auto'])[0] })),
    }));
  });
  const res = await orch.run();
  assert.equal(res.status, 'paused');
  assert.equal(recoveryAsks, 0, 'no retry/abort prompt — a usage cap always pauses');
});

test('shared gate: two concurrent recoveries of one class open ONE prompt', async () => {
  const dir = gitDir();
  const orch = createOrchestrator({ projectDir: dir, prompt: 'x', auto: false, claude: { mock: true } });
  orch.pipeline = { id: 1, dir, promptText: 'x' };
  let asks = 0;
  orch._ask = async ({ id }) => { asks++; orch.__rid = id; return { decision: 'retry' }; };
  const node = { key: 'planner', nodeId: 'n1' };
  const [a, b] = await Promise.all([
    orch._recover({ node, cls: 'auth', err: AUTH_ERR(), attempt: 1 }),
    orch._recover({ node, cls: 'auth', err: AUTH_ERR(), attempt: 1 }),
  ]);
  assert.equal(a.outcome, 'retry');
  assert.equal(b.outcome, 'retry');
  assert.equal(asks, 1, 'one shared prompt for both same-class failures');
});

test('serialized gate: two DISTINCT classes never open two prompts at once', async () => {
  const dir = gitDir();
  const orch = createOrchestrator({ projectDir: dir, prompt: 'x', auto: false, claude: { mock: true } });
  orch.pipeline = { id: 1, dir, promptText: 'x' };
  let open = 0;
  let maxOpen = 0;
  let asks = 0;
  orch._ask = async () => {
    asks++; open++; maxOpen = Math.max(maxOpen, open);
    await new Promise((r) => { setTimeout(r, 5); });
    open--;
    return { decision: 'retry' };
  };
  const [a, b] = await Promise.all([
    orch._recover({ node: { key: 'n1', nodeId: 'a' }, cls: 'auth', err: AUTH_ERR(), attempt: 1 }),
    orch._recover({ node: { key: 'n2', nodeId: 'b' }, cls: 'network', err: NET_ERR(), attempt: 1 }),
  ]);
  assert.equal(a.outcome, 'retry');
  assert.equal(b.outcome, 'retry');
  assert.equal(asks, 2, 'one prompt per distinct class');
  assert.equal(maxOpen, 1, 'prompts are serialized — only one open at a time');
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
      assert.equal(after.resumePoint.manifest.version, 2, 'the frozen manifest survived the reclassify');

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
const shortClock = () => ({ now: Date.now, sleep: (ms, s) => new Promise((r) => { const t = setTimeout(r, 5); s?.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); }) });
function withNetEnv(fn) {
  return async () => {
    const keep = { a: process.env.WORCA_NETWORK_WAIT, b: process.env.WORCA_NETWORK_WAIT_MAX_MS, c: process.env.ANTHROPIC_BASE_URL };
    delete process.env.ANTHROPIC_BASE_URL;
    process.env.WORCA_NETWORK_WAIT = '1'; process.env.WORCA_NETWORK_WAIT_MAX_MS = '3600000';
    try { await fn(); } finally {
      for (const [k, v] of [['WORCA_NETWORK_WAIT', keep.a], ['WORCA_NETWORK_WAIT_MAX_MS', keep.b], ['ANTHROPIC_BASE_URL', keep.c]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  };
}

test('auto + network down: waits for the endpoint, then retries and finishes — no pause', withNetEnv(async () => {
  const dir = gitDir(); let calls = 0; let up = false; const probes = []; const byNode = new Map(); const saved = [];
  const waits = () => JSON.parse(readPipelineForResume(orch.state.id).row.resume_point).network?.waiting === true;
  const orch = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    networkClock: fakeNetClock(),
    networkProbe: async (origin) => { probes.push(origin); saved.push(waits()); const r = up; if (probes.length >= 3) up = true; return r; },
    runners: { producer: async (ctx) => { calls++; byNode.set(ctx.nodeId, (byNode.get(ctx.nodeId) || 0) + 1); if (calls === 1) throw NET_ERR(); return okProducer(ctx); }, verifier: okVerifier } });
  const logs = []; orch.on('log', (l) => logs.push(l.text));
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.equal(Math.max(...byNode.values()), 2, 'one failure, one retry after the network came back');
  assert.ok(probes.every((o) => o === 'https://api.anthropic.com'), 'the default route probes the Anthropic API origin');
  assert.deepEqual(saved.slice(1), saved.slice(1).map(() => true), 'the saved resume point says it waits, so a crash in the wait resumes');
  assert.ok(logs.some((t) => /waiting for network… api\.anthropic\.com is unreachable/.test(t)));
  assert.ok(logs.some((t) => /network back; retrying/.test(t)));
  assert.equal(orch.getState().networkWait, null, 'the banner is gone');
}));

test('auto + a codex step with the ambient address down: waits, then retries by itself and finishes', withNetEnv(async () => {
  const keep = process.env.ANTHROPIC_BASE_URL;
  process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9/secret-path';
  try {
    const dir = gitDir(); let calls = 0; let probes = 0;
    const orch = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true, engine: 'codex', allowUnguardedEngine: true },
      networkClock: fakeNetClock(), networkProbe: async () => ++probes >= 3,
      runners: { producer: async (ctx) => { calls++; if (calls === 1) throw NET_ERR(); return okProducer(ctx); }, verifier: okVerifier } });
    const logs = []; orch.on('log', (l) => logs.push(l.text));
    const res = await orch.run();
    assert.equal(res.status, 'done', res.error);
    assert.ok(logs.some((t) => /waiting for network… the endpoint is unreachable/.test(t)));
    assert.ok(!logs.some((t) => /ANTHROPIC_BASE_URL|127\.0\.0\.1|secret-path/.test(t)));
  } finally { if (keep === undefined) delete process.env.ANTHROPIC_BASE_URL; else process.env.ANTHROPIC_BASE_URL = keep; }
}));

test('auto + endpoint reachable on the first probe: today\'s bounded retries, then a recoverable pause marked reachable', withNetEnv(async () => {
  const dir = gitDir(); let calls = 0;
  const orch = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    networkClock: fakeNetClock(), networkProbe: async () => true,
    runners: { producer: async () => { calls++; throw NET_ERR(); }, verifier: okVerifier } });
  const res = await orch.run();
  assert.equal(res.status, 'paused'); assert.equal(res.reason, 'recoverable');
  assert.equal(calls, 4, 'unchanged: 1 try + 3 retries');
  const rp = readPipelineForResume(orch.getState().id).resumePoint;
  assert.equal(rp.pauseClass, 'network');
  assert.equal(rp.network.reachable, true);
  assert.equal(rp.runAuto, true, 'the --yes mode is kept for the watcher');
}));

test('auto + network never back: past the max wait the run pauses as today (recoverable, unreachable)', withNetEnv(async () => {
  const dir = gitDir(); let calls = 0;
  const orch = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    networkClock: fakeNetClock(), networkProbe: async () => false,
    runners: { producer: async () => { calls++; throw NET_ERR(); }, verifier: okVerifier } });
  const logs = []; orch.on('log', (l) => logs.push(l.text));
  const res = await orch.run();
  assert.equal(res.status, 'paused'); assert.equal(res.reason, 'recoverable');
  assert.equal(calls, 1, 'no retry while the endpoint never answered');
  assert.ok(logs.some((t) => /network still down after 1h 0m; pausing/.test(t)));
  const rp = readPipelineForResume(orch.getState().id).resumePoint;
  assert.equal(rp.network.reachable, false);
  assert.equal(typeof rp.network.since, 'string');
}));

test('a resumed network wait keeps the saved label, not the host', withNetEnv(async () => {
  const dir = gitDir();
  const first = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    networkClock: fakeNetClock(), networkProbe: async () => false,
    runners: { producer: async () => { throw NET_ERR(); }, verifier: okVerifier } });
  await first.run();
  const saved = readPipelineForResume(first.getState().id);
  saved.resumePoint.network.label = 'ANTHROPIC_BASE_URL in ~/.zshrc';
  let seen;
  const orch2 = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true }, resume: saved,
    runners: { producer: async () => { seen ??= orch2._net?.label; return { status: 'ok', summary: '' }; }, verifier: okVerifier } });
  await orch2.resume();
  assert.equal(seen, 'ANTHROPIC_BASE_URL in ~/.zshrc');
}));

test('auto: a pause during the wait unwinds at once as the user\'s pause', withNetEnv(async () => {
  const dir = gitDir(); let probes = 0;
  let orch;
  orch = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    networkClock: shortClock(),
    networkProbe: async () => { if (++probes === 2) setImmediate(() => orch.pause('ada')); return false; },
    runners: { producer: async () => { throw NET_ERR(); }, verifier: okVerifier } });
  const res = await orch.run();
  assert.equal(res.status, 'paused');
  assert.equal(res.reason ?? null, null, 'a manual pause: no reason, so the watcher never resumes it');
}));

test('auto: stop during the wait ends the run as stopped', withNetEnv(async () => {
  const dir = gitDir(); let orch;
  orch = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    networkClock: shortClock(),
    networkProbe: async () => { setImmediate(() => orch.stop()); return false; },
    runners: { producer: async () => { throw NET_ERR(); }, verifier: okVerifier } });
  const res = await orch.run();
  assert.equal(res.status, 'stopped');
}));

test('interactive + network down: the prompt opens at once with the note and answers Retry itself when the probe passes', withNetEnv(async () => {
  const dir = gitDir(); let calls = 0; let probes = 0;
  const orch = createOrchestrator({ projectDir: dir, prompt: 'demo', claude: { mock: true },
    networkClock: fakeNetClock(), networkProbe: async () => ++probes >= 3,
    runners: { producer: async (ctx) => { calls++; if (calls === 1) throw NET_ERR(); return okProducer(ctx); }, verifier: okVerifier } });
  const recoveries = []; const auto = [];
  orch.on('question', (q) => {
    if (q.kind === 'recovery') recoveries.push(q);
    else setImmediate(() => orch.answer(q.id, q.kind === 'gate' ? { decision: 'continue' } : { answers: [] }));
  });
  orch.on('recovery-auto', (e) => auto.push(e));
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  assert.equal(recoveries.length, 1);
  assert.equal(recoveries[0].recovery.network.host, 'api.anthropic.com');
  assert.equal(typeof recoveries[0].recovery.network.until, 'string');
  assert.deepEqual(auto.map((e) => e.decision), ['retry']);
  assert.equal(orch.answeredBy(recoveries[0].id), NETWORK_ACTOR);
}));

test('interactive: the user picking Pause during the wait wins; nothing answers afterwards', withNetEnv(async () => {
  const dir = gitDir(); const auto = [];
  const orch = createOrchestrator({ projectDir: dir, prompt: 'demo', claude: { mock: true },
    networkClock: shortClock(),
    networkProbe: async () => false,
    runners: { producer: async () => { throw NET_ERR(); }, verifier: okVerifier } });
  orch.on('question', (q) => {
    if (q.kind === 'recovery') setTimeout(() => orch.answer(q.id, { decision: 'pause' }, 'ada'), 30);
    else setImmediate(() => orch.answer(q.id, q.kind === 'gate' ? { decision: 'continue' } : { answers: [] }));
  });
  orch.on('recovery-auto', (e) => auto.push(e));
  const res = await orch.run();
  assert.equal(res.status, 'paused'); assert.equal(res.reason, 'error');
  assert.deepEqual(auto, []);
}));

test('interactive + endpoint reachable: today\'s prompt, no note, no self-answer', withNetEnv(async () => {
  const dir = gitDir(); let seen = null;
  const orch = createOrchestrator({ projectDir: dir, prompt: 'demo', claude: { mock: true },
    networkClock: fakeNetClock(), networkProbe: async () => true,
    runners: { producer: async () => { throw NET_ERR(); }, verifier: okVerifier } });
  orch.on('question', (q) => {
    if (q.kind === 'recovery') { seen = q; setImmediate(() => orch.answer(q.id, { decision: 'pause' })); }
    else setImmediate(() => orch.answer(q.id, q.kind === 'gate' ? { decision: 'continue' } : { answers: [] }));
  });
  const res = await orch.run();
  assert.equal(res.status, 'paused');
  assert.equal(seen.recovery.network, undefined);
}));

const cliErr = (finding) => Object.assign(new Error(`Failed to spawn claude: spawn /secret/place/claude ENOENT`), { errorClass: 'cli', cliFinding: finding });
const VAR_NO_FILE = { engine: 'claude', state: 'cli', reason: 'var-no-file', variable: 'WORCA_CLAUDE_BIN', fix: 'restart' };
const NOT_FOUND = { engine: 'claude', state: 'missing', reason: 'not-found' };

test('auto: a CLI that cannot start pauses at once with the cause and fix, no path, raw error in the log', async () => {
  const dir = gitDir();
  let calls = 0;
  const logs = [];
  const orch = createOrchestrator({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    runners: { producer: async () => { calls++; throw cliErr(VAR_NO_FILE); }, verifier: okVerifier },
  });
  orch.on('log', (l) => logs.push(l));
  const res = await orch.run();
  assert.equal(res.status, 'paused');
  assert.equal(res.reason, 'recoverable');
  assert.equal(calls, 1);
  assert.equal(res.detail, "Claude Code can't run\n`WORCA_CLAUDE_BIN` leads to a file that doesn't exist.\nCorrect the path, then restart Worca.");
  assert.equal(orch.pauseClass, 'cli');
  assert.ok(!res.detail.includes('/secret/place'));
  assert.ok(logs.some((l) => /^cli error: .*\/secret\/place\/claude ENOENT/.test(l.text)));
});

for (const [name, finding, offered, decision] of [['var-no-file', VAR_NO_FILE, ['pause'], 'retry'], ['not-found', NOT_FOUND, ['retry', 'pause'], 'pause']]) {
  test(`interactive: ${name} asks a recovery question with the finding, path-free, options ${offered}`, async () => {
    const dir = gitDir();
    const asked = [];
    let orch;
    orch = createOrchestrator({
      projectDir: dir, prompt: 'demo', auto: false, claude: { mock: true },
      runners: { producer: async () => { throw cliErr(finding); }, verifier: okVerifier },
    });
    orch.on('question', (q) => { if (q.kind === 'recovery') asked.push(q.recovery); });
    orch.on('question', answerOnceTheEventIsOver(() => orch, decision));
    const res = await orch.run();
    assert.equal(res.status, 'paused');
    assert.equal(asked[0].cls, 'cli');
    assert.deepEqual(asked[0].finding, finding);
    assert.ok(!asked[0].message.includes('/secret/place'));
    assert.deepEqual(asked[0].options.map((o) => o.id), offered);
  });
}

test('interactive + ambient address down: the question names the variable, never the value', withNetEnv(async () => {
  const keep = process.env.ANTHROPIC_BASE_URL;
  process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9/secret-path';
  try {
    const dir = gitDir(); let calls = 0; let probes = 0; let asked = null;
    const orch = createOrchestrator({ projectDir: dir, prompt: 'demo', claude: { mock: true },
      networkClock: fakeNetClock(), networkProbe: async () => ++probes >= 3,
      runners: { producer: async (ctx) => { calls++; if (calls === 1) throw NET_ERR(); return okProducer(ctx); }, verifier: okVerifier } });
    const logs = []; orch.on('log', (l) => logs.push(l.text));
    orch.on('question', (q) => {
      if (q.kind === 'recovery') asked = q;
      else setImmediate(() => orch.answer(q.id, q.kind === 'gate' ? { decision: 'continue' } : { answers: [] }));
    });
    const res = await orch.run();
    assert.equal(res.status, 'done', res.error);
    assert.equal(asked.recovery.network.host, 'ANTHROPIC_BASE_URL');
    assert.equal(asked.recovery.finding.reason, 'address');
    assert.match(asked.recovery.message, /ANTHROPIC_BASE_URL/);
    assert.ok(asked.recovery.options.some((o) => o.id === 'retry'));
    assert.ok(!JSON.stringify(asked).includes('127.0.0.1') && !logs.some((t) => t.includes('secret-path')));
    assert.ok(logs.some((t) => /waiting for network… ANTHROPIC_BASE_URL is unreachable/.test(t)));
  } finally { if (keep === undefined) delete process.env.ANTHROPIC_BASE_URL; else process.env.ANTHROPIC_BASE_URL = keep; }
}));

test('a codex step with the ambient address down: waits under a neutral label, no address finding, the variable is not named', withNetEnv(async () => {
  const keep = process.env.ANTHROPIC_BASE_URL;
  process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9/secret-path';
  try {
    const dir = gitDir(); let asked = null;
    const orch = createOrchestrator({ projectDir: dir, prompt: 'demo', claude: { mock: true, engine: 'codex', allowUnguardedEngine: true },
      networkClock: fakeNetClock(), networkProbe: async () => false,
      runners: { producer: async () => { throw NET_ERR(); }, verifier: okVerifier } });
    const logs = []; orch.on('log', (l) => logs.push(l.text));
    orch.on('question', (q) => {
      if (q.kind === 'recovery') { asked = q; setImmediate(() => orch.answer(q.id, { decision: 'pause' })); }
      else setImmediate(() => orch.answer(q.id, q.kind === 'gate' ? { decision: 'continue' } : { answers: [] }));
    });
    const res = await orch.run();
    assert.equal(res.status, 'paused', res.error);
    assert.ok(asked, 'a recovery question was asked');
    assert.equal(asked.recovery.finding, undefined);
    assert.equal(asked.recovery.network.host, 'the endpoint');
    assert.ok(!JSON.stringify(asked).includes('ANTHROPIC_BASE_URL') && !logs.some((t) => t.includes('ANTHROPIC_BASE_URL')));
    assert.ok(!JSON.stringify(asked).includes('127.0.0.1') && !JSON.stringify(asked).includes('secret-path') && !logs.some((t) => t.includes('127.0.0.1') || t.includes('secret-path')));
  } finally { if (keep === undefined) delete process.env.ANTHROPIC_BASE_URL; else process.env.ANTHROPIC_BASE_URL = keep; }
}));

test('an unclassified step failure starts one shell check, the run does not wait; known failures start none', async () => {
  const run = async (err, extra = {}) => {
    const dir = gitDir(); let started = 0;
    const orch = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
      shellFileTest: () => { started++; return new Promise(() => {}); }, ...extra,
      runners: { producer: async () => { throw err; }, verifier: okVerifier } });
    const res = await orch.run();
    return { res, started };
  };
  const odd = await run(new Error('something odd happened'));
  assert.equal(odd.res.status, 'paused');
  assert.equal(odd.started, 1);
  assert.equal((await run(AUTH_ERR())).started, 0);
  assert.equal((await run(Object.assign(new Error('x'), { code: 'VERDICT_MISSING', errorClass: null }))).started, 0);
  assert.equal((await run(Object.assign(new Error('x'), { engineRefused: true, errorClass: null }))).started, 0);
  for (const code of ['OUTPUT_MISSING', 'BAD_DECOMPOSITION']) assert.equal((await run(Object.assign(new Error('x'), { code, errorClass: null }))).started, 0, code);
  assert.equal((await run(LIMIT_ERR())).started, 0, 'a usage limit');
  assert.equal((await run(new Error('something odd happened'), { claude: { mock: true, engine: 'codex' } })).started, 0, 'a non-Claude step');
});

test('a paused run\'s detail names the command, the log keeps the configured path', async () => {
  const bin = '/opt/secret place/bin/claude';
  const prev = process.env.WORCA_CLAUDE_BIN;
  process.env.WORCA_CLAUDE_BIN = bin;
  try {
    const long = `${'x'.repeat(380)}${bin}\n${bin} ${'y'.repeat(300)}`;
    for (const message of [`failed at ${bin}\nagain ${bin}`, long]) {
      const logs = [];
      const orch = createOrchestrator({
        projectDir: gitDir(), prompt: 'demo', auto: true, claude: { mock: true },
        runners: { producer: async () => { throw new Error(message); }, verifier: okVerifier },
      });
      orch.on('log', (l) => logs.push(l));
      const res = await orch.run();
      assert.equal(res.status, 'paused');
      assert.ok(!res.detail.includes('secret place') && !res.detail.includes('/opt/'), res.detail);
      if (message !== long) assert.ok(res.detail.includes('claude'));
      const saved = readPipelineForResume(orch.state.id)?.resumePoint?.pauseDetail;
      if (saved) assert.ok(!saved.includes('secret place'));
      assert.ok(logs.some((l) => /failed:/.test(l.text) && (message === long || l.text.includes('secret place'))));
    }
  } finally { if (prev === undefined) delete process.env.WORCA_CLAUDE_BIN; else process.env.WORCA_CLAUDE_BIN = prev; }
});
