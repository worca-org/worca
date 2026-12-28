import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, existsSync, readFileSync, rmSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { projectKey } from '../src/core/store.mjs';
import { writeSyncPrefs } from '../src/core/config.mjs';
import { runSyncOpts, syncPrecheck } from '../src/core/sync-before-run.mjs';
import { _testing as gitSync } from '../src/core/git-sync.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import { templateWorld } from './helpers/git-dir.mjs';
import { tmpDir } from './helpers/tmp.mjs';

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
function installRunner() {
  gitSync.setRunner(async (args, o) => {
    if (args[0] === 'fetch') {
      fetches += 1;
    }
    return gitSync.defaultRun(args, o);
  });
}
installRunner();
afterEach(() => { gitSync.reset(); fetches = 0; installRunner(); });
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

test('behind + sync on: fast-forwards dev, moves the diff base', { timeout: 60000 }, async () => {
  const w = world();
  const pre = sha(w.a, 'HEAD');
  const tip = teammate(w, ['mate1.txt', 'mate2.txt']);
  const orch = orchFor(w, { sync: on(w.key) });
  const res = await orch.run();
  assert.equal(res.status, 'done', JSON.stringify(res));
  const st = orch.getState();
  assert.equal(st.branch.sync.result, 'fast-forwarded');
  assert.equal(st.branch.baseSha, tip);
  assert.equal(sha(w.a, 'dev'), tip, 'local dev fast-forwarded to origin/dev');
  assert.notEqual(pre, tip);
  assert.equal(st.checkpointRef, tip, 'the diff starts there');
  assert.doesNotMatch(diffText(res.pipelineDir), /mate1\.txt|mate2\.txt/, 'no teammate file in the run\'s diff');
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

test('a start that is ruled out is refused: feature == source, before any fetch when behind and on the remote-start path, and a base that went its own way where the project forbids it (terminal, dev untouched)', { timeout: 60000 }, async () => {
  await checkRows([
    { name: 'remote start keeps the feature != source guard (terminal)', run: async () => {
      const w = world();
      teammate(w, ['mate.txt']);
      localCommit(w.a, 'local.txt');
      const before = sha(w.a, 'dev');
      const orch = orchFor(w, { branch: { source: 'dev', feature: 'dev' }, sync: on(w.key, { onDiverged: 'origin' }) });
      const res = await orch.run();
      assert.equal(res.status, 'error', JSON.stringify(res));
      assert.equal(sha(w.a, 'dev'), before);
      const list = git(w.a, ['worktree', 'list', '--porcelain']);
      assert.equal((list.match(/branch refs\/heads\/dev$/gm) || []).length, 1, 'dev is checked out only in the project dir');
    } },
    { name: 'feature == source + sync on + behind: refused before the sync (0 fetches, dev not moved)', run: async () => {
      gitSync.reset(); fetches = 0; installRunner();
      const w = world();
      teammate(w, ['mate.txt']);
      const before = sha(w.a, 'dev');
      const orch = orchFor(w, { branch: { source: 'dev', feature: 'dev' }, sync: on(w.key) });
      const res = await orch.run();
      assert.equal(res.status, 'error', JSON.stringify(res));
      assert.equal(sha(w.a, 'dev'), before);
      assert.equal(fetches, 0);
    } },
    { name: 'a base that went its own way: the project has the last word, not the click', run: async () => {
      gitSync.reset();
      const w = world();
      teammate(w, ['mate.txt']);
      localCommit(w.a, 'local.txt');
      const before = sha(w.a, 'dev');
      const members = [{ projectKey: w.key, projectDir: w.a, source: 'dev' }];
      const optsFor = (project, asked) => { writeSyncPrefs(w.key, { onDiverged: project }); return runSyncOpts(members, { allowed: true, before: null, policy: null, scheduled: false, onDiverged: null, ...asked }); };
      for (const [project, asked, starts, options] of [
        ['ask', {}, 'fail', ['origin', 'cancel']],
        ['ask', { policy: 'origin' }, 'origin', null],
        ['ask', { scheduled: true }, 'origin', null],
        ['origin', {}, 'origin', null],
        ['fail', {}, 'fail', ['cancel']],
        ['fail', { policy: 'origin' }, 'fail', ['cancel']],
        ['fail', { scheduled: true }, 'fail', ['cancel']],
      ]) {
        const sync = optsFor(project, asked);
        assert.deepEqual([sync.members[w.key].onDiverged, (await syncPrecheck(members, sync))?.body.options ?? null], [starts, options], `${project} ${JSON.stringify(asked)}`);
      }
      const res = await orchFor(w, { branch: { source: 'dev' }, sync: optsFor('fail', { policy: 'origin' }) }).run();
      assert.deepEqual([res.status, sha(w.a, 'dev'), git(w.a, ['branch', '--format=%(refname:short)'])], ['error', before, 'dev']);
    } },
  ]);
});
