import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { useTempHome } from './helpers/temp-home.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { normalizeShape } from '../src/shared/graph/assemble.mjs';
import { ClassifierError } from '../src/core/auto/classify.mjs';
import { readPipelineForResume, listSubAgents } from '../src/core/artifacts.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
process.env.WORCA_RECOVERY_BACKOFF_MS = '0';
let sandboxHome;
const prevEnv = {};
before(async () => {
  sandboxHome = tmpDir('worca-auto-resume-home-');
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK']) prevEnv[k] = process.env[k];
  process.env.HOME = sandboxHome; process.env.USERPROFILE = sandboxHome; process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
});
after(async () => {
  for (const k of ['HOME', 'USERPROFILE', 'WORCA_TEST_ALLOW_HOME_FALLBACK']) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(sandboxHome, { recursive: true, force: true });
});

const S = (agent, extra = {}) => ({ agent, ...extra });
const QUICK = { name: 'Quick fix', taskKind: 'prompt', stages: [S('planner'), S('implementer'), S('reviewer')] };
const shapeOf = (s, costUsd = 0.01) => async (input) => ({ shape: normalizeShape(s), warnings: [], costUsd, attempts: 1, model: input.model || null, _input: input });
const failing = (msg, costUsd = 0, errorClass = null) => async () => { throw new ClassifierError('CLASSIFIER_FAILED', msg, [], { costUsd, errorClass, usage: { input_tokens: 7, output_tokens: 3 } }); };
const orchFor = (dir, over = {}) => createOrchestrator({ projectDir: dir, workflowId: 'wf_auto', prompt: 'Build the thing.', claude: { mock: true }, humanInLoop: false, ...over });
function answerer(orch, onWorkflow) {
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
async function pausedOnProposal(dir, classify) {
  const first = orchFor(dir, { humanInLoop: true, classify });
  first.on('question', (q) => { if (q.kind === 'workflow') setImmediate(() => first.pause()); });
  const r1 = await first.run();
  assert.equal(r1.status, 'paused', JSON.stringify(r1));
  return { first, saved: readPipelineForResume(first.getState().id) };
}

test('a classifier failure pauses the run through the failure policy before any graph exists; resume re-decides BEFORE the setup replay and finishes', { timeout: 120000 }, async () => {
  const dir = gitDir('auto-fail');
  const first = orchFor(dir, { classify: failing('no reply from the model', 0.03) });
  const r1 = await first.run();
  assert.equal(r1.status, 'paused', JSON.stringify(r1));
  const billed = listSubAgents(first.getState().id).find((s) => s.id === 'auto-classify-1');
  assert.equal(billed?.costUsd, 0.03, 'a FAILED round is still billed (D14)');
  const saved = readPipelineForResume(first.getState().id);
  assert.equal(saved.row.status, 'paused');
  const rp = saved.resumePoint;
  assert.equal(rp.setupIncomplete, true, 'the hook sits before _setupDone: resume replays the setup');
  assert.equal(rp.manifest.auto.status, 'deciding');
  assert.equal(rp.snapshot, null, 'nothing was dispatched');

  const calls = [];
  const second = createOrchestrator({ projectDir: dir, claude: { mock: true }, resume: saved, classify: async (input) => { calls.push(input); return shapeOf(QUICK)(input); } });
  const r2 = await second.resume();
  assert.equal(r2.status, 'done', r2.error);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].humanInLoop, false, 'the switch was restored from the point');
  assert.equal(readPipelineForResume(second.getState().id).row.resume_point, null);
});

test('B4: a pause while the proposal is open resumes INTO the same proposal — no classifier call, no second cost row, round unchanged; a try that failed first is paid for too', { timeout: 120000 }, async () => {
  const dir = gitDir('auto-pending-pause');
  let calls = 0;
  const { saved } = await pausedOnProposal(dir, async (input) => { calls += 1; return calls === 1 ? failing('fetch failed', 0.01, 'network')() : shapeOf(QUICK, 0.02)(input); });
  assert.equal(saved.resumePoint.manifest.auto.status, 'deciding');
  assert.equal(saved.resumePoint.setupIncomplete, true);
  assert.equal(saved.resumePoint.auto.costUsd, 0.03, 'the classifier spend rides the point (B5)');
  const second = createOrchestrator({ projectDir: dir, claude: { mock: true }, resume: saved, classify: async () => { throw new Error('the classifier must not run again'); } });
  const seen = answerer(second, () => ({ decision: 'accept', name: 'Quick fix', nodes: {} }));
  const r2 = await second.resume();
  assert.equal(r2.status, 'done', r2.error);
  assert.equal(calls, 2);
  assert.equal(seen.filter((q) => q.kind === 'workflow').length, 1, 'the SAME proposal is re-asked once');
  assert.equal(seen[0].workflow.costUsd, 0.03, 'proposal.costUsd includes the pre-pause spend');
  assert.deepEqual(listSubAgents(second.getState().id).filter((s) => s.subagentType === 'auto-classify').map((s) => s.id), ['auto-classify-1'], 'no second cost row');
  assert.equal(readPipelineForResume(second.getState().id).row.resume_point, null, 'decided + done: the point is gone');
});
