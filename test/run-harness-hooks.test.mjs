import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

import { useTempHome } from './helpers/temp-home.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { createPipeline, readPipelineForResume } from '../src/core/artifacts.mjs';
import { currentBillTo, currentOwner, withBillTo } from '../src/core/billing.mjs';
import { controlCheckIntervalMs } from '../src/core/pipeline-commands.mjs';
import { RunHarness } from '../src/core/run-harness.mjs';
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

beforeEach(() => { _resetForTests(); });

const quick = { prompt: 'demo', claude: { mock: true }, auto: true };
const demo = () => new StubEngine({ ...quick, workMode: 'none', pipelineId: randomUUID().slice(0, 8) });
const rowOf = (id) => getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(id);
const PREFLIGHT = { stepKey: 'x:preflight:1' };

async function resumedLegacyRun() {
  const projectDir = await makeRepo();
  const p = await createPipeline(projectDir, { promptText: 'demo', sourceType: 'prompt', startedBy: 'ada@example.com' });
  getDb().prepare("UPDATE pipelines SET status = 'paused', resume_point = ? WHERE id = ?").run(JSON.stringify({ version: 99, pipelineDir: p.dir }), p.id);
  return new StubEngine({ projectDir, claude: { mock: true }, auto: true, resume: readPipelineForResume(p.id) });
}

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

