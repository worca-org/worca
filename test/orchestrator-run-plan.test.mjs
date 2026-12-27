import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { runAgentExecution } from '../src/core/graph/executor.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { planCopyName } from '../src/shared/plan-input.mjs';

useTempHome(after);
let sandboxHome;
const prevEnv = {};
const dirs = [];
before(async () => {
  sandboxHome = await mkdtemp(join(tmpdir(), 'worca-run-plan-home-'));
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome; process.env.USERPROFILE = sandboxHome; process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK']) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(sandboxHome, { recursive: true, force: true });
  for (const d of dirs) await rm(d, { recursive: true, force: true, maxRetries: 10 });
});

const PLAN = '# Billing page\n\n1. Add the billing route.\n2. Show the invoices table.\n';
const SHA = createHash('sha256').update(PLAN).digest('hex');
const COPY = planCopyName(SHA);
const PLAN_REF = { from: 'text', name: 'plan.md', bytes: Buffer.byteLength(PLAN), sha256: SHA };

async function stagedFiles() {
  const scratch = await mkdtemp(join(tmpdir(), 'worca-run-plan-stage-'));
  dirs.push(scratch);
  await writeFile(join(scratch, COPY), PLAN);
  await writeFile(join(scratch, 'spec.md'), 'the spec\n');
  return [join(scratch, COPY), join(scratch, 'spec.md')];
}

function recording(seen) {
  return async (ctx) => {
    const bound = ctx.bindings?.plan?.path;
    seen.push({ key: ctx.node.key, task: bound ? await readFile(bound, 'utf8') : null });
    return runAgentExecution(ctx);
  };
}

function answerAll(orch, onWorkflow = () => ({ decision: 'accept' })) {
  const seen = [];
  orch.on('question', (q) => {
    seen.push(q);
    setImmediate(() => {
      if (q.kind === 'workflow') orch.answer(q.id, onWorkflow(q));
      else if (q.kind === 'clarify' || q.kind === 'questions') orch.answer(q.id, { answers: [] });
      else orch.answer(q.id, { decision: 'continue' });
    });
  });
  return seen;
}

const planRun = async (over = {}) => {
  const projectDir = gitDir('run-plan');
  dirs.push(projectDir);
  return createOrchestrator({
    projectDir, workflowId: 'wf_pr_fix', prompt: '', title: 'Billing page', extras: await stagedFiles(), planRef: PLAN_REF,
    humanInLoop: false, guardrailsId: 'permissive', claude: { mock: true }, ...over,
  });
};


test('a run with a plan: the implementer gets the plan as written, and what the person asked beside it', { timeout: 120000 }, async () => {
  const seen = [];
  const orch = await planRun({ runners: { producer: recording(seen) } });
  answerAll(orch);
  const res = await orch.run();
  assert.equal(res.status, 'done', res.error);
  const impl = seen.find((s) => s.key === 'implementer');
  assert.ok(impl, 'the implementer ran');
  assert.ok(impl.task.includes(PLAN.trim()), impl.task);
  assert.deepEqual(readPipelineForResume(orch.getState().id).state.planRef, PLAN_REF);

  const seen2 = [];
  const withReq = await planRun({ prompt: 'skip the migration', runners: { producer: recording(seen2) } });
  answerAll(withReq);
  assert.equal((await withReq.run()).status, 'done');
  const impl2 = seen2.find((s) => s.key === 'implementer');
  assert.ok(impl2.task.includes(PLAN.trim()) && impl2.task.includes('skip the migration'), impl2.task);
});
