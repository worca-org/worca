import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { _testing as recordTesting, snapshotFromHarness } from '../src/core/metrics/record.mjs';
import { checkRows } from './helpers/rows.mjs';

useTempHome(after);
afterEach(() => recordTesting.reset());

const WF = 'wf_metrics-one';
before(() => writeGraphWorkflow({
  id: WF, name: 'Metrics one agent',
  nodes: [
    { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_impl', kind: 'agent', key: 'implementer', x: 240, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 480, y: 0, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_impl', port: 'plan' } },
    { id: 'w2', from: { node: 'n_impl', port: 'done' }, to: { node: 'n_end', port: 'result' } },
  ],
}));

const repos = [];
after(() => { for (const d of repos) rmSync(d, { recursive: true, force: true, maxRetries: 10 }); });
function repo() {
  const dir = templateRepo('rh-metrics', { branch: 'main', user: true, files: { 'README.md': '# hi\n' } });
  repos.push(dir);
  return dir;
}

function spy() {
  const calls = [];
  recordTesting.setRecorder(async (harness, opts) => { calls.push({ status: opts.status, hasPipeline: !!harness.pipeline, error: opts.error ? String(opts.error.message || opts.error) : null, iv: { ...harness._metricsIv } }); return { recorded: false, reason: 'spy' }; });
  return calls;
}

const runners = () => ({
  producer: async () => ({ status: 'ok', summary: 'ok' }),
  verifier: async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' }),
});

test('pause then resume() done → recorded once on resume; interventions carry pauses/resumes, and every persisted resume point keeps the counters', async () => {
  const dir = repo();
  const calls = spy();
  const orch1 = createOrchestrator({ projectDir: dir, prompt: 'x', workflowId: WF, auto: true, claude: { mock: true }, runners: runners() });
  orch1._buildWorktreeGraph = async () => { throw new Error('graphify exploded'); };
  const r1 = await orch1.run();
  const callsAfterPause = calls.length;
  const saved = readPipelineForResume(orch1.state.id);
  const orch2 = createOrchestrator({ projectDir: dir, auto: true, claude: { mock: true }, runners: runners(), resume: saved });
  const seen = [];
  orch2.on('state', (s) => {
    if (s.status !== 'running') return;
    const rp = readPipelineForResume(orch1.state.id).resumePoint;
    if (rp) seen.push(rp.interventions ?? null);
  });
  const r2 = await orch2.resume();
  await checkRows([
    { name: 'pause then resume() done → once on resume, interventions carry pauses/resumes', run: () => {
      assert.equal(r1.status, 'paused');
      assert.equal(callsAfterPause, 0, 'a pause is not terminal');
      assert.equal(r2.status, 'done');
      assert.deepEqual(calls.map((c) => c.status), ['done']);
      assert.equal(calls[0].iv.pauses, 1); assert.equal(calls[0].iv.resumes, 1);
    } },
    { name: 'every persisted resume point carries the counters (a crash-resume keeps them)', run: () => {
      assert.ok(seen.length > 1, JSON.stringify(seen));
      assert.ok(seen.slice(1).every((iv) => iv && iv.pauses === 1 && iv.resumes === 1), JSON.stringify(seen));
    } },
  ]);
});

test('gate source records the shared key; operator, local and no-source keep today\'s actor; no plain address on the record', async () => {
  const { fakeHarness } = await import('./helpers/metrics-git.mjs');
  const { sharedPersonKey } = await import('../src/core/metrics/record.mjs');
  const g = repo();
  const snapOf = async (startedBy, startedBySource, extra = {}) => {
    const h = fakeHarness({ projectDir: g, runId: 'shr00001' });
    h.state.startedBy = startedBy; h.state.startedBySource = startedBySource;
    Object.assign(h, extra);
    return snapshotFromHarness(h, { status: 'done' });
  };
  const key = sharedPersonKey('Ada@x.com');
  for (const src of ['access', 'header']) {
    const s = await snapOf('Ada@x.com', src);
    assert.equal(s.actor, `${key}@shared`);
    assert.equal(s.actorKey, key);
    assert.ok(!JSON.stringify(s).toLowerCase().includes('ada@x.com'), 'no plain sign-in address');
  }
  const op = await snapOf('Solo Operator', 'operator');
  assert.equal(op.actor, 'Solo Operator'); assert.equal(op.actorKey, null);
  const local = await snapOf('local', 'local');
  assert.equal(local.actor, 't', 'the git user'); assert.ok(local.actorKey, 'and the git key');
  const sys = await snapOf('github:ada', null);
  assert.equal(sys.actor, 'github:ada');
});

