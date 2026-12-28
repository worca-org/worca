import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync, mkdirSync, renameSync } from 'node:fs';
import { join, basename, delimiter } from 'node:path';
import { spawnSync } from 'node:child_process';

import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readPipelineForResume } from '../src/core/artifacts.mjs';
import { projectKey } from '../src/core/store.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { deletePipeline } from '../src/core/pipeline-delete.mjs';
import { markTerminal } from '../src/core/failure-policy.mjs';
import { deriveBranchName } from '../src/core/naming.mjs';
import { _testing as gitSync } from '../src/core/git-sync.mjs';
import { getDb } from '../src/core/db.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { checkoutRun } from '../src/core/checkout.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { templateWorld } from './helpers/git-dir.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withEnv } from './helpers/with-env.mjs';

useTempHome(after);

const scratch = tmpDir('worca-cc-rhs-');
const envKeys = ['HOME', 'USERPROFILE', 'WORCA_RUN_ROOT', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'];
const prevEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
writeFileSync(join(scratch, 'gitconfig'), '[user]\n\tname = t\n\temail = t@t\n[init]\n\tdefaultBranch = dev\n');
process.env.HOME = scratch;
process.env.USERPROFILE = scratch;
process.env.WORCA_RUN_ROOT = 'legacy';
process.env.GIT_CONFIG_GLOBAL = join(scratch, 'gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
after(() => {
  for (const k of envKeys) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  rmSync(scratch, { recursive: true, force: true });
});

let fetches = 0;
let fetchDelayMs = 0;
function installRunner() {
  gitSync.setRunner(async (args, o) => {
    if (args[0] === 'fetch') {
      fetches += 1;
      if (fetchDelayMs) await new Promise((r) => setTimeout(r, fetchDelayMs));
    }
    return gitSync.defaultRun(args, o);
  });
}
installRunner();
afterEach(() => { gitSync.reset(); fetches = 0; fetchDelayMs = 0; installRunner(); });
function fetchesUntilDone(orch) {
  const box = { n: null };
  orch.on('done', () => { box.n = fetches; });
  return box;
}
after(() => gitSync.reset());

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} (${cwd}): ${r.stderr}`);
  return r.stdout.trim();
}
const sha = (cwd, ref) => git(cwd, ['rev-parse', ref]);
let n = 0;

function buildWorld(root) {
  const origin = join(root, 'origin.git');
  const a = join(root, 'proj');
  git(root, ['init', '-q', '--bare', '-b', 'dev', origin]);
  mkdirSync(a);
  git(a, ['init', '-q', '-b', 'dev']);
  writeFileSync(join(a, 'seed.txt'), 'seed\n');
  git(a, ['add', '-A']); git(a, ['commit', '-qm', 'seed']);
  git(a, ['remote', 'add', 'origin', origin]);
  git(a, ['push', '-q', '-u', 'origin', 'dev']);
  git(root, ['clone', '-q', origin, join(root, 'teammate')]);
}
const worlds = [];
after(() => { for (const d of worlds) rmSync(d, { recursive: true, force: true, maxRetries: 3 }); });
function world() {
  const root = templateWorld('run-harness-sync', buildWorld, 'rhs');
  worlds.push(root);
  const a = join(root, `proj${++n}`);
  renameSync(join(root, 'proj'), a);
  return { root, origin: join(root, 'origin.git'), a, b: join(root, 'teammate'), key: projectKey(a) };
}
function teammate(w, files, branch = 'dev') {
  git(w.b, ['fetch', '-q', 'origin']);
  const exists = spawnSync('git', ['rev-parse', '--verify', '-q', `origin/${branch}`], { cwd: w.b }).status === 0;
  git(w.b, ['checkout', '-q', '-B', branch, exists ? `origin/${branch}` : 'origin/dev']);
  for (const f of files) {
    writeFileSync(join(w.b, f), `${f}\n`);
    git(w.b, ['add', '-A']); git(w.b, ['commit', '-qm', `add ${f}`]);
  }
  git(w.b, ['push', '-q', 'origin', `${branch}:${branch}`]);
  return sha(w.b, 'HEAD');
}
function localCommit(dir, file) {
  writeFileSync(join(dir, file), `${file}\n`);
  git(dir, ['add', '-A']); git(dir, ['commit', '-qm', `local ${file}`]);
}
const on = (key, extra = {}) => ({ members: { [key]: { enabled: true, ...extra } } });
const SYNC_WF = {
  id: 'wf_rhs_sync', name: 'Sync demo', domain: 'coding',
  nodes: [
    { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
    { id: 'n_impl', kind: 'agent', key: 'implementer', x: 200, y: 0, config: {} },
    { id: 'n_end', kind: 'end', x: 400, y: 0, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_impl', port: 'plan' } },
    { id: 'w2', from: { node: 'n_impl', port: 'done' }, to: { node: 'n_end', port: 'result' } },
  ],
};
before(() => writeGraphWorkflow(SYNC_WF));
function orchFor(w, extra = {}) {
  return createOrchestrator({ projectDir: w.a, prompt: 'sync demo', auto: true, claude: { mock: true }, workflowId: SYNC_WF.id, ...extra });
}
function diffText(pipelineDir) {
  return ['results.json', 'diff-patch.patch'].map((f) => join(pipelineDir, f))
    .filter((p) => existsSync(p)).map((p) => readFileSync(p, 'utf8')).join('\n');
}
const syncRow = (orch) => orch.getState().steps.find((s) => s.key === 'x:sync:1');
function blockWorktree(orch, w) {
  const p = join(w.a, '.worca-cc', 'worktrees', orch.pipeline.id);
  mkdirSync(p, { recursive: true });
  writeFileSync(join(p, 'block'), 'x');
  return p;
}
async function upToSetup(orch) {
  const dir = mkdtempSync(join(scratch, 'pipe-'));
  orch.pipeline = { id: `p${++n}${Date.now().toString(16).slice(-6)}`, dir, promptText: 'x' };
  orch.state.id = orch.pipeline.id;
  orch.state.pipelineDir = dir;
  if (orch.isWorkspace) await orch._ensureGitCheckpointAll(); else await orch._ensureGitCheckpoint();
}
async function pausedInSetup(w, extra) {
  const orch = orchFor(w, extra);
  const checkpoint = orch._ensureGitCheckpoint.bind(orch);
  let blocker = null;
  orch._ensureGitCheckpoint = async () => { await checkpoint(); blocker = blockWorktree(orch, w); };
  const res = await orch.run();
  assert.equal(res.status, 'paused', JSON.stringify(res));
  rmSync(blocker, { recursive: true, force: true });
  return orch;
}
const resumed = (w, id) => createOrchestrator({ projectDir: w.a, auto: true, claude: { mock: true }, resume: readPipelineForResume(id) });
const auditText = (id) => getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ?').all(id).map((r) => r.text).join('\n');

test('behind + sync on: fast-forwards dev, moves the diff base, records the sync (fetch time charged to x:sync:1), keeps preflight ticking', { timeout: 60000 }, async () => {
  const w = world();
  const pre = sha(w.a, 'HEAD');
  const tip = teammate(w, ['mate1.txt', 'mate2.txt']);
  fetchDelayMs = 300;
  const orch = orchFor(w, { sync: on(w.key) });
  let seen = null;
  const real = orch._setupRunRoot.bind(orch);
  orch._setupRunRoot = async (...a) => {
    const out = await real(...a);
    const row = orch.state.steps.find((s) => s.key === 'x:preflight:1');
    seen = { status: row?.status, ticking: row?.runningSince != null, stage: orch.state.setupStage };
    return out;
  };
  let preflightAfterSync = null;
  let syncDone = false;
  orch.on('state', (s) => {
    const row = s.steps?.find((x) => x.key === 'x:sync:1');
    if (!syncDone && row?.status === 'done') {
      syncDone = true;
      const p = s.steps.find((x) => x.key === 'x:preflight:1');
      preflightAfterSync = p ? p.runningSince != null : null;
    }
  });
  const res = await orch.run();
  await checkRows([
    { name: 'behind + sync on: fast-forwards dev, moves the diff base, records the sync, keeps preflight ticking', run: () => {
      assert.equal(res.status, 'done', JSON.stringify(res));
      const st = orch.getState();
      assert.equal(st.branch.sync.result, 'fast-forwarded');
      assert.equal(st.branch.sync.commits, 2);
      assert.equal(st.branch.baseSha, tip);
      assert.equal(sha(w.a, 'dev'), tip, 'local dev fast-forwarded to origin/dev');
      assert.notEqual(pre, tip);
      assert.equal(st.checkpointRef, st.branch.baseSha, 'C3: the diff base is the start');
      const diff = diffText(res.pipelineDir);
      assert.doesNotMatch(diff, /mate1\.txt|mate2\.txt/, 'no teammate file in the run\'s diff');
      assert.equal(syncRow(orch)?.status, 'done');
      assert.deepEqual(seen, { status: 'start', ticking: true, stage: 'Creating the worktree' });
      assert.equal(preflightAfterSync, true, 'the first state after Sync turns done shows preflight running');
      assert.ok(fetches >= 1);
    } },
    { name: 'sync row time: the fetch is charged to x:sync:1', run: () => {
      assert.equal(res.status, 'done', JSON.stringify(res));
      assert.ok(syncRow(orch).activeMs >= 250, `activeMs ${syncRow(orch).activeMs}`);
    } },
  ]);
});

test('a run from another run\'s branch whose checkout was deleted by hand: the branch is fast-forwarded, not left behind', { timeout: 60000 }, async () => {
  const w = world();
  teammate(w, ['mate1.txt'], 'feat/earlier');
  git(w.a, ['fetch', '-q', 'origin']); git(w.a, ['branch', '-q', '--track', 'feat/earlier', 'origin/feat/earlier']);
  const tip = teammate(w, ['mate2.txt'], 'feat/earlier');
  const { id } = await seedPipeline(w.a, { status: 'done', branch: { source: 'dev', feature: 'feat/earlier', runRootMode: 'detached', worktreeRemoved: true, branchKept: true } });
  const { members: [m] } = await checkoutRun({ id });
  rmSync(m.worktreeDir, { recursive: true, force: true });
  const orch = orchFor(w, { sync: on(w.key), branch: { source: 'feat/earlier' } });
  assert.equal((await orch.run()).status, 'done');
  assert.deepEqual([orch.getState().branch.sync.result, sha(w.a, 'feat/earlier')], ['fast-forwarded', tip]);
});

test('up to date + sync on: no Sync row, result up-to-date, baseSha set', { timeout: 60000 }, async () => {
  const w = world();
  const orch = orchFor(w, { sync: on(w.key) });
  const res = await orch.run();
  assert.equal(res.status, 'done', JSON.stringify(res));
  const st = orch.getState();
  assert.equal(syncRow(orch), undefined);
  assert.equal(st.branch.sync.result, 'up-to-date');
  assert.equal(st.branch.baseSha, sha(w.a, 'dev'));
});

test('sync off (no opts.sync): nothing is fetched or moved; baseSha still recorded', { timeout: 60000 }, async () => {
  const w = world();
  const before = sha(w.a, 'dev');
  teammate(w, ['m.txt']);
  const orch = orchFor(w);
  const seen = fetchesUntilDone(orch);
  const res = await orch.run();
  assert.equal(res.status, 'done', JSON.stringify(res));
  const st = orch.getState();
  assert.equal(sha(w.a, 'dev'), before);
  assert.equal('sync' in st.branch, false);
  assert.equal(st.branch.baseSha, before);
  assert.equal(st.checkpointRef, before);
  assert.equal(seen.n, 0);
  assert.equal(syncRow(orch), undefined);
});

test('checkout on another branch than the source: the diff base is the worktree start, not the checkout HEAD', { timeout: 90000 }, async () => {
  const onOther = () => {
    const w = world();
    git(w.a, ['checkout', '-q', '-b', 'other']);
    localCommit(w.a, 'other.txt');
    return w;
  };
  await checkRows([
    { name: 'sync off: base = dev, other.txt never appears', run: async () => {
      const w = onOther();
      const start = sha(w.a, 'dev');
      const orch = orchFor(w, { branch: { source: 'dev' } });
      const res = await orch.run();
      assert.equal(res.status, 'done', JSON.stringify(res));
      const st = orch.getState();
      assert.equal(st.branch.baseSha, start);
      assert.equal(st.checkpointRef, start, 'the diff base is where the worktree started');
      assert.equal(st.checkpointRefs[w.key], start);
      assert.doesNotMatch(diffText(res.pipelineDir), /other\.txt/, 'a commit of the user\'s checkout is not the run\'s change');
    } },
    { name: 'sync on + up to date: base = dev, other.txt never appears', run: async () => {
      gitSync.reset(); fetches = 0; fetchDelayMs = 0; installRunner();
      const w = onOther();
      const start = sha(w.a, 'dev');
      const orch = orchFor(w, { branch: { source: 'dev' }, sync: on(w.key) });
      const res = await orch.run();
      assert.equal(res.status, 'done', JSON.stringify(res));
      const st = orch.getState();
      assert.equal(st.branch.sync.result, 'up-to-date');
      assert.equal(st.checkpointRef, start);
      assert.doesNotMatch(diffText(res.pipelineDir), /other\.txt/);
    } },
  ]);
});

test('source = the previous run\'s local feature branch (sync on, no-upstream): its commits are not in this run\'s diff', { timeout: 60000 }, async () => {
  const w = world();
  git(w.a, ['checkout', '-q', '-b', 'worca-cc/prev-run']);
  localCommit(w.a, 'prev.txt');
  const prevTip = sha(w.a, 'HEAD');
  git(w.a, ['checkout', '-q', 'dev']);
  const orch = orchFor(w, { branch: { source: 'worca-cc/prev-run' }, sync: on(w.key) });
  const res = await orch.run();
  assert.equal(res.status, 'done', JSON.stringify(res));
  const st = orch.getState();
  assert.equal(st.branch.sync.result, 'no-upstream');
  assert.equal(st.branch.source, 'worca-cc/prev-run');
  assert.equal(st.branch.baseSha, prevTip);
  assert.equal(st.checkpointRef, prevTip);
  assert.doesNotMatch(diffText(res.pipelineDir), /prev\.txt/, 'the previous run\'s commit is not this run\'s change');
});

test('diverged + onDiverged fail: terminal error, dev untouched, the record is kept', { timeout: 60000 }, async () => {
  const w = world();
  teammate(w, ['m.txt']);
  localCommit(w.a, 'local.txt');
  const before = sha(w.a, 'dev');
  const orch = orchFor(w, { sync: on(w.key, { onDiverged: 'fail' }) });
  const res = await orch.run();
  assert.equal(res.status, 'error', JSON.stringify(res));
  assert.match(res.error, /diverged/);
  assert.equal(sha(w.a, 'dev'), before);
  const st = orch.getState();
  assert.equal(st.branch.sync.result, 'diverged');
  assert.equal(st.branch.worktreeDir, undefined);
  assert.equal(syncRow(orch)?.status, 'error');
});

test('diverged + onDiverged origin: remote start from origin/dev, dev untouched, source stays dev', { timeout: 60000 }, async () => {
  const w = world();
  const tip = teammate(w, ['mate.txt']);
  localCommit(w.a, 'local.txt');
  const before = sha(w.a, 'dev');
  const orch = orchFor(w, { sync: on(w.key, { onDiverged: 'origin' }) });
  let wtHead = null;
  orch.on('state', (s) => { if (!wtHead && s.branch?.worktreeDir && existsSync(s.branch.worktreeDir)) wtHead = sha(s.branch.worktreeDir, 'HEAD'); });
  const res = await orch.run();
  assert.equal(res.status, 'done', JSON.stringify(res));
  const st = orch.getState();
  assert.equal(wtHead, tip, 'the worktree starts at origin/dev');
  assert.equal(sha(w.a, 'dev'), before);
  assert.equal(st.branch.source, 'dev');
  assert.equal(st.branch.startRef, tip);
  assert.equal(st.branch.sync.policy, 'origin');
  assert.equal(st.branch.sync.result, 'remote-start');
  assert.equal(st.checkpointRef, tip);
  assert.doesNotMatch(diffText(res.pipelineDir), /mate\.txt|local\.txt/);
});

test('dirty checked-out dev: remote start (dirty), the dirty file stays in the project dir only', { timeout: 60000 }, async () => {
  const w = world();
  teammate(w, ['mate.txt']);
  writeFileSync(join(w.a, 'seed.txt'), 'seed\nuncommitted\n');
  const orch = orchFor(w, { sync: on(w.key) });
  let wtSeed = null;
  orch.on('state', (s) => {
    if (wtSeed == null && s.branch?.worktreeDir && existsSync(s.branch.worktreeDir)) wtSeed = readFileSync(join(s.branch.worktreeDir, 'seed.txt'), 'utf8');
  });
  const res = await orch.run();
  assert.equal(res.status, 'done', JSON.stringify(res));
  const st = orch.getState();
  assert.equal(st.branch.sync.result, 'remote-start');
  assert.equal(st.branch.sync.reason, 'dirty');
  assert.equal(wtSeed, 'seed\n', 'the uncommitted change did not leak into the worktree');
  assert.equal(readFileSync(join(w.a, 'seed.txt'), 'utf8'), 'seed\nuncommitted\n');
});

test('a git that could not compare the branches: the run starts from the local base, and its Sync log warns', { timeout: 60000 }, async () => {
  const w = world();
  teammate(w, ['up.txt']);
  const local = sha(w.a, 'dev');
  gitSync.setRunner((args, o) => (args.includes('--left-right') ? Promise.resolve({ ok: false, stdout: '', stderr: '', code: -1, timedOut: true }) : gitSync.defaultRun(args, o)));
  const orch = orchFor(w, { sync: on(w.key) });
  const said = [];
  orch.on('log', (e) => said.push(e));
  const res = await orch.run();
  assert.equal(res.status, 'done', JSON.stringify(res));
  assert.deepEqual([orch.getState().branch.sync.reason, orch.getState().checkpointRef], ['uncompared', local]);
  assert.ok(said.some((e) => e.level === 'warn' && /could not compare dev with origin\/dev/.test(e.text)), 'a warning');
});

test('a git that is silent before the sync: asked once more, and a run that cannot sync ends, since a resume would start it unsynced', { timeout: 120000, skip: process.platform === 'win32' && 'a sh script stands in for git' }, async (t) => {
  const bin = tmpDir('rhs-silent-git-');
  const real = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  const run = async (asks, { always = false, diverged = false, workspace = false, sync = on } = {}) => {
    const w = world();
    const remote = teammate(w, ['up.txt']);
    if (diverged) localCommit(w.a, 'mine.txt');
    writeFileSync(join(bin, 'silent'), '');
    writeFileSync(join(bin, 'git'), `#!/bin/sh
case "$*" in ${asks}) ${always ? '' : `rm "${join(bin, 'silent')}" 2>/dev/null && `}kill -9 $$;; esac
exec "${real}" "$@"
`, { mode: 0o755 });
    const orch = orchFor(w, { branch: { source: 'dev' }, ...(sync && { sync: sync(w.key) }), ...(workspace && wsOpts([w.a])) });
    process.env.PATH = `${bin}${delimiter}${path}`;
    let res;
    try { res = await orch.run(); } finally { process.env.PATH = path; }
    if (!always) assert.equal(existsSync(join(bin, 'silent')), false, `${asks} was asked`);
    return { status: res.status, error: res.error, sync: orch.getState().branch?.sync?.result, onRemote: orch.getState().checkpointRef === remote };
  };
  const known = '"rev-parse --verify --quiet dev^{commit}"';
  const list = '"for-each-ref --format=%(refname:short) refs/heads/"';
  const top = '"rev-parse --show-toplevel"';
  const head = '"rev-parse HEAD"';
  for (const asks of [known, list, top, head]) {
    assert.deepEqual(await run(asks), { status: 'done', error: undefined, sync: 'fast-forwarded', onRemote: true }, asks);
    const never = await run(asks, { always: true });
    assert.deepEqual([never.status, /git gave no answer in .*\. Start the run again\.$/.test(never.error)], ['error', true], JSON.stringify(never));
  }
  const whole = await run(top, { always: true, workspace: true });
  assert.deepEqual([whole.status, /git gave no answer in .*\. Start the run again\.$/.test(whole.error)], ['error', true], JSON.stringify(whole));
  for (const asks of [known, top, head]) {
    const apart = await run(asks, { diverged: true });
    assert.deepEqual([apart.status, /dev has diverged from origin\/dev/.test(apart.error), apart.sync], ['error', true, 'diverged'], JSON.stringify(apart));
  }
  assert.equal((await run(top, { always: true, sync: null })).status, 'paused');
});

test('remote-only source (sync off): a local tracking branch is created and the diff base moves to it', { timeout: 60000 }, async () => {
  const w = world();
  const tip = teammate(w, ['new1.txt', 'new2.txt'], 'feat/new');
  git(w.a, ['fetch', '-q', 'origin']);
  const orch = orchFor(w, { branch: { source: 'feat/new' } });
  const res = await orch.run();
  assert.equal(res.status, 'done', JSON.stringify(res));
  assert.equal(sha(w.a, 'refs/heads/feat/new'), tip);
  assert.equal(git(w.a, ['rev-parse', '--abbrev-ref', 'feat/new@{upstream}']), 'origin/feat/new');
  const st = orch.getState();
  assert.equal(st.branch.source, 'feat/new');
  gitSync.setRunner((args, o) => (args.includes('refs/heads/feat/new^{commit}') ? Promise.resolve({ ok: false, stdout: '', stderr: '', code: -1, timedOut: true }) : gitSync.defaultRun(args, o)));
  await assert.rejects(orchFor(w)._ensureLocalSource({ projectKey: w.key, projectDir: w.a }, 'feat/new'), /^Error: git gave no answer in /);
  assert.equal(st.checkpointRef, tip);
  assert.doesNotMatch(diffText(res.pipelineDir), /new1\.txt|new2\.txt/);
});

test('source first seen by the Sync fetch: result created, diff base at origin/feat/late', { timeout: 60000 }, async () => {
  const w = world();
  const tip = teammate(w, ['late.txt'], 'feat/late');
  const orch = orchFor(w, { branch: { source: 'feat/late' }, sync: on(w.key) });
  const realEnsure = orch._ensureLocalSource.bind(orch);
  orch._ensureLocalSource = async () => {};
  const res = await orch.run();
  orch._ensureLocalSource = realEnsure;
  assert.equal(res.status, 'done', JSON.stringify(res));
  const st = orch.getState();
  assert.equal(st.branch.sync.result, 'created');
  assert.equal(st.checkpointRef, tip);
  assert.doesNotMatch(diffText(res.pipelineDir), /late\.txt/);
});

test('feature == source is refused: before any fetch when behind, and on the remote-start path (terminal, dev untouched)', { timeout: 60000 }, async () => {
  await checkRows([
    { name: 'remote start keeps the feature != source guard (terminal)', run: async () => {
      const w = world();
      teammate(w, ['mate.txt']);
      localCommit(w.a, 'local.txt');
      const before = sha(w.a, 'dev');
      const orch = orchFor(w, { branch: { source: 'dev', feature: 'dev' }, sync: on(w.key, { onDiverged: 'origin' }) });
      const res = await orch.run();
      assert.equal(res.status, 'error', JSON.stringify(res));
      assert.match(res.error, /must differ/);
      assert.equal(sha(w.a, 'dev'), before);
      const list = git(w.a, ['worktree', 'list', '--porcelain']);
      assert.equal((list.match(/branch refs\/heads\/dev$/gm) || []).length, 1, 'dev is checked out only in the project dir');
    } },
    { name: 'feature == source + sync on + behind: refused before the sync (0 fetches, dev not moved)', run: async () => {
      gitSync.reset(); fetches = 0; fetchDelayMs = 0; installRunner();
      const w = world();
      teammate(w, ['mate.txt']);
      const before = sha(w.a, 'dev');
      const orch = orchFor(w, { branch: { source: 'dev', feature: 'dev' }, sync: on(w.key) });
      const res = await orch.run();
      assert.equal(res.status, 'error', JSON.stringify(res));
      assert.match(res.error, /must differ/);
      assert.equal(sha(w.a, 'dev'), before);
      assert.equal(fetches, 0);
    } },
  ]);
});

test('reused feature branch + behind + sync on: base moves, diff base = the fork point', { timeout: 60000 }, async () => {
  const w = world();
  git(w.a, ['branch', 'feat/x']);
  teammate(w, ['mate1.txt', 'mate2.txt']);
  const orch = orchFor(w, { branch: { source: 'dev', feature: 'feat/x' }, sync: on(w.key) });
  let preSync = null;
  const realCp = orch._ensureGitCheckpoint.bind(orch);
  orch._ensureGitCheckpoint = async () => { await realCp(); preSync = orch.checkpointRef; };
  const res = await orch.run();
  assert.equal(res.status, 'done', JSON.stringify(res));
  const st = orch.getState();
  assert.equal(st.branch.sync.result, 'fast-forwarded');
  assert.equal(st.branch.reusedExisting, true);
  assert.equal(st.branch.baseSha, undefined);
  assert.equal(st.branch.startRef, undefined);
  assert.equal(st.checkpointRef, preSync);
  assert.equal(st.branch.diffBase, preSync, 'fork point of feat/x vs origin/dev');
  assert.doesNotMatch(diffText(res.pipelineDir), /mate1\.txt|mate2\.txt/);
});

test('reused feature branch: base = merge-base(feature, origin/dev); earlier unmerged work shows, newer dev commits do not', { timeout: 90000 }, async () => {
  await checkRows([
    { name: 'reused branch, dev moved on (pushed), sync off: diffBase = fork point vs origin/dev', run: async () => {
      const w = world();
      git(w.a, ['checkout', '-q', '-b', 'feat/x']); localCommit(w.a, 'x1.txt'); git(w.a, ['checkout', '-q', 'dev']);
      const fork = sha(w.a, 'dev');
      localCommit(w.a, 'later.txt'); git(w.a, ['push', '-q', 'origin', 'dev']);
      const orch = orchFor(w, { branch: { source: 'dev', feature: 'feat/x' } });
      const res = await orch.run();
      assert.equal(res.status, 'done', JSON.stringify(res));
      const st = orch.getState();
      assert.equal(st.branch.reusedExisting, true);
      assert.equal(st.branch.baseSha, undefined, 'baseSha stays the fresh-start proof only');
      assert.equal(st.branch.diffBase, fork);
      assert.equal(st.branch.diffBaseFrom, 'origin/dev');
      assert.equal(st.checkpointRef, fork);
      const diff = diffText(res.pipelineDir);
      assert.match(diff, /x1\.txt/, 'the branch\'s unmerged earlier work is part of its diff');
      assert.doesNotMatch(diff, /later\.txt/, 'a newer dev commit is not a deletion by this run');
    } },
    { name: 'reused branch, no remote: falls back to the local source', run: async () => {
      const w = world();
      git(w.a, ['remote', 'remove', 'origin']);
      git(w.a, ['checkout', '-q', '-b', 'feat/x']); localCommit(w.a, 'x1.txt'); git(w.a, ['checkout', '-q', 'dev']);
      const fork = sha(w.a, 'dev');
      localCommit(w.a, 'later.txt');
      const orch = orchFor(w, { branch: { source: 'dev', feature: 'feat/x' } });
      const res = await orch.run();
      assert.equal(res.status, 'done', JSON.stringify(res));
      const st = orch.getState();
      assert.equal(st.branch.diffBase, fork);
      assert.equal(st.branch.diffBaseFrom, 'dev');
      assert.doesNotMatch(diffText(res.pipelineDir), /later\.txt/);
    } },
  ]);
});

test('tag source + sync on: never synced, no branch named after the tag', { timeout: 60000 }, async () => {
  const w = world();
  git(w.a, ['tag', 'v1']);
  git(w.b, ['checkout', '-q', '-b', 'v1']); git(w.b, ['push', '-q', 'origin', 'v1:refs/heads/v1']);
  git(w.a, ['fetch', '-q', 'origin']);
  const orch = orchFor(w, { branch: { source: 'v1' }, sync: on(w.key) });
  const logs = [];
  orch.on('log', (e) => logs.push(e));
  const seen = fetchesUntilDone(orch);
  const res = await orch.run();
  assert.equal(res.status, 'done', JSON.stringify(res));
  assert.equal(seen.n, 0);
  assert.equal(spawnSync('git', ['rev-parse', '--verify', '-q', 'refs/heads/v1'], { cwd: w.a }).status, 1);
  assert.equal('sync' in orch.getState().branch, false);
  const syncLines = logs.filter((e) => e.source === 'sync');
  assert.equal(syncLines.length, 1);
  assert.match(syncLines[0].text, /a tag or commit, not a branch/);
  assert.doesNotMatch(auditText(orch.getState().id), /Sync `/);
});

