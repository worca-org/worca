import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execSync, execFileSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { ENGINES } from './helpers/engines.mjs';
import { getDb } from '../src/core/db.mjs';
import { findPipelineRowById, readPipelineForResume, PIPELINE_COLUMNS } from '../src/core/artifacts.mjs';
import { createOrchestratorFor } from '../src/core/engine-select.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const prevControlCheckMs = process.env.WORCA_CONTROL_CHECK_MS;
process.env.WORCA_CONTROL_CHECK_MS = '25';
after(() => {
  if (prevControlCheckMs === undefined) delete process.env.WORCA_CONTROL_CHECK_MS;
  else process.env.WORCA_CONTROL_CHECK_MS = prevControlCheckMs;
});
const engine = ENGINES[0];
const okVerifier = async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' });

function gitDir() {
  const dir = tmpDir('worca-cc-stop-paused-');
  execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: dir });
  return dir;
}

async function pausedRun() {
  const dir = gitDir();
  let orch;
  orch = engine.create({
    projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true },
    runners: {
      producer: async (ctx) => {
        writeFileSync(join(orch.runCwd, 'wip.txt'), 'half done\n');
        ctx.onEvent({ type: 'session', sessionId: 'sess-wip' });
        queueMicrotask(() => orch.pause());
        return new Promise((_res, rej) => {
          const onAbort = () => { const e = new Error('aborted'); e.name = 'AbortError'; rej(e); };
          if (ctx.signal.aborted) onAbort();
          else ctx.signal.addEventListener('abort', onAbort, { once: true });
        });
      },
      verifier: okVerifier,
    },
  });
  const res = await orch.run();
  assert.equal(res.status, 'paused');
  const id = orch.state.id;
  const branch = JSON.parse(getDb().prepare('SELECT branch FROM pipelines WHERE id = ?').get(id).branch);
  return { dir, id, wt: branch.worktreeDir, feature: branch.feature, orig: orch };
}

async function stopper(dir, id) {
  const o = await createOrchestratorFor({ projectDir: dir, claude: { mock: true }, resume: readPipelineForResume(id) });
  const events = [];
  o.on('state', (s) => events.push(`state:${s.status}`));
  o.on('done', (d) => events.push(`done:${d.status}`));
  return { o, events };
}

const rowOf = (id) => getDb().prepare('SELECT status, resume_point, total_cost_usd FROM pipelines WHERE id = ?').get(id);
const stepCount = (id) => getDb().prepare('SELECT COUNT(*) n FROM pipeline_steps WHERE pipeline_id = ?').get(id).n;

test('stopPaused settles a paused run for real: row, totals, steps, branch, worktree', async () => {
  const { dir, id, wt, feature, orig } = await pausedRun();
  getDb().prepare('UPDATE pipeline_steps SET cost_usd = 1.25 WHERE rowid = (SELECT MIN(rowid) FROM pipeline_steps WHERE pipeline_id = ?)').run(id);
  getDb().prepare(`UPDATE pipelines SET total_cost_usd = 1.25, tools = '{"tool":"graphify"}', review_stats = '{"rounds":2}' WHERE id = ?`).run(id);
  const paused = findPipelineRowById(id);
  assert.deepEqual([...PIPELINE_COLUMNS.live, ...PIPELINE_COLUMNS.keptWhenNull].filter((c) => paused[c] == null), ['workspace_meta'], 'every other column has a value that a stop could lose');
  const steps = stepCount(id);
  assert.ok(steps > 0, 'the paused run has a step ledger');
  assert.ok(existsSync(wt), 'a pause keeps the worktree');

  const { o, events } = await stopper(dir, id);
  const res = await o.stopPaused('ada@example.com');

  assert.equal(res.status, 'stopped');
  const row = rowOf(id);
  assert.equal(row.status, 'stopped');
  assert.equal(row.resume_point, null, 'a stopped run is not resumable');
  assert.equal(row.total_cost_usd, 1.25, 'the saved spend survives the write-back');
  const settled = findPipelineRowById(id);
  assert.deepEqual(Object.keys(paused).filter((c) => settled[c] !== paused[c]).sort(), ['branch', 'human_hours', 'resume_point', 'status', 'updated_at'], 'every other column keeps its value');
  assert.equal(stepCount(id), steps, 'the step ledger survives the write-back');
  assert.equal(getDb().prepare('SELECT SUM(cost_usd) s FROM pipeline_steps WHERE pipeline_id = ?').get(id).s, 1.25, 'the step spend survives (I2)');
  const stepStatuses = getDb().prepare('SELECT status FROM pipeline_steps WHERE pipeline_id = ?').all(id).map((s) => s.status);
  assert.ok(stepStatuses.includes('stopped') && !stepStatuses.includes('paused'), `the parked step ends stopped, as a live stop leaves it: ${stepStatuses}`);
  const br = JSON.parse(getDb().prepare('SELECT branch FROM pipelines WHERE id = ?').get(id).branch);
  assert.equal(br.worktreeRemoved, true, 'the row records the teardown');
  assert.match(br.commit || '', /^[0-9a-f]{40}$/, 'the row records the commit on the kept branch');
  assert.ok(!events.includes('state:running'), `never running: ${events}`);
  assert.equal(events.filter((e) => e === 'done:stopped').length, 1, `one done(stopped): ${events}`);
  assert.equal(existsSync(wt), false, 'the worktree is removed');
  const kept = execFileSync('git', ['show', `${feature}:wip.txt`], { cwd: dir, encoding: 'utf8' });
  assert.equal(kept, 'half done\n', 'the work so far is committed onto the kept branch');
  const before = rowOf(id);
  await orig._persist();
  assert.deepEqual(rowOf(id), before, 'a late write from the paused harness leaves the stopped row alone');
});

test('a stop that lands while resume() waits: exactly one of them wins', async () => {
  for (const hook of ['_engineRehydrate', '_resolvePolicy']) {
    const { dir, id } = await pausedRun();
    const resumer = await createOrchestratorFor({
      projectDir: dir, claude: { mock: true }, resume: readPipelineForResume(id),
      runners: { producer: async () => ({ status: 'ok', summary: 'ok' }), verifier: okVerifier },
    });
    const { o: other } = await stopper(dir, id);
    let stopping = null;
    const orig = resumer[hook].bind(resumer);
    resumer[hook] = (...a) => {
      if (!stopping) stopping = other.stopPaused('ada').then((r) => r.status, (e) => e.code || e.message);
      return orig(...a);
    };
    const resumed = await resumer.resume().then((r) => r.status, (e) => `threw: ${e.message}`);
    const stopped = await stopping;
    const row = rowOf(id);
    if (stopped === 'stopped') {
      assert.match(resumed, /not resumable/, `the stop won, so the resume is refused (resume: ${resumed})`);
      assert.equal(row.status, 'stopped');
      assert.equal(row.resume_point, null);
    } else {
      assert.equal(stopped, 'NOT_PAUSED', `the resume won, so the stop is refused (stop: ${stopped})`);
      assert.equal(resumed, 'done');
      assert.equal(row.status, 'done');
    }
  }
});
