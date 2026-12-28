import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

import { useTempHome } from './helpers/temp-home.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { claimForResume, createPipeline, readPipelineForResume } from '../src/core/artifacts.mjs';
import { currentBillTo, currentOwner, withBillTo } from '../src/core/billing.mjs';
import { controlCheckIntervalMs } from '../src/core/pipeline-commands.mjs';
import { RunHarness } from '../src/core/run-harness.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);

const dirs = [];
after(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }).catch(() => {}); });

async function makeRepo() {
  const dir = tmpDir('worca-harness-');
  dirs.push(dir);
  await writeFile(join(dir, 'README.md'), '# demo\n', 'utf8');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: dir });
  return dir;
}

class StubEngine extends RunHarness {
  constructor(opts) {
    super(opts);
    this.calls = { topology: 0, engineRun: [], prePause: 0, rehydrate: [] };
    this.agentKeys = opts.agentKeys || new Set(['planner']);
  }
  async _resolveTopology(registry) {
    this.calls.topology += 1;
    this.calls.registryKeys = Object.keys(registry).length;
    return {
      manifest: { version: 99, steps: [{ kind: 'stub' }], feedbacks: [] },
      agentKeys: this.agentKeys,
      workflow: { id: 'wf_stub', name: 'Stub' },
    };
  }
  async _engineRun(args) {
    this.calls.engineRun.push(args);
    this._checkPause();
    return 'done';
  }
  _enginePrePausePoint() { this.calls.prePause += 1; return { version: 99, kind: 'stub-boundary' }; }
  _engineRehydrate(rp) {
    this.calls.rehydrate.push(rp);
    if (rp.version !== 99) throw new Error(`stub: unsupported resume point version ${rp.version}`);
    return {
      checkpointRef: 'ref-from-hook',
      memberWorktrees: [{ projectKey: 'k', worktreeDir: '/nope', graphInstruction: 'gi' }],
      plan: { marker: 'frozen' },
      audit: 'Pipeline **resumed** (stub).',
    };
  }
}

const auditOf = (id) => getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ? ORDER BY id')
  .all(id).map((r) => r.text).join('\n');

beforeEach(() => { _resetForTests(); });

test('the base implements _bookend and _initRunners (no engine needed)', () => {
  const h = new RunHarness({ projectDir: process.cwd() });
  const execs = [];
  h.on('exec', (p) => execs.push(p));
  h.on('phase', () => assert.fail('the phase event died with the v1 engine'));
  h._bookend('preflight', 'start');
  h._bookend('preflight', 'done');
  assert.deepEqual(execs, [
    { nodeId: 'preflight', executionId: 'x:preflight:1', kind: 'cycle', ordinal: 1, status: 'start', agentKey: null, trigger: { wireIds: [], freshPorts: [] } },
    { nodeId: 'preflight', executionId: 'x:preflight:1', kind: 'cycle', ordinal: 1, status: 'done', agentKey: null, trigger: { wireIds: [], freshPorts: [] } },
  ]);
  assert.equal(h.state.steps.length, 1);
  assert.equal(h.state.steps[0].key, 'x:preflight:1');
  assert.equal(h.state.steps[0].executionId, 'x:preflight:1', 'persisted as execution_id');
  assert.equal(h.state.steps[0].status, 'done');
  assert.equal(h._runners, undefined, 'the base installs no runner registry');
});

test('run(): an unresolved agent key (§9.4 message) or a topology bag missing `workflow` fails before the engine runs', async () => {
  await checkRows([
    { name: '_preflightAgentKeys gates on a key SET, with the §9.4 message', run: () => {
      const h = new RunHarness({ projectDir: process.cwd() });
      h.registry = { planner: {}, reviewer: {} };
      h._preflightAgentKeys(new Set(['planner', 'reviewer']));
      assert.throws(
        () => h._preflightAgentKeys(new Set(['planner', 'ghost'])),
        /Preflight failed: 1 workflow agent key\(s\) do not resolve:\n {2}- agent "ghost" is not installed \(removed plugin\?\)/,
      );
    } },
    { name: 'run(): a key the registry does not know fails preflight through the hook set', run: async () => {
      _resetForTests();
      const dir = await makeRepo();
      const orch = new StubEngine({
        projectDir: dir, prompt: 'demo', claude: { mock: true }, auto: true,
        agentKeys: new Set(['planner', 'ghostAgent']),
      });
      const res = await orch.run();
      assert.equal(res.status, 'error');
      assert.match(res.error, /agent "ghostAgent" is not installed/);
      assert.equal(orch.calls.engineRun.length, 0, 'the engine never ran');
    } },
    { name: 'run(): a topology bag missing `workflow` fails AT THE SEAM, before the engine runs', run: async () => {
      _resetForTests();
      const dir = await makeRepo();
      const orch = new StubEngine({ projectDir: dir, prompt: 'demo', claude: { mock: true }, auto: true });
      orch._resolveTopology = async () => ({ manifest: { version: 99, steps: [], feedbacks: [] }, agentKeys: new Set(['planner']) });
      const res = await orch.run();
      assert.equal(res.status, 'error');
      assert.match(res.error, /engine hook contract: _resolveTopology/);
      assert.equal(orch.calls.engineRun.length, 0, 'the engine never ran');
    } },
  ]);
});

