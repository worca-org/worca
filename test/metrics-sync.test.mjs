import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { templateWorld } from './helpers/git-dir.mjs';
import { git, makeOrigin, cloneAs, branchFiles, rejectAllPushes, pushRawMarker, useGitSandbox } from './helpers/metrics-git.mjs';
import { addProject } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import { readTeamMetricsPrefs } from '../src/core/config.mjs';
import { enableTeamMetrics, writeOutbox, listOutbox, flushSlug, metricsEvents, isNonFastForward, _testing } from '../src/core/metrics/sync.mjs';
import { _testing as teamGit } from '../src/core/team-branch.mjs';
import { readRunLedger } from '../src/core/metrics/ledger.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const skip = process.platform === 'win32' ? 'pre-receive hooks / sh not portable to win32' : false;
const CHILD = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/team-metrics/flush-child.mjs');
let root;
const homeB = tmpDir('worca-home-b-');
useGitSandbox(before, after);
useTempHome(after);
after(() => { if (root) rmSync(root, { recursive: true, force: true }); rmSync(homeB, { recursive: true, force: true }); });
afterEach(() => { teamGit.reset(); _testing.reset(); metricsEvents.removeAllListeners('changed'); });

const rec = (id, startedAt = '2026-09-15T14:30:12Z', project = 'billing-api') => ({
  v: 1, id, worca: '1.2.0', recordedAt: startedAt, startedAt, endedAt: startedAt, wallMs: 1, activeMs: 1,
  result: 'done', failure: null, workflow: null, target: { kind: 'project', project }, title: id, source: null,
  cost: { usd: 1, byPhase: {} }, agents: { count: 0, keys: [], models: [] }, steps: 0, cycles: {},
  interventions: { questions: 0, pauses: 0, resumes: 0 }, pr: null,
  git: { branch: null, head: null, base: null, filesChanged: null, insertions: null, deletions: null }, actor: null,
});

function child(args, env) {
  return new Promise((res, rej) => {
    const c = spawn(process.execPath, [CHILD, JSON.stringify(args)], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('error', rej);
    c.on('exit', (code) => {
      if (code !== 0) return rej(new Error(`child exited ${code}: ${out}`));
      try { res(JSON.parse(out)); } catch (err) { rej(new Error(`child printed non-JSON: ${out}`)); }
    });
  });
}

let billingBare, billingA, billingB;
before(async () => {
  root = templateWorld('metrics-billing', (r) => { cloneAs(r, 'machineA', makeOrigin(r, 'billing-api'), 'billing-api'); }, 'metrics-sync');
  billingBare = join(root, 'remotes', 'billing-api.git');
  billingA = join(root, 'machineA', 'billing-api');
  await addProject({ name: 'billing-api', path: billingA });
  await enableTeamMetrics(billingA, { mode: 'here' });
  billingB = cloneAs(root, 'machineB', billingBare, 'billing-api');
  await child({ op: 'add-enable', name: 'billing-api', dir: billingB }, { WORCA_HOME: homeB });
});

async function recordingProject(name, config = { schema: 1 }) {
  const bare = join(root, 'remotes', `${name}.git`);
  git(root, 'init', '--bare', '-q', bare);
  pushRawMarker(root, bare, config);
  const dir = cloneAs(root, 'machineA', bare, name);
  await addProject({ name, path: dir });
  return { bare, dir };
}

test('two outboxes flushed from two worktrees in interleaved order both land without conflict (reset-and-retry)', { skip }, async () => {
  await writeOutbox('billing-api', rec('runA0001'));
  let hookRan = 0;
  const res = await flushSlug('billing-api', {
    sleep: async () => {},
    hooks: {
      beforePush: async ({ attempt }) => {
        if (attempt !== 1) return;
        hookRan++;
        const b = await child({ op: 'write-flush', dir: billingB, slug: 'billing-api', record: rec('runB0001', '2026-09-15T15:19:00Z') }, { WORCA_HOME: homeB });
        assert.equal(b.ok, true, JSON.stringify(b));
      },
    },
  });
  assert.equal(hookRan, 1);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.attempts, 2, 'first push rejected non-fast-forward, second after fetch+reset+re-copy');
  const files = branchFiles(billingBare);
  assert.ok(files.includes('.worca-metrics/runs/2026/09/20260915T143012Z-runA0001.jsonl'));
  assert.ok(files.includes('.worca-metrics/runs/2026/09/20260915T151900Z-runB0001.jsonl'));
  assert.deepEqual(await listOutbox('billing-api'), []);
  assert.equal(readRunLedger('runA0001').state, 'recorded');
});

test('a rejected push (pre-receive hook) leaves the outbox intact and surfaces stderr + hint', { skip }, async () => {
  const bare = makeOrigin(root, 'device-registry');
  const dir = cloneAs(root, 'machineA', bare, 'device-registry');
  await addProject({ name: 'device-registry', path: dir });
  await enableTeamMetrics(dir, { mode: 'here' });
  rejectAllPushes(bare);
  await writeOutbox('device-registry', rec('runR0001', '2026-09-15T14:30:12Z', 'device-registry'));
  const events = [];
  metricsEvents.on('changed', (e) => events.push(e));
  const res = await flushSlug('device-registry', { sleep: async () => {} });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'PUSH_REJECTED');
  assert.match(res.stderr, /protected branch hook declined/);
  assert.deepEqual(await listOutbox('device-registry'), ['20260915T143012Z-runR0001.jsonl']);
  assert.match(readTeamMetricsPrefs(projectKey(dir)).lastError, /protected branch hook declined/);
  assert.ok(events.some((e) => e.action === 'flush-failed'));
  assert.equal(isNonFastForward(res.stderr), false);
});

test('a record git leaves out of the commit is not counted as pushed: it stays in the outbox', { skip }, async () => {
  await recordingProject('left-out');
  const name = await writeOutbox('left-out', rec('runL0001'));
  teamGit.setGit(async (cwd, args, opts) => (args[0] === 'add' ? { ok: true, code: 0, stdout: '', stderr: '' } : teamGit.defaultGit(cwd, args, opts)));
  assert.equal((await flushSlug('left-out')).code, 'COMMIT_FAILED');
  assert.deepEqual(await listOutbox('left-out'), [name]);
});

