import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { okClarifier, outsOf, pausingOnce } from './helpers/orchestrator-runners.mjs';

useTempHome(after);

const okVerifier = async (ctx) => ({ outputs: outsOf(ctx), verdict: { issues: [], summary: '' }, summary: '' });

test('a v2 run pauses mid-execution and resumes from the frozen snapshot', { timeout: 120000 }, async () => {
  const dir = gitDir('gresume');
  const seen = { resumed: [] };
  let orch;
  orch = createOrchestrator({
    projectDir: dir, workflowId: 'wf_default', prompt: 'demo', auto: true, claude: { mock: true },
    runners: { producer: pausingOnce(() => orch, seen), verifier: okVerifier, clarifier: okClarifier },
  });
  const first = await orch.run();
  assert.equal(first.status, 'paused');

  const saved = readPipelineForResume(orch.getState().id);
  const rp = saved.resumePoint;
  assert.equal(rp.version, 2);
  assert.ok(rp.manifest && rp.manifest.version === 2, 'the manifest is frozen into the point');
  assert.ok(rp.snapshot, 'a CLEAN scheduler snapshot was kept');
  assert.equal(rp.workflowId, 'wf_default');
  const frozen = rp.snapshot.execs.find((e) => e.executionId === seen.executionId);
  assert.ok(!frozen || frozen.status !== 'done', 'the killed execution stays re-invokable');
  assert.ok(rp.nodes.some((n) => n.executionId === seen.executionId && n.sessionId === `sess-${seen.executionId}` && !n.completed));
  assert.equal(saved.steps.find((s) => s.key === seen.executionId).status, 'paused');

  let orch2;
  orch2 = createOrchestrator({
    projectDir: dir, workflowId: 'nope_does_not_exist', auto: true, claude: { mock: true },
    resume: saved,
    runners: { producer: pausingOnce(() => orch2, seen), verifier: okVerifier, clarifier: okClarifier },
  });
  const second = await orch2.resume();
  assert.equal(second.status, 'done', second.error);
  assert.deepEqual(seen.resumed.filter((r) => r.executionId === seen.executionId).map((r) => r.resume), [`sess-${seen.executionId}`]);
  assert.ok(seen.resumed.filter((r) => r.executionId !== seen.executionId).every((r) => r.resume === null));
  assert.equal(readPipelineForResume(orch2.getState().id).row.resume_point, null, 'a finished run holds no point');
});

test('E5: a resumed run keeps a resume point on its row from the start — before its first node finishes', { timeout: 120000 }, async () => {
  const dir = gitDir('gresume-e5');
  const seen = { resumed: [] };
  let orch;
  orch = createOrchestrator({
    projectDir: dir, workflowId: 'wf_default', prompt: 'demo', auto: true, claude: { mock: true },
    runners: { producer: pausingOnce(() => orch, seen), verifier: okVerifier, clarifier: okClarifier },
  });
  assert.equal((await orch.run()).status, 'paused');
  const saved = readPipelineForResume(orch.getState().id);
  let during = null;
  let orch2;
  const producer = pausingOnce(() => orch2, seen);
  orch2 = createOrchestrator({
    projectDir: dir, workflowId: 'wf_default', auto: true, claude: { mock: true }, resume: saved,
    runners: {
      producer: async (ctx) => {
        if (during === null) during = readPipelineForResume(orch2.getState().id).row.resume_point;
        return producer(ctx);
      },
      verifier: okVerifier, clarifier: okClarifier,
    },
  });
  assert.equal((await orch2.resume()).status, 'done');
  assert.ok(during, 'the row held a resume point while the first resumed node ran');
  const rp = JSON.parse(during);
  assert.ok(rp.snapshot, 'with the snapshot to resume from');
});

test('3.2: the row\'s resume point advances at every completion, not one completion behind', { timeout: 120000 }, async () => {
  const dir = gitDir('gresume-32');
  const snaps = [];
  const orch = createOrchestrator({
    projectDir: dir, workflowId: 'wf_default', prompt: 'demo', auto: true, claude: { mock: true },
    runners: { producer: okClarifier, verifier: okVerifier, clarifier: okClarifier },
  });
  const doneIn = (steps) => (steps || []).filter((e) => e.status === 'done' && e.executionId !== 'x:preflight:1').map((e) => e.executionId).sort();
  orch.on('exec', (e) => {
    if (e.status !== 'start' || !e.executionId.startsWith('x:n_')) return;
    const { resumePoint } = readPipelineForResume(orch.getState().id);
    snaps.push({ node: e.nodeId, saved: doneIn(resumePoint?.snapshot?.execs), ended: doneIn(orch.getState().steps.map((s) => ({ ...s, executionId: s.key }))) });
  });
  assert.equal((await orch.run()).status, 'done');
  assert.ok(snaps.length > 2, JSON.stringify(snaps));
  for (const s of snaps) assert.deepEqual(s.saved, s.ended, `what the point holds when ${s.node} starts`);
});