test('run(): the topology hook stamps state.stepper, feeds the preflight gate and the bookends bracket the engine', async () => {
  const dir = await makeRepo();
  const orch = new StubEngine({ projectDir: dir, prompt: 'demo task', claude: { mock: true }, auto: true });
  const seen = { stepperAt: -1, phases: [] };
  orch.on('state', (s) => { if (seen.stepperAt < 0 && s.stepper) seen.stepperAt = seen.phases.length; });
  orch.on('exec', (p) => seen.phases.push(`${p.nodeId}:${p.status}`));
  const res = await orch.run();
  assert.equal(res.status, 'done');
  assert.equal(orch.calls.topology, 1);
  assert.ok(orch.calls.registryKeys > 0, 'the base loads the registry and hands it to the hook');
  assert.deepEqual(orch.state.stepper, { version: 99, steps: [{ kind: 'stub' }], feedbacks: [] });
  assert.equal(seen.stepperAt, 0, 'stepper is stamped before the first exec event');
  assert.deepEqual(seen.phases, ['preflight:start', 'preflight:done', 'done:done']);
  assert.deepEqual(orch.calls.engineRun, [{ resume: null }]);
  assert.equal(orch.state.steps.at(-1).key, 'x:done:1');
  assert.match(auditOf(orch.pipeline.id), /Workflow: \*\*Stub\*\* \(wf_stub\)\./, 'the audit line comes from topology.workflow');
});

test('run(): a pause requested during preflight lands on _enginePrePausePoint and is what resume() will read back', async () => {
  const dir = await makeRepo();
  const orch = new StubEngine({ projectDir: dir, prompt: 'demo', claude: { mock: true }, auto: true });
  orch.on('exec', (p) => { if (p.nodeId === 'preflight' && p.status === 'done') assert.equal(orch.pause(), true); });
  const res = await orch.run();
  assert.equal(res.status, 'paused');
  assert.equal(orch.calls.prePause, 1, 'the engine decided the pre-engine resume point');
  const { interventions, ...rp } = orch.state.resumePoint;
  assert.deepEqual(rp, { version: 99, kind: 'stub-boundary' });
  assert.equal(interventions.pauses, 1);
  const row = getDb().prepare('SELECT status, resume_point FROM pipelines WHERE id = ?').get(orch.state.id);
  assert.equal(row.status, 'paused');
  assert.equal(JSON.parse(row.resume_point).kind, 'stub-boundary', 'persisted through _completePaused');
});

test('run(): a throw AFTER createPipeline pauses on the pre-engine point with reason error (never status error)', async () => {
  const dir = await makeRepo();
  const orch = new StubEngine({ projectDir: dir, prompt: 'demo', claude: { mock: true }, auto: true });
  orch._setupRunRoot = async () => { throw new Error('disk full'); };
  const errors = [];
  orch.on('error', (e) => errors.push(e));
  const res = await orch.run();
  assert.equal(res.status, 'paused', JSON.stringify(res));
  assert.equal(res.reason, 'error');
  assert.equal(res.detail, 'disk full');
  assert.equal(errors.length, 0, "a converted failure emits no 'error' event");
  assert.equal(orch.calls.prePause, 1, 'the engine decided the pre-engine resume point (the base hook default _engineLastPoint() is null)');
  assert.equal(orch.calls.engineRun.length, 0, 'the engine never ran');
  const rp = orch.state.resumePoint;
  assert.equal(rp.kind, 'stub-boundary');
  assert.equal(rp.snapshot, null);
  assert.equal(rp.pauseReason, 'error');
  assert.equal(rp.pauseDetail, 'disk full');
  assert.equal(rp.setupIncomplete, true, 'resume() must replay the setup');
  const row = getDb().prepare('SELECT status, resume_point FROM pipelines WHERE id = ?').get(orch.state.id);
  assert.equal(row.status, 'paused');
  assert.equal(JSON.parse(row.resume_point).pauseReason, 'error', 'persisted through _completePaused');
  assert.match(auditOf(orch.state.id), /Pipeline \*\*paused\*\*: disk full/);
  assert.doesNotMatch(auditOf(orch.state.id), /Pipeline \*\*error\*\*/);
});