test('no remote + sync on: no Sync row, no record, no audit line', { timeout: 60000 }, async () => {
  const w = world();
  git(w.a, ['remote', 'remove', 'origin']);
  const orch = orchFor(w, { sync: on(w.key) });
  const res = await orch.run();
  assert.equal(res.status, 'done', JSON.stringify(res));
  assert.equal(syncRow(orch), undefined);
  assert.equal('sync' in orch.getState().branch, false);
  assert.doesNotMatch(auditText(orch.getState().id), /Sync `/);
});

test('memory-defrag and scan runs never fetch or create branches even with the member enabled', { timeout: 60000 }, async () => {
  await checkRows([
    { name: 'memory-defrag run with sync enabled: no fetch', run: async () => {
      const w = world();
      teammate(w, ['m.txt']);
      const orch = orchFor(w, { sync: on(w.key) });
      orch.memoryScope = 'project';
      await upToSetup(orch);
      const r = await orch._syncMemberBase(orch.members[0], 'dev');
      assert.deepEqual(r, {});
      await orch._ensureLocalSource(orch.members[0], 'feat/none');
      assert.equal(fetches, 0);
    } },
    { name: 'scan run: no fetch and no branch creation even with the member enabled', run: async () => {
      gitSync.reset(); fetches = 0; fetchDelayMs = 0; installRunner();
      const w1 = world();
      teammate(w1, ['late.txt'], 'feat/late');
      git(w1.a, ['fetch', '-q', 'origin']);
      const orch = createOrchestrator({ ...wsOpts([w1.a]), prompt: 'x', auto: true, claude: { mock: true }, sync: on(w1.key) });
      orch._isWorkspaceScan = () => true;
      await upToSetup(orch);
      const m = orch.members[0];
      assert.deepEqual(await orch._syncMemberBase(m, 'dev'), {});
      await orch._ensureLocalSource(m, 'feat/late');
      assert.equal(fetches, 0);
      assert.equal(spawnSync('git', ['rev-parse', '--verify', '-q', 'refs/heads/feat/late'], { cwd: w1.a }).status, 1);
    } },
  ]);
});

test('paused setup keeps the re-pointed diff base; replay never fetches', { timeout: 60000 }, async () => {
  const w = world();
  const tip = teammate(w, ['mate.txt']);
  const orch = orchFor(w, { sync: on(w.key) });
  const realCp = orch._ensureGitCheckpoint.bind(orch);
  let blocker = null;
  orch._ensureGitCheckpoint = async () => { await realCp(); blocker = blockWorktree(orch, w); };
  const res = await orch.run();
  assert.equal(res.status, 'paused', JSON.stringify(res));
  const st = orch.getState();
  assert.equal(st.checkpointRef, tip);
  assert.equal(st.checkpointRefs[w.key], tip);
  assert.equal(st.branch.source, 'dev');
  assert.equal(st.branch.baseMoved, true);
  assert.equal(st.branch.worktreeDir, undefined);
  rmSync(blocker, { recursive: true, force: true });
  fetches = 0;
  await orch._setupRunRoot({ replay: true });
  assert.equal(fetches, 0);
  const after = orch.getState();
  assert.equal(sha(after.branch.worktreeDir, 'HEAD'), tip);
  assert.equal(after.checkpointRefs[w.key], tip);
  await orch._teardownRunRoot?.().catch(() => {});
});

test('replay of a paused remote start: reuses the first attempt\'s branch at startRef, 0 fetches', { timeout: 60000 }, async () => {
  const w = world();
  const tip = teammate(w, ['mate.txt']);
  localCommit(w.a, 'local.txt');
  const before = sha(w.a, 'dev');
  const orch = orchFor(w, { sync: on(w.key, { onDiverged: 'origin' }) });
  const realCp = orch._ensureGitCheckpoint.bind(orch);
  let blocker = null;
  orch._ensureGitCheckpoint = async () => { await realCp(); blocker = blockWorktree(orch, w); };
  const res = await orch.run();
  assert.equal(res.status, 'paused', JSON.stringify(res));
  assert.equal(orch.getState().branch.reuse, false);
  rmSync(blocker, { recursive: true, force: true });
  fetches = 0;
  await orch._setupRunRoot({ replay: true });
  const st = orch.getState();
  assert.equal(sha(st.branch.worktreeDir, 'HEAD'), tip);
  assert.equal(st.checkpointRefs[w.key], tip);
  assert.equal(st.branch.startRef, tip);
  assert.equal(st.branch.baseSha, tip);
  assert.equal(st.branch.source, 'dev');
  assert.equal(sha(w.a, 'dev'), before);
  assert.equal(fetches, 0);
  await orch._teardownRunRoot?.().catch(() => {});
});

test('replay when no feature branch survived: createWorktree gets the pending startRef, source from the record', { timeout: 60000 }, async () => {
  const w = world();
  git(w.a, ['branch', 'release']);
  localCommit(w.a, 'later.txt');
  const start = sha(w.a, 'release');
  const orch = orchFor(w);
  await upToSetup(orch);
  orch.state.branch = { source: 'release', startRef: start, baseMoved: true, runRootMode: 'legacy' };
  orch.state.branches = {};
  orch.branchOpts.source = null;
  await orch._setupRunRoot({ replay: true });
  const st = orch.getState();
  assert.equal(sha(st.branch.worktreeDir, 'HEAD'), start);
  assert.equal(st.checkpointRefs[w.key], st.branches[w.key].baseSha);
  assert.equal(st.branches[w.key].source, 'release');
  await orch._teardownRunRoot?.().catch(() => {});
});

test('paused setup with a pre-existing feature branch: diff base never moves; a real resume stays on it', { timeout: 90000 }, async () => {
  const w = world();
  git(w.a, ['branch', 'feat/x']);
  teammate(w, ['mate1.txt']);
  const orch = orchFor(w, { branch: { source: 'dev', feature: 'feat/x' }, sync: on(w.key) });
  const realCp = orch._ensureGitCheckpoint.bind(orch);
  let blocker = null;
  let preSync = null;
  orch._ensureGitCheckpoint = async () => { await realCp(); preSync = orch.checkpointRef; blocker = blockWorktree(orch, w); };
  const res = await orch.run();
  assert.equal(res.status, 'paused', JSON.stringify(res));
  const st = orch.getState();
  assert.equal(st.checkpointRefs[w.key], preSync);
  assert.equal(st.branch.reuse, true);
  assert.equal(st.branch.plannedFeature, 'feat/x');
  assert.equal(st.branch.diffBase, preSync);
  rmSync(blocker, { recursive: true, force: true });
  const saved = readPipelineForResume(st.id);
  const orch2 = createOrchestrator({ projectDir: w.a, auto: true, claude: { mock: true }, resume: saved });
  let wtBranch = null;
  orch2.on('state', (s) => { if (!wtBranch && s.branch?.worktreeDir && existsSync(s.branch.worktreeDir)) wtBranch = git(s.branch.worktreeDir, ['rev-parse', '--abbrev-ref', 'HEAD']); });
  const res2 = await orch2.resume();
  assert.equal(res2.status, 'done', JSON.stringify(res2));
  assert.equal(wtBranch, 'feat/x');
  assert.equal(orch2.getState().checkpointRef, preSync);
  assert.doesNotMatch(diffText(res2.pipelineDir || res.pipelineDir), /mate1\.txt/);
});

test('a resume stays in the run root the run was set up in, whatever WORCA_RUN_ROOT says by then', { timeout: 60000 }, async () => {
  const w = world();
  const { state: { id } } = await pausedInSetup(w);
  const again = resumed(w, id);
  const res = await withEnv({ WORCA_RUN_ROOT: 'detached' }, () => again.resume());
  assert.equal(res.status, 'done', JSON.stringify(res));
  assert.deepEqual([again.getState().branch.runRootMode, existsSync(join(worcaHome(), 'runs', id))], ['legacy', false]);
});

test('a replay keeps the branch name the run chose at its start: the plain one is a person\'s own branch', { timeout: 60000 }, async () => {
  await withEnv({ WORCA_FLAGS: 'smartRunNaming' }, async () => {
    const w = world();
    const theirs = deriveBranchName({ prompt: 'sync demo', projectDir: w.a });
    git(w.a, ['branch', theirs]);
    const orch = await pausedInSetup(w);
    const chosen = orch.getState().branch.plannedFeature;
    assert.notEqual(chosen, theirs);
    await orch._setupRunRoot({ replay: true });
    assert.equal(git(orch.getState().branch.worktreeDir, ['branch', '--show-current']), chosen);
    await orch._teardownRunRoot();
  });
});

test('archive of a run that paused in its set-up keeps the person\'s branch the run was to work on', { timeout: 60000 }, async () => {
  const w = world();
  git(w.a, ['branch', 'feat/x']);
  const { state: { id } } = await pausedInSetup(w, { branch: { source: 'dev', feature: 'feat/x' } });
  assert.equal((await deletePipeline({ key: w.key, id })).archived, true);
  assert.equal(git(w.a, ['branch', '--list', '--format=%(refname:short)', 'feat/x']), 'feat/x');
});

test('workspace: a set-up that ends right after it made a checkout leaves no checkout behind', { timeout: 60000 }, async () => {
  const w = world();
  const orch = createOrchestrator({ ...wsOpts([w.a]), prompt: 'x', auto: true, claude: { mock: true } });
  let made = null;
  orch._baseRefsNow = async () => { made = git(w.a, ['worktree', 'list']); throw markTerminal(new Error('no base')); };
  const res = await orch.run();
  assert.equal(res.status, 'error', JSON.stringify(res));
  assert.ok(made.includes(orch.state.id));
  assert.ok(!git(w.a, ['worktree', 'list']).includes(orch.state.id));
});

test('a reused branch that a person deleted during the pause is made again: the run diffs from its new start', { timeout: 60000 }, async () => {
  const w = world();
  git(w.a, ['branch', 'feat/x']);
  localCommit(w.a, 'later.txt');
  const orch = await pausedInSetup(w, { branch: { source: 'dev', feature: 'feat/x' } });
  git(w.a, ['branch', '-D', 'feat/x']);
  await orch._setupRunRoot({ replay: true });
  const st = orch.getState();
  assert.deepEqual([st.checkpointRefs[w.key], st.branch.diffBase], [sha(w.a, 'dev'), sha(w.a, 'dev')], 'later.txt is no change of this run');
  await orch._teardownRunRoot();
});

test('a reused branch with a history of its own diffs from its tip: the source is no base for it', { timeout: 60000 }, async () => {
  const w = world();
  git(w.a, ['branch', 'feat/own', git(w.a, ['commit-tree', 'dev^{tree}', '-m', 'a history of its own'])]);
  const orch = orchFor(w, { branch: { source: 'dev', feature: 'feat/own' } });
  await upToSetup(orch);
  await orch._setupRunRoot();
  const st = orch.getState();
  assert.deepEqual([st.checkpointRefs[w.key], st.branch.diffBase], [sha(w.a, 'feat/own'), sha(w.a, 'feat/own')]);
  await orch._teardownRunRoot();
});

test('a resume keeps the diff base of a reused branch: it no longer knows which remote the run was told', { timeout: 60000 }, async () => {
  const w = world();
  git(w.a, ['checkout', '-q', '-b', 'feat/x']);
  localCommit(w.a, 'upstream.txt');
  const fork = sha(w.a, 'HEAD');
  git(w.a, ['update-ref', 'refs/remotes/upstream/dev', fork]);
  localCommit(w.a, 'mine.txt');
  git(w.a, ['checkout', '-q', 'dev']);
  const { state: { id, branch } } = await pausedInSetup(w, { branch: { source: 'dev', feature: 'feat/x' }, sync: { members: { [w.key]: { enabled: false, remote: 'upstream' } } } });
  assert.deepEqual([branch.diffBase, branch.diffBaseFrom], [fork, 'upstream/dev']);
  const again = resumed(w, id);
  assert.equal((await again.resume()).status, 'done');
  assert.deepEqual([again.getState().checkpointRef, again.getState().branch.diffBaseFrom], [fork, 'upstream/dev']);
});

function wsOpts(dirs, { branch = { source: 'dev' } } = {}) {
  const projects = dirs.map((d) => ({ projectDir: d, projectKey: projectKey(d), projectName: basename(d) }))
    .sort((x, y) => (x.projectKey < y.projectKey ? -1 : x.projectKey > y.projectKey ? 1 : 0));
  const id = `wks-sync-${projects.map((p) => p.projectKey).join('').slice(0, 8)}`;
  return { workspace: { id, key: id, name: 'Sync WS', description: '', projects: projects.map((p) => ({ ...p, branch })) }, branch, workflowId: SYNC_WF.id };
}

test('workspace: each member diffs from its own worktree start (checkout elsewhere; fallback member)', { timeout: 90000 }, async () => {
  const w1 = world(); const w2 = world();
  git(w1.a, ['checkout', '-q', '-b', 'other']); localCommit(w1.a, 'other1.txt');
  git(w2.a, ['checkout', '-q', '-b', 'tmp']); localCommit(w2.a, 'other2.txt'); git(w2.a, ['checkout', '-q', '--detach', 'tmp']);
  const ws = wsOpts([w1.a, w2.a]);
  ws.workspace.projects.find((p) => p.projectDir === w2.a).branch = { source: 'feat/ghost' };
  const orch = createOrchestrator({ ...ws, prompt: 'x', auto: true, claude: { mock: true } });
  const res = await orch.run();
  assert.equal(res.status, 'done', JSON.stringify(res));
  const st = orch.getState();
  for (const w of [w1, w2]) {
    assert.equal(st.branches[w.key].source, 'dev');
    assert.equal(st.branches[w.key].baseSha, sha(w.a, 'dev'));
    assert.equal(st.checkpointRefs[w.key], st.branches[w.key].baseSha, `${w.key}: base = its worktree start`);
  }
  assert.doesNotMatch(diffText(res.pipelineDir), /other1\.txt|other2\.txt/);
});

test('workspace: per-member Sync — enabled members behind are fast-forwarded under ONE Sync row; a disabled member is untouched', { timeout: 90000 }, async () => {
  const w1 = world(); const w2 = world(); const w3 = world();
  teammate(w1, ['a1.txt']); teammate(w2, ['b1.txt']); teammate(w3, ['c1.txt']);
  const before3 = sha(w3.a, 'dev');
  const orch = createOrchestrator({ ...wsOpts([w1.a, w2.a, w3.a]), prompt: 'x', auto: true, claude: { mock: true },
    sync: { members: { [w1.key]: { enabled: true }, [w2.key]: { enabled: true } } } });
  const res = await orch.run();
  const st = orch.getState();
  await checkRows([
    { name: 'workspace: two members behind, both enabled → both fast-forwarded, one Sync row', run: () => {
      assert.equal(res.status, 'done', JSON.stringify(res));
      assert.equal(st.branches[w1.key].sync.result, 'fast-forwarded');
      assert.equal(st.branches[w2.key].sync.result, 'fast-forwarded');
      assert.equal(st.steps.filter((s) => s.key === 'x:sync:1').length, 1);
      assert.equal(syncRow(orch).status, 'done');
    } },
    { name: 'workspace: one member enabled, one not → only the enabled one syncs', run: () => {
      assert.equal(res.status, 'done', JSON.stringify(res));
      assert.equal(st.branches[w1.key].sync.result, 'fast-forwarded');
      assert.equal('sync' in st.branches[w3.key], false);
      assert.equal(sha(w3.a, 'dev'), before3);
    } },
  ]);
});

test('workspace: a terminal member failure wins over a pausable one', { timeout: 90000 }, async () => {
  const w1 = world(); const w2 = world();
  const ws = wsOpts([w1.a, w2.a]);
  const [A, B] = ws.workspace.projects[0].projectDir === w1.a ? [w1, w2] : [w2, w1];
  teammate(B, ['m.txt']); localCommit(B.a, 'l.txt');
  const orch = createOrchestrator({ ...ws, prompt: 'x', auto: true, claude: { mock: true }, sync: on(B.key, { onDiverged: 'fail' }) });
  const realCp = orch._ensureGitCheckpointAll.bind(orch);
  orch._ensureGitCheckpointAll = async () => { await realCp(); blockWorktree(orch, A); };
  const res = await orch.run();
  assert.equal(res.status, 'error', JSON.stringify(res));
  const saved = readPipelineForResume(orch.getState().id);
  const meta = typeof saved.workspace_meta === 'string' ? JSON.parse(saved.workspace_meta) : saved.workspace_meta;
  const branches = meta?.branches || orch.getState().branches;
  assert.equal(branches[B.key].sync.result, 'diverged');
});

test('workspace member whose named source exists nowhere: one miss fetch, no Sync fetch, a fallback log line', { timeout: 90000 }, async () => {
  const w1 = world();
  const orch = createOrchestrator({ ...wsOpts([w1.a], { branch: { source: 'feat/ghost' } }), prompt: 'x', auto: true, claude: { mock: true }, sync: on(w1.key) });
  const logs = [];
  orch.on('log', (e) => logs.push(e));
  const seen = fetchesUntilDone(orch);
  const res = await orch.run();
  assert.equal(res.status, 'done', JSON.stringify(res));
  assert.equal(seen.n, 1);
  const lines = logs.filter((e) => e.source === 'sync');
  assert.equal(lines.length, 1);
  assert.match(lines[0].text, /fallback/);
});

test('scheduled workspace member source pushed after a fresh fetch: fetched once, member runs on it; replay never fetches', { timeout: 90000 }, async () => {
  const w1 = world();
  git(w1.a, ['fetch', '-q', 'origin']);
  const tip = teammate(w1, ['late.txt'], 'feat/late');
  const orch = createOrchestrator({ ...wsOpts([w1.a], { branch: { source: 'feat/late' } }), prompt: 'x', auto: true, claude: { mock: true }, sync: on(w1.key) });
  await upToSetup(orch);
  await orch._setupRunRoot();
  const st = orch.getState();
  assert.equal(st.branches[w1.key].source, 'feat/late');
  assert.equal(sha(w1.a, 'refs/heads/feat/late'), tip);
  assert.ok(fetches >= 1);
  await orch._teardownRunRoot?.().catch(() => {});
  fetches = 0;
  const m = orch.members[0];
  await orch._ensureLocalSource(m, 'feat/other', { replay: true });
  assert.equal(fetches, 0);
});

const dirty = (dir) => writeFileSync(join(dir, 'seed.txt'), 'local edit\n');

const SAME = { branch: { source: 'dev', sameAsSource: true } };

test('same-branch + sync on + behind + clean: dev is fast-forwarded first, then the run merges onto it', { timeout: 60000 }, async () => {
  const w = world();
  const tip = teammate(w, ['mate.txt']);
  const orch = orchFor(w, { ...SAME, sync: on(w.key) });
  const res = await orch.run();
  assert.equal(res.status, 'done', JSON.stringify(res));
  const st = orch.getState();
  assert.equal(st.branch.sync.result, 'fast-forwarded');
  assert.equal(st.branch.baseSha, tip);
  assert.equal(st.branch.mergeBack.merged, true, JSON.stringify(st.branch.mergeBack));
  assert.equal(sha(w.a, 'dev'), st.branch.mergeBack.sha);
});

for (const onDiverged of ['fail', 'origin']) {
  test(`same-branch + sync on + diverged (onDiverged ${onDiverged}): refused (terminal) with ONE message, dev untouched`, { timeout: 60000 }, async () => {
    const w = world();
    teammate(w, ['mate.txt']);
    localCommit(w.a, 'local.txt');
    const before = sha(w.a, 'dev');
    const orch = orchFor(w, { ...SAME, sync: on(w.key, { onDiverged }) });
    const res = await orch.run();
    assert.equal(res.status, 'error', JSON.stringify(res));
    assert.match(res.error, /could not fast-forward dev .*\(diverged\).*run on the source branch.*push or reconcile/i);
    assert.doesNotMatch(res.error, /Start from origin/, 'never the advice that leads into this refusal');
    assert.equal(sha(w.a, 'dev'), before);
  });
}

test('same-branch workspace: a project without the named branch ends the run, and its default branch stays where it was', { timeout: 60000 }, async () => {
  const [w1, w2] = [world(), world()];
  git(w1.a, ['branch', 'release']);
  const before = sha(w2.a, 'dev');
  const orch = createOrchestrator({ ...wsOpts([w1.a, w2.a], { branch: { source: 'release', sameAsSource: true } }), prompt: 'x', auto: true, claude: { mock: true } });
  const res = await orch.run();
  assert.equal(res.status, 'error', JSON.stringify(res));
  assert.match(res.error, /has no branch "release" to commit onto/);
  assert.equal(sha(w2.a, 'dev'), before);
});

test('same-branch + sync on + behind + dirty checkout: refused (terminal) with the fix in the message', { timeout: 60000 }, async () => {
  const w = world();
  teammate(w, ['mate.txt']);
  dirty(w.a);
  const orch = orchFor(w, { ...SAME, sync: on(w.key) });
  const res = await orch.run();
  assert.equal(res.status, 'error', JSON.stringify(res));
  assert.match(res.error, /\(dirty\).*commit or stash/);
});

test('flag OFF: feature == source is still refused exactly as before — the server never switches modes', { timeout: 60000 }, async () => {
  const w = world();
  const before = sha(w.a, 'dev');
  const orch = orchFor(w, { branch: { source: 'dev', feature: 'dev' }, sync: on(w.key) });
  const res = await orch.run();
  assert.equal(res.status, 'error', JSON.stringify(res));
  assert.match(res.error, /must differ/);
  assert.equal(orch.getState().branch?.sameAsSource, undefined, 'never inferred from feature === source');
  assert.equal(sha(w.a, 'dev'), before);
});
