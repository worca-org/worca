import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { outsOf } from './helpers/orchestrator-runners.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { checkRows } from './helpers/rows.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';

useTempHome(after);

const prevRunRootMode = process.env.WORCA_RUN_ROOT;
process.env.WORCA_RUN_ROOT = 'legacy';
after(() => {
  if (prevRunRootMode === undefined) delete process.env.WORCA_RUN_ROOT;
  else process.env.WORCA_RUN_ROOT = prevRunRootMode;
});

const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));

function branchList(dir) {
  return spawnSync('git', ['-C', dir, 'branch', '--format=%(refname:short)'])
    .stdout.toString().split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

test('a projectDir nested in an enclosing repo ends the run with an error; nothing is git-inited', async () => {
  const parent = tmpDir('worca-cc-parent-');
  created.push(parent);
  const gp = (a) => spawnSync('git', a, { cwd: parent });
  gp(['init', '-q', '-b', 'main']);
  gp(['config', 'user.email', 't@t']); gp(['config', 'user.name', 't']);
  await writeFile(join(parent, 'root.txt'), 'root\n');
  gp(['add', '-A']); gp(['commit', '-qm', 'init']);
  const sub = join(parent, 'sub');
  await mkdir(sub, { recursive: true });
  await writeFile(join(sub, 'app.txt'), 'app\n');

  const orch = createOrchestrator({ projectDir: sub, prompt: 'x', auto: true, claude: { mock: true } });
  let errors = 0;
  orch.on('error', () => { errors += 1; });
  const result = await orch.run();
  assert.equal(result.status, 'error', JSON.stringify(result));
  assert.equal(errors, 1);
  assert.equal(existsSync(join(sub, '.git')), false, 'sub must NOT be git-inited');
  assert.ok(!branchList(parent).some((b) => b.startsWith('worca-cc/')), 'parent repo must have no worca-cc/* branches');
  assert.equal(gp(['status', '--porcelain']).stdout.toString(), '?? sub/\n', 'the parent work tree only has the user\'s own untracked sub/');
});

test('no work is lost where Git or the workflow is unusual: new files a repository hides, files of a workflow that may not change the project, a commit that fails', { timeout: 120000 }, async () => {
  for (const [key, port] of [['planner', 'plan'], ['planSizer', 'split']]) {
    await writeGraphWorkflow({ id: `wf_only-${key}`, name: `Only ${key}`, domain: 'planning',
      nodes: [{ id: 'n_task', kind: 'task', x: 0, y: 0, config: {} }, { id: 'n_one', kind: 'agent', key, x: 300, y: 0, config: {} }, { id: 'n_end', kind: 'end', x: 600, y: 0, config: {} }],
      wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_one', port: 'task' } }, { id: 'w2', from: { node: 'n_one', port }, to: { node: 'n_end', port: 'result' } }] });
  }
  const rows = [
    { name: 'the repository hides new files', workflowId: 'wf_only-planner', config: ['status.showUntrackedFiles', 'no'], branch: { source: 'main' }, onBranch: true },
    { name: 'the workflow may not change the project', workflowId: 'wf_only-planSizer', branch: { source: 'main' }, onBranch: false, kept: 'not_written' },
    { name: 'the last commit of a run on the source branch fails', workflowId: 'wf_only-planner', config: ['commit.cleanup', 'no-such-mode'], branch: { source: 'main', sameAsSource: true }, onBranch: false, kept: 'commit_failed', mergeBack: [false, 'commit-failed'] },
  ];
  await checkRows([...rows, { ...rows.at(-1), mode: 'legacy' }].map((row) => ({ name: `${row.name}, ${row.mode || 'detached'}`, run: async () => {
    process.env.WORCA_RUN_ROOT = row.mode || 'detached';
    const repo = templateRepo('unusual', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' } });
    const git = (...a) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8' }).stdout.trim();
    if (row.config) git('config', ...row.config);
    const main = git('rev-parse', 'main');
    let orch;
    const step = async (ctx) => {
      await writeFile(join([...orch.workDirs.values()][0], 'new.txt'), 'the work\n');
      return { outputs: outsOf(ctx), verdict: ctx.verdict ? { issues: [], summary: '' } : null, summary: '' };
    };
    orch = createOrchestrator({ projectDir: repo, prompt: 'x', auto: true, claude: { mock: true }, branch: row.branch, workflowId: row.workflowId, runners: { producer: step, verifier: step, clarifier: step } });
    const res = await orch.run();
    const b = orch.getState().branch;
    const { feature, worktreeDir, commitFailed, mergeBack } = b;
    assert.deepEqual({
      status: res.status, main: git('rev-parse', 'main'), onBranch: git('ls-tree', '--name-only', feature).split('\n').includes('new.txt'),
      inFolder: existsSync(join(worktreeDir, 'new.txt')), kept: commitFailed?.code, mergeBack: mergeBack && [mergeBack.merged, mergeBack.kind],
    }, { status: 'done', main, onBranch: row.onBranch, inFolder: !row.onBranch, kept: row.kept, mergeBack: row.mergeBack });
  } })));
  process.env.WORCA_RUN_ROOT = 'legacy';
});