test('run(): a step that failed is saved as paused, with the steps skipped because of it: a resume runs them again', async () => {
  const orch = new StubEngine({ projectDir: await makeRepo(), prompt: 'demo', claude: { mock: true }, auto: true });
  orch._engineRun = async () => {
    orch.state.resumePoint = { version: 99, kind: 'stub-boundary', snapshot: { execs: [
      { id: 'x:plan:1', status: 'done' }, { id: 'x:build:1', status: 'error', error: 'boom' }, { id: 'x:review:1', status: 'skipped' }] } };
    throw new Error('boom');
  };
  assert.equal((await orch.run()).status, 'paused');
  const { resume_point: saved } = getDb().prepare('SELECT resume_point FROM pipelines WHERE id = ?').get(orch.state.id);
  assert.deepEqual(JSON.parse(saved).snapshot.execs,
    [{ id: 'x:plan:1', status: 'done' }, { id: 'x:build:1', status: 'paused' }, { id: 'x:review:1', status: 'paused' }]);
});

test('resume(): a failure after the resumed run has moved on is saved at the newer point, not at the one it was resumed from', async () => {
  const dir = await makeRepo();
  const p = await createPipeline(dir, { promptText: 'demo', sourceType: 'prompt' });
  getDb().prepare("UPDATE pipelines SET status = 'paused' WHERE id = ?").run(p.id);
  const point = (id, status) => ({ version: 99, kind: 'stub-boundary', stepIndex: 0, pipelineDir: p.dir, snapshot: { execs: [{ id, status }] } });
  const orch = new StubEngine({
    projectDir: dir, claude: { mock: true }, auto: true,
    resume: {
      row: { id: p.id, status: 'paused', archived_at: null, title: 'demo', started_at: new Date().toISOString(), prompt: 'demo', stepper: null, tools: null, branch: null, base_name: 'demo', date_prefix: '01-01-26', workspace_meta: null },
      resumePoint: point('x:plan:1', 'paused'), steps: [],
    },
  });
  orch._engineLastPoint = () => point('x:build:1', 'done');
  orch._finishDone = async () => { orch.state.resumePoint = null; throw new Error('the results could not be written'); };
  assert.equal((await orch.resume()).status, 'paused');
  assert.deepEqual(orch.state.resumePoint.snapshot.execs, [{ id: 'x:build:1', status: 'done' }]);
});

test('resume(): the shell consumes the _engineRehydrate bag and never reads rp.bus', async () => {
  const dir = await makeRepo();
  const p = await createPipeline(dir, { promptText: 'demo', sourceType: 'prompt' });
  getDb().prepare("UPDATE pipelines SET status = 'paused' WHERE id = ?").run(p.id);
  const rp = {
    version: 99, kind: 'stub-boundary', stepIndex: 0, pipelineDir: p.dir,
    stepModels: null, workflowId: 'wf_stub', guardrailsId: 'permissive', toolInstruction: '',
    bus: { code: { baseRef: 'POISON' } },
  };
  const row = {
    id: p.id, status: 'paused', archived_at: null, title: 'demo', started_at: new Date().toISOString(),
    prompt: 'demo', stepper: null, tools: null, branch: null, base_name: 'demo',
    date_prefix: '01-01-26', workspace_meta: null,
  };
  const orch = new StubEngine({
    projectDir: dir, claude: { mock: true }, auto: true,
    resume: { row, resumePoint: rp, steps: [] },
  });
  const res = await orch.resume();
  assert.equal(res.status, 'done');
  assert.equal(orch.checkpointRef, 'ref-from-hook');
  assert.deepEqual(orch.calls.rehydrate, [rp]);
  assert.equal(orch.calls.engineRun.length, 1);
  assert.equal(orch.calls.engineRun[0].resume, rp);
  assert.deepEqual(orch.calls.engineRun[0].rehydrated.plan, { marker: 'frozen' });
  assert.deepEqual(
    Object.keys(orch.calls.engineRun[0].rehydrated).sort(),
    ['audit', 'checkpointRef', 'memberWorktrees', 'plan'],
  );
  assert.match(auditOf(p.id), /Pipeline \*\*resumed\*\* \(stub\)\./, 'the resume audit line is the rehydrate bag\'s');
});

