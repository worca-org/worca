import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, rm, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { createWorktree, listLocalBranches } from '../src/core/worktree.mjs';
import { lookupPipelineRow, retainedWorkFor, branchRecordsOf } from '../src/core/artifacts.mjs';
import { updateBranchRecords } from '../src/core/checkout.mjs';
import { applyRetainedWork } from '../src/core/pipeline-delete.mjs';

useTempHome(after, 'worca-cc-apply-');
const created = [];
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const POSIX = { skip: process.platform === 'win32' ? 'hook scripts are POSIX shell' : false };
const FAILED = { code: 'commit_failed', step: 'commit', message: 'hook failed', at: '2026-10-14T10:00:00Z' };

async function retainedRun({ status = 'done', sameAsSource = false, runRootMode = 'legacy', files = {} } = {}) {
  const repo = templateRepo('apply', { branch: 'main', user: true, files: { 'README.md': '# hi\n', ...files } });
  created.push(repo);
  const { id, key, dir } = await seedPipeline(repo, { status, title: 'Add login',
    branch: { source: 'main', ...(sameAsSource ? { sameAsSource: true } : {}), runRootMode } });
  const wt = await createWorktree({ projectDir: repo, pipelineId: id, sourceBranch: 'main', featureBranch: `worca-cc/apply-${id}` });
  await writeFile(join(wt.worktreeDir, 'login.js'), 'export const login = () => true;\n');
  git(wt.worktreeDir, ['add', '-A']);
  updateBranchRecords(id, [key], (br) => {
    Object.assign(br, { feature: wt.branch, worktreeDir: wt.worktreeDir, worktreeRemoved: false, branchKept: true, commitFailed: { ...FAILED } });
    if (sameAsSource) br.mergeBack = { merged: false, kind: 'commit-failed', reason: "the run's last changes could not be committed", at: FAILED.at };
  });
  return { repo, id, key, wt, dir };
}
const recordOf = (key, id) => branchRecordsOf(lookupPipelineRow(key, id))[0][1];

test('applies: commits on the branch, clears the stamp, releases the worktree, keeps the branch', async () => {
  const { repo, id, key, wt, dir } = await retainedRun();
  const said = (narrative) => writeFile(join(dir, 'overview.json'), JSON.stringify({ narrative }));
  await said(`The login page signs in with ghp_${'A1b2C3d4E5'.repeat(4)}.`);
  const report = await applyRetainedWork({ key, id });
  assert.equal(git(repo, ['log', '-1', '--format=%B', wt.branch]).stdout.trim(),
    `worca: Add login\n\n1 file changed, 1 insertion(+)\n\nA  login.js (+1)\n\nWorca-Run: ${id}`, 'a secret in the words of the run never gets into git');
  assert.equal(report.failed.length, 0, JSON.stringify(report));
  assert.equal(report.applied.length, 1);
  const [a] = report.applied;
  assert.equal(a.committed, true);
  assert.equal(a.sha, git(repo, ['rev-parse', `refs/heads/${wt.branch}`]).stdout.trim());
  assert.equal(git(repo, ['log', '-1', '--format=%(trailers:key=Worca-Run,valueonly)', wt.branch]).stdout.trim(), id);
  assert.equal(git(repo, ['cat-file', '-e', `${wt.branch}:login.js`]).status, 0, 'the work is on the branch');
  assert.equal(existsSync(wt.worktreeDir), false, 'the worktree is released');
  assert.ok((await listLocalBranches(repo)).includes(wt.branch), 'the branch is kept');
  const br = recordOf(key, id);
  assert.equal(br.commitFailed, undefined);
  assert.equal(br.commit, a.sha);
  assert.equal(br.worktreeRemoved, true);
  assert.equal(br.branchKept, true);
  assert.equal(br.retainedApplied.sha, a.sha);
  assert.equal(retainedWorkFor(lookupPipelineRow(key, id)), null);
});

test('a commit that fails again keeps the worktree and the stamp, with git\'s new message', POSIX, async () => {
  const { repo, id, key, wt } = await retainedRun();
  const hook = join(repo, '.git', 'hooks', 'pre-commit');
  await writeFile(hook, '#!/bin/sh\necho "still failing: tests" >&2\nexit 1\n');
  await chmod(hook, 0o755);
  const report = await applyRetainedWork({ key, id });
  assert.equal(report.applied.length, 0);
  assert.equal(report.failed.length, 1);
  assert.match(report.failed[0].message, /still failing: tests/);
  assert.equal(report.remaining, 1);
  assert.equal(existsSync(wt.worktreeDir), true);
  const br = recordOf(key, id);
  assert.match(br.commitFailed.message, /still failing: tests/);
  assert.equal(br.commitFailed.code, 'commit_failed');
  assert.ok(retainedWorkFor(lookupPipelineRow(key, id)), 'still retained');
});

test('a retained worktree switched off the run\'s branch, or in the middle of a merge, is not applied: nothing committed, the worktree and stamp stay', async () => {
  const cases = {
    branch: ({ wt }) => { git(wt.worktreeDir, ['checkout', '-q', '--detach']); },
    add: async ({ repo, wt }) => {
      git(wt.worktreeDir, ['rm', '-q', '--cached', 'login.js']);
      for (const [dir, text] of [[wt.worktreeDir, 'ours\n'], [repo, 'theirs\n']]) { await writeFile(join(dir, 'README.md'), text); git(dir, ['commit', '-qam', text.trim()]); }
      assert.equal(git(wt.worktreeDir, ['merge', '-q', 'main']).status, 1);
    },
  };
  for (const [step, prepare] of Object.entries(cases)) {
    const run = await retainedRun();
    const { repo, id, key, wt } = run;
    await prepare(run);
    const seen = () => [git(repo, ['rev-parse', wt.branch]).stdout, git(wt.worktreeDir, ['status', '--porcelain']).stdout];
    const before = seen();
    const report = await applyRetainedWork({ key, id });
    assert.equal(report.applied.length, 0, JSON.stringify(report));
    assert.equal(report.failed[0].step, step);
    assert.equal(existsSync(wt.worktreeDir), true, 'never released: the work is on no branch');
    assert.deepEqual(seen(), before);
    assert.notEqual(git(repo, ['cat-file', '-e', `${wt.branch}:login.js`]).status, 0);
    assert.equal(recordOf(key, id).commitFailed.step, step);
    assert.ok(retainedWorkFor(lookupPipelineRow(key, id)), 'still retained');
  }
});
