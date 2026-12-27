import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { gitDir } from './helpers/git-dir.mjs';
import { _resetForTests } from '../src/core/db.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { newPipelineId, findPipelineRowById, listRunArtifacts } from '../src/core/artifacts.mjs';
import { NO_PROJECT_KEY, noProjectWorkDir } from '../src/core/store.mjs';
import { worcaHome } from '../src/core/projects.mjs';

const cp = createRequire(import.meta.url)('node:child_process');
const gitSpawns = { armed: false, sites: [] };
const SHELL = /^(.*[\\/])?(sh|bash|zsh|cmd(\.exe)?)$/i;
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync']) {
  const orig = cp[name];
  cp[name] = function (cmd, args, ...rest) {
    const argv = Array.isArray(args) ? args : [];
    const line = name === 'exec' || name === 'execSync' ? String(cmd) : SHELL.test(String(cmd)) ? argv.join(' ') : '';
    if (gitSpawns.armed && (/(^|[\\/])git(\.exe)?$/i.test(String(cmd)) || /(^|[\s;&|(])git\s/.test(line))) {
      gitSpawns.sites.push(`${name}(${cmd} ${argv.slice(0, 3).join(' ')}) ${new Error().stack.split('\n').slice(2, 5).map((l) => l.trim()).join(' < ')}`);
    }
    return orig.call(this, cmd, args, ...rest);
  };
}
syncBuiltinESMExports();

const host = gitDir('np-host');
const prevHome = process.env.WORCA_HOME;
process.env.WORCA_HOME = join(host, 'home');
mkdirSync(process.env.WORCA_HOME, { recursive: true });
_resetForTests();
after(() => {
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  _resetForTests();
  rmSync(host, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});
const hostGit = (...a) => execFileSync('git', ['-C', host, ...a]).toString().trim();

async function runNoProject(workflowId, prompt, { beforeTeardown = null, during = (teardown) => teardown() } = {}) {
  const pipelineId = newPipelineId();
  gitSpawns.sites = [];
  gitSpawns.armed = true;
  try {
    const orch = createOrchestrator({ workMode: 'none', pipelineId, projectKey: NO_PROJECT_KEY, projectDir: noProjectWorkDir(pipelineId), workflowId, prompt, claude: { mock: true }, auto: true });
    if (beforeTeardown) {
      const real = orch._teardownRunRoot.bind(orch);
      orch._teardownRunRoot = async () => { await beforeTeardown(orch); return during(real); };
    }
    const res = await orch.run();
    return { orch, res, gitCalls: gitSpawns.sites.slice(), pipelineId };
  } finally { gitSpawns.armed = false; }
}

test('never process.cwd(): a run without a project needs its id and works only in its own folder', () => {
  assert.throws(() => createOrchestrator({ workMode: 'none', prompt: 'x', claude: { mock: true } }), /without a project/);
  assert.throws(() => createOrchestrator({ workMode: 'none', pipelineId: 'abcd1234', projectDir: host, prompt: 'x', claude: { mock: true } }),
    /without a project/);
  assert.throws(() => createOrchestrator({ workMode: 'none', pipelineId: 'abcd1234', projectDir: noProjectWorkDir('ffff0000'), prompt: 'x', claude: { mock: true } }),
    /without a project/, 'another run\'s work folder is not its own');
  for (const workMode of [undefined, 'git', 'folder']) {
    assert.throws(() => createOrchestrator({ workMode, projectDir: noProjectWorkDir('ffff0000'), prompt: 'x', claude: { mock: true } }),
      /without a project/, `a ${workMode || 'default'} run never takes a run's work folder`);
  }
  const cwd = process.cwd();
  mkdirSync(noProjectWorkDir('ffff0000'), { recursive: true });
  process.chdir(noProjectWorkDir('ffff0000'));
  try {
    assert.throws(() => createOrchestrator({ prompt: 'x', claude: { mock: true } }), /without a project/);
  } finally {
    process.chdir(cwd);
    rmSync(join(worcaHome(), 'runs', 'ffff0000'), { recursive: true, force: true });
  }
  const o = createOrchestrator({ workMode: 'none', pipelineId: 'abcd1234', prompt: 'x', claude: { mock: true } });
  assert.equal(o.projectDir, noProjectWorkDir('abcd1234'));
  const r = createOrchestrator({ resume: { row: { id: 'abcd1234', project_key: NO_PROJECT_KEY, branch: null }, resumePoint: null, steps: [] }, claude: { mock: true } });
  assert.deepEqual([r.workMode, r.projectDir], ['none', noProjectWorkDir('abcd1234')]);
});

test('the default workflow with no project: done, 0 git spawns, work/ kept as artifacts, the host repo untouched', { timeout: 180000 }, async () => {
  const head = hostGit('rev-parse', 'HEAD');
  const { orch, res, gitCalls, pipelineId } = await runNoProject('wf_default', 'Make a hello page');
  assert.equal(res.status, 'done', res.error);
  assert.deepEqual(gitCalls, []);
  const row = findPipelineRowById(pipelineId);
  assert.equal(row.project_key, NO_PROJECT_KEY);
  assert.ok(existsSync(join(orch.pipeline.dir, 'work', 'src', 'feature.mjs')), 'the mock implementer wrote into its cwd');
  assert.ok((await listRunArtifacts(pipelineId)).some((a) => a.kind === 'work' && a.relPath === 'work/src/feature.mjs'));
  assert.equal(existsSync(join(worcaHome(), 'runs', pipelineId)), false, 'the run root is gone');
  assert.equal(hostGit('rev-parse', 'HEAD'), head);
  assert.equal(hostGit('worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 1);
  assert.deepEqual(hostGit('branch', '--format=%(refname:short)').split('\n'), [hostGit('rev-parse', '--abbrev-ref', 'HEAD')]);
  assert.equal(existsSync(join(orch.pipeline.dir, 'work', '.git')), false);
});

test('work/ that cannot be copied keeps the run root, records why, and indexes nothing', { timeout: 180000 }, async () => {
  const { orch, res, pipelineId } = await runNoProject('wf_default', 'Make a hello page', { beforeTeardown: (o) => writeFileSync(join(o.pipeline.dir, 'work'), 'in the way') });
  assert.equal(res.status, 'done', res.error);
  const work = join(worcaHome(), 'runs', pipelineId, 'work');
  assert.ok(existsSync(join(work, 'src', 'feature.mjs')), 'the run root and its work/ are kept');
  const { retain } = JSON.parse(readFileSync(join(orch.pipeline.dir, 'run.json'), 'utf8'));
  assert.equal(retain.reason, 'work_copy_failed');
  assert.equal((await listRunArtifacts(pipelineId)).some((a) => a.kind === 'work'), false);
});