test('resume(): a foreign resume point is rejected by the hook, and a rehydrate bag missing `audit` fails at the seam', async () => {
  await checkRows([
    { name: 'resume(): a foreign resume point is rejected BY THE HOOK, not by the shell', run: async () => {
      const dir = await makeRepo();
      const p = await createPipeline(dir, { promptText: 'demo', sourceType: 'prompt' });
      const orch = new StubEngine({
        projectDir: dir, claude: { mock: true }, auto: true,
        resume: {
          row: { id: p.id, status: 'paused', archived_at: null, title: 't', started_at: null, prompt: '', stepper: null, tools: null, branch: null, base_name: 'b', date_prefix: 'd', workspace_meta: null },
          resumePoint: { version: 1, kind: 'boundary', pipelineDir: p.dir },
          steps: [],
        },
      });
      await assert.rejects(() => orch.resume(), /stub: unsupported resume point version 1/);
    } },
    { name: 'resume(): a rehydrate bag missing `audit` fails AT THE SEAM, before anything is rehydrated', run: async () => {
      _resetForTests();
      const dir = await makeRepo();
      const p = await createPipeline(dir, { promptText: 'demo', sourceType: 'prompt' });
      const orch = new StubEngine({
        projectDir: dir, claude: { mock: true }, auto: true,
        resume: {
          row: { id: p.id, status: 'paused', archived_at: null, title: 't', started_at: null, prompt: '', stepper: null, tools: null, branch: null, base_name: 'b', date_prefix: 'd', workspace_meta: null },
          resumePoint: { version: 99, kind: 'stub-boundary', stepIndex: 0, pipelineDir: p.dir },
          steps: [],
        },
      });
      orch._engineRehydrate = () => ({ checkpointRef: null, memberWorktrees: [], plan: null });
      await assert.rejects(() => orch.resume(), /engine hook contract: _engineRehydrate/);
      assert.equal(orch.calls.engineRun.length, 0, 'the engine never ran');
    } },
  ]);
});

const quick = { prompt: 'demo', claude: { mock: true }, auto: true };
const demo = () => new StubEngine({ ...quick, workMode: 'none', pipelineId: randomUUID().slice(0, 8) });
function folderDemo() {
  const projectDir = tmpDir('worca-harness-folder-');
  dirs.push(projectDir);
  return new StubEngine({ ...quick, workMode: 'folder', projectDir });
}
const rowOf = (id) => getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(id);
const stopNow = (orch) => { orch.stop(); orch._checkAbort(); };
const PREFLIGHT = { stepKey: 'x:preflight:1' };

async function resumedLegacyRun() {
  const projectDir = await makeRepo();
  const p = await createPipeline(projectDir, { promptText: 'demo', sourceType: 'prompt', startedBy: 'ada@example.com' });
  getDb().prepare("UPDATE pipelines SET status = 'paused', resume_point = ? WHERE id = ?").run(JSON.stringify({ version: 99, pipelineDir: p.dir }), p.id);
  return new StubEngine({ projectDir, claude: { mock: true }, auto: true, resume: readPipelineForResume(p.id) });
}

test('a listener that throws does not stop the run', async () => {
  const orch = demo();
  for (const event of ['state', 'exec', 'log', 'done']) orch.on(event, () => { throw new Error('the page broke'); });
  assert.equal((await orch.run()).status, 'done');
});

test('a run stays done when the report to its task source throws', async () => {
  const orch = demo();
  const report = orch._reportToSource.bind(orch);
  orch._reportToSource = async (event) => {
    if (event) return report(event);
    const mine = orch.pipeline;
    orch.pipeline = { dir: mine.dir, get id() { throw new Error('the database is busy'); } };
    try { return await report(); } finally { orch.pipeline = mine; }
  };
  assert.equal((await orch.run()).status, 'done');
  assert.equal(rowOf(orch.state.id).status, 'done');
});

test('a stopped run announces its end even when its results cannot be made', async () => {
  await checkRows([
    { name: 'results.json cannot be written', breaks: async (orch) => { await mkdir(join(orch.pipeline.dir, 'results.json')); } },
    { name: 'the last memory changes cannot be shown', breaks: async (orch) => { orch.memory = {}; orch._memoryFrame = () => { throw new Error('no frame'); }; } },
  ].map(({ name, breaks }) => ({ name, run: async () => {
    const orch = folderDemo();
    const ends = [];
    orch.on('done', (d) => ends.push(d.status));
    orch._engineRun = async () => { await writeFile(join(orch.workDir, 'work.txt'), 'x\n'); await breaks(orch); stopNow(orch); };
    assert.equal((await orch.run()).status, 'stopped');
    assert.deepEqual(ends, ['stopped']);
  } })));
});

