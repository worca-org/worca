import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { getDb } from '../src/core/db.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { GRAPH_PR_FIX_WORKFLOW } from '../src/core/graph/builtin-workflows.mjs';
import { createFakeE2b } from '../src/core/exec-env/e2b-fake.mjs';
import { _setE2bForTests } from '../src/core/exec-env/e2b-sdk.mjs';
import { _resetSlotsForTests } from '../src/core/exec-env/slots.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'e2b mode is POSIX-only' : false, timeout: 180_000 };
const CLI = resolve(fileURLToPath(import.meta.url), '..', '..', 'src', 'cli', 'worca-cc.mjs');
const home = useTempHome(after, 'worca-e2b-pipeline-home-');
const userHome = tmpDir('worca-e2b-pipeline-user-');
const prevEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL };
const realGitConfig = join(process.env.HOME || '', '.gitconfig');
before(() => {
  if (!process.env.GIT_CONFIG_GLOBAL && existsSync(realGitConfig)) process.env.GIT_CONFIG_GLOBAL = realGitConfig;
  process.env.HOME = userHome; process.env.USERPROFILE = userHome;
});
after(() => {
  for (const [k, v] of Object.entries(prevEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  _setE2bForTests(null);
  rmSync(userHome, { recursive: true, force: true });
});
const scratch = []; after(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = (p) => { const d = tmpDir(p); scratch.push(d); return d; };

function freshRepo() {
  const dir = templateRepo('e2b-pipeline-repo', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' } });
  scratch.push(dir);
  return dir;
}
const rowOf = (id) => getDb().prepare('SELECT id, status, outcome, branch, resume_point FROM pipelines WHERE id = ?').get(id);
const newestRow = () => getDb().prepare('SELECT id, status, outcome, branch, resume_point FROM pipelines ORDER BY started_at DESC, rowid DESC LIMIT 1').get();
const fakeEvents = () => {
  const f = join(worcaHome(), 'tmp', 'e2b-fake', 'events.ndjson');
  return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
function useFake() {
  const fake = createFakeE2b({ root: tmp('worca-e2b-fake-') });
  _setE2bForTests(fake);
  _resetSlotsForTests();
  return fake;
}
const ofType = (fake, type) => fake.events.filter((e) => e.type === type);
let askWorkflow = null;
async function askingWorkflow() {
  if (askWorkflow) return askWorkflow;
  const d = GRAPH_PR_FIX_WORKFLOW;
  await writeGraphWorkflow({ id: 'wf_e2b_ask', name: 'E2B ask', domain: d.domain,
    nodes: d.nodes.map((n) => (n.id === 'n_impl' ? { ...n, config: { ...n.config, askQuestions: true } } : n)), wires: d.wires });
  askWorkflow = 'wf_e2b_ask';
  return askWorkflow;
}

test('CLI end to end: one sandbox per run, the agents\' code reaches the local branch, and the pre-commit hook of the repo never runs here', POSIX, () => {
  const repo = freshRepo();
  const marker = join(tmp('worca-e2b-hook-'), 'ran');
  writeFileSync(join(repo, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [CLI, '--project', repo, '--prompt', 'demo task', '--yes', '--exec-env', 'e2b'],
    { env: { ...process.env, WORCA_HOME: home, WORCA_MOCK: '1', HOME: userHome, USERPROFILE: userHome }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const row = newestRow();
  assert.equal(row.status, 'done');
  assert.equal(JSON.parse(row.outcome).execEnv, 'e2b');
  const ev = fakeEvents();
  assert.equal(ev.filter((e) => e.type === 'create').length, 1, 'one sandbox per run');
  assert.equal(ev.find((e) => e.type === 'create').metadata.worcaRunId, row.id);
  assert.equal(ev.filter((e) => e.type === 'kill').length, 1, 'killed at teardown');
  assert.ok(!existsSync(join(worcaHome(), 'tmp', 'e2b-fake', ev[0].sandboxId)), 'no sandbox dir left');
  assert.ok(!existsSync(join(worcaHome(), 'tmp', 'e2b', row.id)), 'no scratch dir left');
  const branch = JSON.parse(row.branch).feature;
  assert.match(execFileSync('git', ['-C', repo, 'show', `${branch}:src/feature.mjs`], { encoding: 'utf8' }), /\S/);
  assert.equal(existsSync(marker), false, 'the commit was made with hooks off');
});

test('a lost sandbox fails the run cleanly: no retry, no recovery, no pause; earlier outputs stay', POSIX, async () => {
  const fake = useFake();
  const orch = createOrchestrator({ projectDir: freshRepo(), workflowId: GRAPH_PR_FIX_WORKFLOW.id, prompt: 'loss in e2b', auto: true,
    claude: { mock: true }, execEnv: 'e2b' });
  let recovered = 0;
  const recover = orch._recover.bind(orch);
  orch._recover = (...a) => { recovered += 1; return recover(...a); };
  let killed = false; let firstOutputs = [];
  orch.on('state', (st) => {
    const done = (st.steps || []).filter((s) => s.status === 'done');
    if (!killed && orch.execEnv && done.length) {
      killed = true;
      firstOutputs = readdirSync(orch.pipeline.dir);
      fake.Sandbox.kill(orch.execEnv.sandboxId);
    }
  });
  const r = await orch.run();
  assert.equal(r.status, 'error');
  assert.equal(recovered, 0, 'no recovery prompt or retry');
  assert.ok(firstOutputs.length > 0);
  for (const f of firstOutputs) assert.ok(existsSync(join(orch.pipeline.dir, f)), f);
});

test('max wait: an unanswered ask releases the sandbox and PAUSES the run; resume continues in a fresh sandbox', POSIX, async () => {
  const fake = useFake();
  const repo = freshRepo();
  const orch = createOrchestrator({ projectDir: repo, workflowId: await askingWorkflow(), prompt: 'max wait in e2b',
    claude: { mock: true }, execEnv: 'e2b' });
  orch._execEnvMaxWaitMs = () => 50;
  const r = await orch.run();
  assert.equal(r.status, 'paused', r.error);
  const st = orch.getState();
  assert.equal(st.pauseReason, 'error');
  assert.equal(orch.pendingQuestion, null);
  const first = ofType(fake, 'create')[0].sandboxId;
  assert.ok(ofType(fake, 'kill').some((e) => e.sandboxId === first), 'the parked sandbox was released');
  const saved = readPipelineForResume(st.id);
  assert.deepEqual(saved.resumePoint.execEnv, { kind: 'e2b' }, 'the resume point names no sandbox to reconnect to');
  const orch2 = createOrchestrator({ projectDir: repo, auto: true, claude: { mock: true }, resume: saved });
  const r2 = await orch2.resume();
  assert.equal(r2.status, 'done', r2.error);
  assert.equal(ofType(fake, 'create').length, 2, 'the resume created a fresh sandbox');
});

async function pausedRun(fake, repo, { beforePause = () => {} } = {}) {
  const orch = createOrchestrator({ projectDir: repo, workflowId: GRAPH_PR_FIX_WORKFLOW.id, prompt: 'pause in e2b', auto: true,
    claude: { mock: true }, execEnv: 'e2b' });
  let paused = false;
  orch.on('state', (st) => {
    if (!paused && orch.execEnv && (st.steps || []).some((s) => s.status === 'done')) { paused = true; beforePause(orch); orch.pause(); }
  });
  const r = await orch.run();
  assert.equal(r.status, 'paused', r.error);
  return orch.getState().id;
}

test('pause parks the sandbox; resume reconnects to it and finishes with one sandbox', POSIX, async () => {
  const fake = useFake();
  const repo = freshRepo();
  const id = await pausedRun(fake, repo);
  const saved = readPipelineForResume(id);
  assert.equal(saved.resumePoint.execEnv.kind, 'e2b');
  assert.equal(saved.resumePoint.execEnv.sandboxId, ofType(fake, 'create')[0].sandboxId);
  assert.ok(ofType(fake, 'setTimeout').some((e) => e.ms === 240 * 60_000), 'parked at max wait');
  assert.equal(fake.live.size, 1, 'the paused run keeps its sandbox');
  const orch2 = createOrchestrator({ projectDir: repo, auto: true, claude: { mock: true }, resume: saved });
  const r = await orch2.resume();
  assert.equal(r.status, 'done', r.error);
  assert.ok(ofType(fake, 'connect').some((e) => e.sandboxId === saved.resumePoint.execEnv.sandboxId));
  assert.equal(ofType(fake, 'create').length, 1);
  assert.equal(fake.live.size, 0);
  assert.equal(JSON.parse(rowOf(id).outcome).execEnv, 'e2b');
});

