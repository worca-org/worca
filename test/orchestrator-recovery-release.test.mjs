import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { runAgentExecution } from '../src/core/graph/executor.mjs';
import { ExecEnvLostError } from '../src/core/exec-env/index.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

let sandboxHome;
const prevEnv = {};
before(async () => {
  prevEnv.WORCA_MAX_PARALLEL = process.env.WORCA_MAX_PARALLEL;
  // Why: With WORCA_MAX_PARALLEL=1 in the shell the second slice never starts and the test hangs.
  process.env.WORCA_MAX_PARALLEL = '4';
  sandboxHome = tmpDir('worca-recrel-home-');
  for (const k of ['HOME', 'USERPROFILE']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome;
  process.env.USERPROFILE = sandboxHome;
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_MAX_PARALLEL']) {
    if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k];
  }
  await rm(sandboxHome, { recursive: true, force: true });
});

const RECOVERY_GRAPH = {
  id: 'wf_recovery_release',
  name: 'Recovery release probe',
  domain: 'coding',
  nodes: [
    { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_dec', kind: 'agent', key: 'decomposer', x: 200, y: 0, config: {} },
    { id: 'n_impl', kind: 'agent', key: 'implementer', x: 400, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 600, y: 0, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_dec', port: 'plan' } },
    { id: 'w2', from: { node: 'n_task', port: 'task' }, to: { node: 'n_impl', port: 'plan' } },
    { id: 'w3', from: { node: 'n_dec', port: 'tasks' }, to: { node: 'n_impl', port: 'task' } },
    { id: 'w4', from: { node: 'n_impl', port: 'done' }, to: { node: 'n_end', port: 'result' } },
  ],
};

function authError() {
  const err = new Error('claude exited with code 1: invalid authentication');
  err.errorClass = 'auth';
  return err;
}

test('a slice parked on a recovery prompt is released when a phase-mate fails', { timeout: 60000 }, async () => {
  await writeGraphWorkflow(RECOVERY_GRAPH);
  const dir = gitDir('recrel');

  let parkedResolve;
  const parked = new Promise((res) => { parkedResolve = res; });
  let rejectedWith = null;

  const orch = createOrchestrator({
    projectDir: dir, workflowId: RECOVERY_GRAPH.id, prompt: 'demo',
    claude: { mock: true }, auto: false,
    runners: {
      producer: async (ctx) => {
        if (!ctx.slice) return runAgentExecution(ctx);
        if (ctx.slice.id === 'p1t2') throw authError();
        await parked;
        throw new Error('claude exited with code 1: kaboom');
      },
    },
  });

  const questions = [];
  const execs = [];
  orch.on('exec', (e) => execs.push(e));
  orch.on('question', (q) => {
    questions.push(q);
    if (q.kind !== 'recovery') return;
    setImmediate(() => {
      const pq = orch.pendingQuestion;
      assert.ok(pq, 'the recovery prompt installed its pendingQuestion slot');
      const reject = pq.reject;
      pq.reject = (err) => { rejectedWith = err; reject(err); };
      parkedResolve();
    });
  });

  const res = await orch.run();

  const recovery = questions.filter((q) => q.kind === 'recovery');
  assert.equal(recovery.length, 1, `exactly one recovery prompt opened: ${JSON.stringify(questions.map((q) => q.kind))}`);
  assert.match(recovery[0].id, /^recovery-auth-/, 'the prompt is keyed by its error class');
  assert.deepEqual(recovery[0].recovery.options.map((o) => o.id), ['retry', 'pause']);
  const { options: _opts, ...recoveryCause } = recovery[0].recovery;
  assert.deepEqual(recoveryCause,
    { cls: 'auth', message: 'claude exited with code 1: invalid authentication', attempt: 1 });

  assert.equal(rejectedWith?.name, 'PauseError', 'the parked prompt was rejected by the pause');
  assert.equal(orch.pendingQuestion, null, 'and the single prompt slot was cleared');

  assert.equal(res.status, 'paused', JSON.stringify(res));
  assert.equal(res.reason, 'error');
  assert.equal(res.detail, 'claude exited with code 1: kaboom');
  assert.equal(orch.getState().status, 'paused');
  const composite = execs.find((e) => e.executionId === 'x:n_impl:1' && e.status === 'paused');
  assert.ok(composite, 'the composite shell row is paused (non-terminal), so resume re-runs the whole fan-out');
  assert.ok(!execs.some((e) => e.status === 'error'), 'the scheduler never recorded an error row');

  const slices = orch.getState().steps.filter((s) => s.kind === 'task');
  assert.deepEqual(slices.map((s) => s.taskId).sort(), ['p1t1', 'p1t2']);
  for (const s of slices) assert.equal(s.status, 'paused', `${s.taskId} closed as paused`);
});

test('a task that fails for good ends the run as failed, and releases a task that waits on a recovery prompt', { timeout: 60000 }, async () => {
  await writeGraphWorkflow(RECOVERY_GRAPH);
  const asked = Promise.withResolvers();
  const orch = createOrchestrator({
    projectDir: gitDir('recrel-final'), workflowId: RECOVERY_GRAPH.id, prompt: 'demo', claude: { mock: true }, auto: false,
    runners: {
      producer: async (ctx) => {
        if (!ctx.slice) return runAgentExecution(ctx);
        if (ctx.slice.id === 'p1t2') throw authError();
        await asked.promise;
        throw new ExecEnvLostError('the sandbox is gone');
      },
    },
  });
  orch.on('question', () => setImmediate(asked.resolve));
  let left = null;
  orch.on('exec', (e) => {
    if (e.executionId === 'x:n_impl:1:p1t1' && e.status === 'error') setImmediate(() => { left = orch.pendingQuestion; });
  });
  const res = await orch.run();
  assert.equal(left, null, 'no prompt is left open');
  assert.equal(res.status, 'error', JSON.stringify(res));
  assert.match(res.error, /the sandbox is gone/);
});

test('a task that fails for good stops the work of the tasks beside it', { timeout: 60000 }, async () => {
  await writeGraphWorkflow(RECOVERY_GRAPH);
  const working = Promise.withResolvers();
  let beside = null;
  const orch = createOrchestrator({
    projectDir: gitDir('recrel-stop'), workflowId: RECOVERY_GRAPH.id, prompt: 'demo', claude: { mock: true }, auto: false,
    runners: {
      producer: async (ctx) => {
        if (!ctx.slice) return runAgentExecution(ctx);
        if (ctx.slice.id === 'p1t1') { await working.promise; throw new ExecEnvLostError('the sandbox is gone'); }
        beside = ctx.signal;
        working.resolve();
        return new Promise((_, reject) => ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true }));
      },
    },
  });
  await orch.run();
  assert.equal(beside.aborted, true);
});

test('tasks that end together never stage the checkout at the same time', { timeout: 60000 }, async () => {
  await writeGraphWorkflow(RECOVERY_GRAPH);
  const together = Promise.withResolvers();
  let ended = 0;
  const orch = createOrchestrator({
    projectDir: gitDir('recrel-stage'), workflowId: RECOVERY_GRAPH.id, prompt: 'demo', claude: { mock: true }, auto: true,
    runners: {
      producer: async (ctx) => {
        if (!ctx.slice) return runAgentExecution(ctx);
        if (ctx.slice.phase === 1) { if ((ended += 1) === 2) together.resolve(); await together.promise; }
        return { status: 'ok', summary: ctx.slice.id };
      },
    },
  });
  const stage = orch._stageWorkingTree.bind(orch);
  let staging = 0;
  let most = 0;
  orch._stageWorkingTree = async (...a) => {
    most = Math.max(most, (staging += 1));
    try { return await stage(...a); } finally { staging -= 1; }
  };
  assert.equal((await orch.run()).status, 'done');
  assert.equal(most, 1);
});