test('a stop that cuts the sync of a sandbox step short still has its last change in the results', async () => {
  const orch = folderDemo();
  orch._engineRun = async () => {
    const bring = () => writeFile(join(orch.workDir, 'last.txt'), 'x\n');
    orch.execEnv = { fatalError: () => null, syncBack: bring, close: async () => {} };
    stopNow(orch);
  };
  assert.equal((await orch.run()).status, 'stopped');
  const { newFiles } = JSON.parse(await readFile(join(orch.pipeline.dir, 'results.json'), 'utf8'));
  assert.deepEqual(newFiles.map((f) => f.path), ['last.txt']);
});

test('a stop that comes after another process resumed the paused run does not report that run as stopped', async () => {
  const orch = demo();
  orch._engineRun = async () => { orch.pause(); orch._checkPause(); };
  const ends = [];
  orch.on('done', (d) => ends.push(d.status));
  const audit = orch._auditAction.bind(orch);
  orch._auditAction = async (...a) => { await audit(...a); assert.equal(claimForResume(orch.state.id), true); orch.stop('ada'); };
  assert.equal((await orch.run()).status, 'paused');
  assert.deepEqual(ends, ['paused']);
  assert.equal(rowOf(orch.state.id).status, 'running');
});

test('a cost the spend ledger refuses is still saved on the run, and the run goes on', async () => {
  const orch = demo();
  orch._engineRun = async () => {
    getDb().exec("CREATE TEMP TRIGGER ledger_full BEFORE INSERT ON cost_ledger BEGIN SELECT RAISE(ABORT, 'the disk is full'); END");
    try { orch._onAgentEvent('planner', { type: 'result', costUsd: 0.25, text: '' }, PREFLIGHT); } finally { getDb().exec('DROP TRIGGER ledger_full'); }
    assert.equal(rowOf(orch.state.id).total_cost_usd, 0.25);
    return 'done';
  };
  assert.equal((await orch.run()).status, 'done');
});

test('the session of a step is in its row as soon as the agent has one, before the step ends', async () => {
  const orch = demo();
  let saved = null;
  orch._engineRun = async () => {
    orch._onAgentEvent('planner', { type: 'session', sessionId: 'sess-1' }, PREFLIGHT);
    saved = readPipelineForResume(orch.state.id).steps.find((s) => s.key === PREFLIGHT.stepKey).sessionId;
    return 'done';
  };
  assert.equal((await orch.run()).status, 'done');
  assert.equal(saved, 'sess-1');
});

test('a control check that throws does not end the process: the next one still runs', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const orch = new StubEngine({ projectDir: process.cwd() });
  orch.pipeline = { id: 'aaaa0001' };
  let checks = 0;
  orch._checkControlSlot = () => { checks += 1; throw new Error('database is locked'); };
  orch._startHeartbeat();
  try { t.mock.timers.tick(2 * controlCheckIntervalMs()); } finally { orch._stopHeartbeat(); }
  assert.equal(checks, 2);
});

test('resume(): a run another person resumes is billed to that person, and its agents run as the one who started it', async () => {
  const orch = await resumedLegacyRun();
  let who = null;
  orch._engineRun = async () => { who = { bill: currentBillTo(), agents: currentOwner() }; return 'done'; };
  assert.equal((await withBillTo('grace@example.com', () => orch.resume())).status, 'done');
  assert.deepEqual(who, { bill: 'grace@example.com', agents: 'ada@example.com' });
});

test('resume(): a legacy run asks what this Claude Code can do before its agents start', async () => {
  const orch = await resumedLegacyRun();
  let asked = false; let askedAtStart = null;
  orch._recordCapabilities = async () => { asked = true; };
  orch._engineRun = async () => { askedAtStart = asked; return 'done'; };
  assert.equal((await orch.resume()).status, 'done');
  assert.equal(askedAtStart, true);
});

test('resume(): the row says running while the setup is done again, so a crash in it can be resumed', async () => {
  const first = demo();
  first._setupRunRoot = async () => { throw new Error('disk full'); };
  assert.equal((await first.run()).status, 'paused');
  const orch = new StubEngine({ claude: { mock: true }, auto: true, resume: readPipelineForResume(first.state.id) });
  const seen = [];
  const build = orch._buildWorktreeGraph.bind(orch);
  orch._buildWorktreeGraph = async () => { await orch._persist(); seen.push(rowOf(orch.state.id).status); return build(); };
  assert.equal((await orch.resume()).status, 'done');
  assert.deepEqual(seen, ['running']);
});
