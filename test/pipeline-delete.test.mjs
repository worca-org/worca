import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, rm, readdir, chmod, rename, lstat, symlink } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { archiveKeepsWork, deletePipeline, discardRetainedWorktrees, purgePipeline, restorePipeline } from '../src/core/pipeline-delete.mjs';
import {
  recordArtifact, listArtifacts, writeStoreMeta, readPipelineByKey, retainedWorkFor, runDirForRow, listAllPipelines,
} from '../src/core/artifacts.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import {
  listLocalBranches, createWorktree, sweepRunRoots, snapshotWorktreePatch,
} from '../src/core/worktree.mjs';
import { writeRunManifest, updateRunManifest } from '../src/core/run-manifest.mjs';
import { deleteWorkspace } from '../src/core/workspaces.mjs';
import { finishCutShortArchives, pruneOldRuns } from '../src/core/run-retention.mjs';
import { deletedBranches } from '../src/shared/run-bulk.mjs';
import { checkoutRun, discardCheckout, updateBranchRecords, withRunLock } from '../src/core/checkout.mjs';
import { createSchedule, createTicket } from '../src/core/scheduler.mjs';
import { createRunSequence } from '../src/core/run-sequences.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { checkRows } from './helpers/rows.mjs';
import { gitCalls } from './helpers/git-calls.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { _testing as guardTesting } from '../src/core/git-guard.mjs';
import { claimForArchive } from '../src/core/runs/run-ownership.mjs';
import { noteFreedBranch } from '../src/core/runs/freed-branches.mjs';
import { gitCommonDir } from '../src/core/worktree-registry.mjs';
import { agentWorktree, isRegistered, moveAway, worktreeOutOfReach } from './helpers/own-worktree.mjs';
import { RESPELLED, respelledTmpDir, tmpDir } from './helpers/tmp.mjs';
import { withUnopenable } from './helpers/fs-gate.mjs';
import { withNoGit } from './helpers/git-off.mjs';

const POSIX_SHIM = { skip: process.platform === 'win32' ? 'fake claude shim is a POSIX shell script (no .exe stand-in on Windows)' : false };

const created = [];
after(() => {
  _resetForTests();
  return Promise.all(created.map((d) => rm(d, { recursive: true, force: true })));
});

async function freshRepo() {
  const dir = templateRepo('del-repo', { branch: 'main', user: true, files: { 'README.md': '# hi\n' } });
  created.push(dir);
  return dir;
}

async function freshStore(repoDir, { id, base, datePrefix, status, branch, title }) {
  const home = tmpDir('worca-cc-del-store-');
  created.push(home);
  _resetForTests(); process.env.WORCA_HOME = home;
  const key = 'proj-00000001';
  const root = join(home, '.worca-cc', 'store', key);
  const pdir = join(root, 'pipelines', `${datePrefix}-${base}-${id}`);
  await mkdir(join(pdir, 'extras'), { recursive: true });
  await writeFile(join(pdir, 'prompt.md'), `# ${title ?? 'Add login screen'}\n`, 'utf8');
  await mkdir(join(root, 'plans'), { recursive: true });
  await mkdir(join(root, 'reviews'), { recursive: true });
  await writeFile(join(root, 'plans', `${datePrefix}-${base}.md`), '# plan', 'utf8');
  await writeFile(join(root, 'plans', `${datePrefix}-${base}-v2.md`), '# plan v2', 'utf8');
  await writeFile(join(root, 'reviews', `${datePrefix}-${base}-impl-review.md`), '# r', 'utf8');
  await writeFile(join(root, 'reviews', `${datePrefix}-${base}-plan-review.md`), '# r', 'utf8');
  await writeFile(join(root, 'plans', `${datePrefix}-${base}-extra.md`), '# keep', 'utf8');
  writeStoreMeta(key, 'project', { key, name: 'Proj', path: repoDir });
  seedPipelineRow({ id, projectKey: key, title: title ?? 'Add login screen', status,
    baseName: base, datePrefix,
    branch: branch === undefined ? null : branch });
  recordArtifact(id, 'plan', `plans/${datePrefix}-${base}.md`);
  recordArtifact(id, 'plan', `plans/${datePrefix}-${base}-v2.md`);
  recordArtifact(id, 'review', `reviews/${datePrefix}-${base}-impl-review.md`);
  recordArtifact(id, 'review', `reviews/${datePrefix}-${base}-plan-review.md`);
  return { home, key, root, pdir };
}

async function freshWorkspaceStore({ wkey, id, base, datePrefix, status, title, members }) {
  const home = tmpDir('worca-cc-del-ws-');
  created.push(home);
  _resetForTests(); process.env.WORCA_HOME = home;
  const root = join(home, '.worca-cc', 'store', 'workspaces', wkey);
  const pdir = join(root, 'pipelines', `${datePrefix}-${base}-${id}`);
  await mkdir(pdir, { recursive: true });
  const branches = {};
  const projects = [];
  for (let i = 0; i < members.length; i++) {
    const pk = `member-0000000${i + 1}`;
    projects.push({ projectKey: pk, projectDir: members[i].projectDir, projectName: `m${i}` });
    branches[pk] = members[i].branch;
  }
  await writeFile(join(pdir, 'prompt.md'), `# ${title ?? 'Add login screen'}\n`, 'utf8');
  await mkdir(join(root, 'plans'), { recursive: true });
  await mkdir(join(root, 'reviews'), { recursive: true });
  await writeFile(join(root, 'plans', `${datePrefix}-${base}.md`), '# plan', 'utf8');
  await writeFile(join(root, 'reviews', `${datePrefix}-${base}-impl-review.md`), '# r', 'utf8');
  await writeFile(join(root, 'plans', `${datePrefix}-${base}-extra.md`), '# keep', 'utf8');
  seedPipelineRow({
    id, projectKey: 'ws-primary-00000001', workspaceKey: wkey, target: 'workspace',
    title: title ?? 'Add login screen', status, baseName: base, datePrefix,
    workspaceMeta: { workspaceId: wkey, workspaceName: 'demo', projectKeys: projects.map((p) => p.projectKey), projects, branches },
  });
  recordArtifact(id, 'plan', `plans/${datePrefix}-${base}.md`);
  recordArtifact(id, 'review', `reviews/${datePrefix}-${base}-impl-review.md`);
  return { home, root, pdir };
}

test('deletePipeline removes dir, indexed plan/review files, local branch; keeps non-indexed siblings + remote', async () => {
  const repo = await freshRepo();
  const { worktreeDir, branch } = await createWorktree({
    projectDir: repo, pipelineId: 'abc123', sourceBranch: 'main',
    featureBranch: 'worca-cc/add-login-screen-abc123',
  });
  const prev = process.env.WORCA_HOME;
  const { root, pdir } = await freshStore(repo, {
    id: 'abc123', base: 'add-login-screen', datePrefix: '04-06-26', status: 'done',
    title: 'Add login screen', branch: { source: 'main', feature: branch, worktreeDir },
  });
  try {
    const report = await deletePipeline({ key: 'proj-00000001', id: 'abc123' });
    assert.ok(report && report.ok);
    assert.equal(existsSync(pdir), false, 'pipeline dir removed');
    const plans = await readdir(join(root, 'plans'));
    assert.deepEqual(plans.sort(), ['04-06-26-add-login-screen-extra.md'], 'only the non-indexed sibling survives');
    const reviews = await readdir(join(root, 'reviews'));
    assert.equal(reviews.length, 0, 'both indexed review md removed');
    assert.equal(existsSync(worktreeDir), false, 'worktree gone');
    assert.ok(!(await listLocalBranches(repo)).includes(branch), 'local branch deleted');
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('archive keeps a branch that a worktree out of reach holds, and says so; the run\'s own missing checkout is no reason', async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/shared-branch';
  const archive = {
    project: async (repo, branch) => {
      await freshStore(repo, { id: 'reach001', base: 'reach', datePrefix: '22-12-26', status: 'done', branch });
      return deletePipeline({ key: 'proj-00000001', id: 'reach001' });
    },
    workspace: async (repo, branch) => {
      await freshWorkspaceStore({ wkey: 'wks-reach-0000aaaa', id: 'wsreach1', base: 'reach', datePrefix: '22-12-26', status: 'done', members: [{ projectDir: repo, branch }] });
      return deletePipeline({ workspaceKey: 'wks-reach-0000aaaa', id: 'wsreach1' });
    },
  };
  const cases = Object.entries(archive).flatMap(([kind, run]) => [
    { name: `${kind}: the person's own worktree holds the run's branch`, run: async () => {
      const repo = await freshRepo();
      gitIn(repo, 'branch', feature);
      const own = worktreeOutOfReach(repo, feature);
      const commit = gitIn(repo, 'rev-parse', feature).stdout.trim();
      const report = await run(repo, { source: 'main', feature, commit, worktreeDir: join(repo, '.worca-cc', 'worktrees', 'long-gone'), worktreeRemoved: true, branchKept: true });
      assert.equal(report.ok, true);
      assert.ok(report.warnings.some((w) => /branch-delete/.test(w) && w.includes(feature)), JSON.stringify(report.warnings));
      assert.equal(report.branch, null, 'no branch is reported as removed');
      own.assertKept(kind);
    } },
    { name: `${kind}: the run's branch goes, the person's other worktree stays`, run: async () => {
      const repo = await freshRepo();
      const own = worktreeOutOfReach(repo, 'theirs');
      const wt = await createWorktree({ projectDir: repo, pipelineId: 'mine01', sourceBranch: 'main', featureBranch: feature });
      const report = await run(repo, { source: 'main', feature, worktreeDir: wt.worktreeDir });
      assert.deepEqual(report.warnings, []);
      assert.ok(!(await listLocalBranches(repo)).includes(feature));
      own.assertKept(kind);
    } },
    { name: `${kind}: the run's own checkout was deleted by hand`, run: async () => {
      const repo = await freshRepo();
      const wt = await createWorktree({ projectDir: repo, pipelineId: 'mine02', sourceBranch: 'main', featureBranch: feature });
      await rm(wt.worktreeDir, { recursive: true, force: true });
      const report = await run(repo, { source: 'main', feature, worktreeDir: wt.worktreeDir });
      assert.deepEqual(report.warnings, []);
      assert.ok(!(await listLocalBranches(repo)).includes(feature), 'its branch goes with the run');
    } },
    ...[
      ['a person checked the run out and moved the folder', { checkout: { at: '2026-12-22T00:00:00Z', policy: 'on-demand' } }],
      ['a person moved the checkout whose last work could not be committed', { commitFailed: { code: 'commit_failed', step: 'commit', message: 'hook failed', at: '2026-12-22T00:00:00Z' } }],
    ].map(([name, record]) => ({ name: `${kind}: ${name}`, run: async () => {
      const repo = await freshRepo();
      const wt = await createWorktree({ projectDir: repo, pipelineId: 'mine03', sourceBranch: 'main', featureBranch: feature });
      gitIn(wt.worktreeDir, 'commit', '-q', '--allow-empty', '-m', 'their commit in the checkout');
      const tip = gitIn(wt.worktreeDir, 'rev-parse', 'HEAD').stdout.trim();
      const putBack = moveAway(wt.worktreeDir);
      const report = await run(repo, { source: 'main', feature, worktreeDir: wt.worktreeDir, ...record });
      assert.ok(report.warnings.some((w) => w.includes(`kept ${feature}: its checkout`) && w.includes(wt.worktreeDir)), JSON.stringify(report.warnings));
      assert.equal(gitIn(repo, 'rev-parse', `refs/heads/${feature}`).stdout.trim(), tip);
      assert.ok(isRegistered(repo, wt.worktreeDir));
      putBack();
      assert.equal(gitIn(wt.worktreeDir, 'rev-parse', 'HEAD').stdout.trim(), tip, 'the moved checkout works once it is back');
    } })),
    { name: `${kind}: a folder of the person's was linked to the run and is gone`, run: async () => {
      const repo = await freshRepo();
      gitIn(repo, 'branch', feature);
      const report = await run(repo, { source: 'main', feature, worktreeDir: join(repo, '.worca-cc', 'worktrees', 'long-gone'), worktreeRemoved: true, branchKept: true,
        checkout: { at: '2026-12-22T00:00:00Z', policy: 'external', external: true, dir: join(repo, '..', 'no-such-folder') } });
      assert.deepEqual(report.warnings, []);
      assert.ok(!(await listLocalBranches(repo)).includes(feature), 'git has no worktree on it, so nothing of theirs is on it');
    } },
  ]);
  try { await checkRows(cases); }
  finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('archive forgets the worktrees an agent made anywhere in the run root, one that holds the run\'s branch too', async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/inner01';
  try {
    await checkRows(['project', 'workspace'].map((kind) => ({ name: kind, run: async () => {
      const repo = await freshRepo();
      const own = worktreeOutOfReach(repo, 'theirs');
      const store = kind === 'project'
        ? await freshStore(repo, { id: 'inner001', base: 'inner', datePrefix: '23-12-26', status: 'stopped', branch: null })
        : await freshWorkspaceStore({ wkey: 'wks-inner-0000aaaa', id: 'inner001', base: 'inner', datePrefix: '23-12-26', status: 'stopped', members: [{ projectDir: repo, branch: null }] });
      const runRoot = join(store.home, '.worca-cc', 'runs', 'inner001');
      const wt = await createWorktree({ projectDir: repo, pipelineId: 'inner001', sourceBranch: 'main', featureBranch: feature, baseDir: join(runRoot, 'repos'), checkoutName: 'm' });
      gitIn(wt.worktreeDir, 'checkout', '-q', '--detach');
      const br = { source: 'main', feature, worktreeDir: wt.worktreeDir, runRootMode: 'detached' };
      if (kind === 'project') getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify(br), 'inner001');
      else getDb().prepare("UPDATE pipelines SET workspace_meta = json_set(workspace_meta, '$.branches', json(?)) WHERE id = ?").run(JSON.stringify({ 'member-00000001': br }), 'inner001');
      const inCheckout = agentWorktree(repo, join(wt.worktreeDir, 'sub', 'task'), 'agent-task');
      const holdsTheRuns = agentWorktree(repo, join(runRoot, 'scratch', 'copy'), feature);
      const report = await deletePipeline({ ...(kind === 'project' ? { key: store.key } : { workspaceKey: 'wks-inner-0000aaaa' }), id: 'inner001' });
      assert.deepEqual([report.warnings, existsSync(runRoot)], [[], false]);
      assert.ok(!(await listLocalBranches(repo)).includes(feature), 'the run\'s branch goes with it');
      inCheckout.assertForgotten('below the checkout');
      holdsTheRuns.assertForgotten('beside it, in the run root');
      own.assertKept('the person\'s own');
    } })));
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('an archive the server stopped in: the next Archive finishes it, wherever it stopped, and only then does one find nothing to do', async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/cut-short';
  try {
    await checkRows([
      { name: 'right after it noted what its branch was at', before: async () => {} },
      { name: 'the checkout and the branch are gone', before: async ({ repo, wt }) => { gitIn(repo, 'worktree', 'remove', '--force', wt.worktreeDir); gitIn(repo, 'branch', '-D', feature); } },
      { name: 'only the run root is left', before: async ({ repo, wt, pdir, root }) => { await rm(pdir, { recursive: true }); await rm(join(root, 'plans', '23-12-26-cut.md')); getDb().prepare('DELETE FROM artifacts WHERE pipeline_id = ?').run('cut00001'); gitIn(repo, 'worktree', 'remove', '--force', wt.worktreeDir); gitIn(repo, 'branch', '-D', feature); }, runRoot: true },
      { name: 'only the artifact rows and their files are left', before: async ({ repo, wt, pdir }) => { await rm(pdir, { recursive: true }); gitIn(repo, 'worktree', 'remove', '--force', wt.worktreeDir); gitIn(repo, 'branch', '-D', feature); } },
    ].map(({ name, before, runRoot }) => ({ name, run: async () => {
      const repo = await freshRepo();
      const wt = await createWorktree({ projectDir: repo, pipelineId: 'cut00001', sourceBranch: 'main', featureBranch: feature });
      const { key, home, root, pdir } = await freshStore(repo, { id: 'cut00001', base: 'cut', datePrefix: '23-12-26', status: 'done', branch: { source: 'main', feature, worktreeDir: wt.worktreeDir } });
      const rr = join(home, '.worca-cc', 'runs', 'cut00001');
      if (runRoot) await mkdir(join(rr, 'repos'), { recursive: true });
      const claim = claimForArchive('cut00001');
      noteTip('cut00001', gitIn(repo, 'rev-parse', feature).stdout.trim());
      await before({ repo, wt, pdir, root });
      const report = await deletePipeline({ key, id: 'cut00001' });
      assert.deepEqual([report.alreadyArchived, report.archived, report.warnings], [undefined, true, []]);
      assert.deepEqual([pdir, rr, wt.worktreeDir, join(root, 'plans', '23-12-26-cut.md')].filter(existsSync), []);
      assert.ok(!(await listLocalBranches(repo)).includes(feature));
      assert.deepEqual(await listArtifacts('cut00001'), []);
      assert.equal(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get('cut00001').archived_at, claim, 'archived when it was asked for');
      assert.equal((await deletePipeline({ key, id: 'cut00001' })).alreadyArchived, true);
    } })));
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('two archives of one run at once, from two processes: one does it, the other finds it done', async () => {
  const prev = process.env.WORCA_HOME;
  try {
    const repo = await freshRepo();
    const { key } = await freshStore(repo, { id: 'twice001', base: 'twice', datePrefix: '23-12-26', status: 'done', branch: null });
    const both = await Promise.all([0, 1].map(() => deletePipeline({ key, id: 'twice001' })));
    assert.deepEqual(both.map((r) => !!r.alreadyArchived).sort(), [false, true]);
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

const noteTip = (id, tip, more) => getDb().prepare("UPDATE pipelines SET branch = json_set(branch, '$.archiveBranch', json(?)) WHERE id = ?").run(JSON.stringify({ tip, ...more }), id);

test('an archive that is finished later deletes its own branch and no other of that name', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/reused';
  const tipOf = (repo) => gitIn(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${feature}`).stdout.trim();
  const commitOn = (repo) => { gitIn(repo, 'checkout', '-q', feature); gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'newer work'); gitIn(repo, 'checkout', '-q', 'main'); return tipOf(repo); };
  const leftover = async (kind) => {
    const repo = await freshRepo();
    gitIn(repo, 'branch', feature);
    const br = { source: 'main', feature, worktreeRemoved: true, branchKept: true };
    const { home } = kind === 'project' ? await freshStore(repo, { id: 'left0001', base: 'left', datePrefix: '23-12-26', status: 'done', branch: br })
      : await freshWorkspaceStore({ wkey: 'wks-left-0000aaaa', id: 'left0001', base: 'left', datePrefix: '23-12-26', status: 'done', members: [{ projectDir: repo, branch: br }] });
    const scope = kind === 'project' ? { key: 'proj-00000001' } : { workspaceKey: 'wks-left-0000aaaa' };
    const locked = join(home, '.worca-cc', 'runs', 'left0001', 'locked');
    await mkdir(locked, { recursive: true }); await writeFile(join(locked, 'x'), 'x'); await chmod(locked, 0o500);
    const first = await deletePipeline({ ...scope, id: 'left0001' });
    await chmod(locked, 0o700);
    assert.ok(first.warnings.some((w) => /^run-root/.test(w)), JSON.stringify(first.warnings));
    assert.equal(tipOf(repo), '', 'the run\'s branch went');
    return { repo, projectKey: kind === 'project' ? 'proj-00000001' : 'member-00000001', again: () => purgePipeline({ ...scope, id: 'left0001' }) };
  };
  try {
    await checkRows([
      ...['project', 'workspace'].flatMap((kind) => [
        { name: `${kind}: another run made the branch again and has a commit on it`, run: async () => {
          const { repo, projectKey, again } = await leftover(kind);
          gitIn(repo, 'branch', feature);
          const tip = commitOn(repo);
          seedPipelineRow({ id: 'newer001', projectKey, status: 'done', branch: { source: 'main', feature } });
          assert.deepEqual([(await again()).deleted, tipOf(repo)], [true, tip]);
        } },
        { name: `${kind}: a person made the branch again where it was`, run: async () => {
          const { repo, again } = await leftover(kind);
          gitIn(repo, 'branch', feature);
          const tip = tipOf(repo);
          assert.deepEqual([(await again()).deleted, tipOf(repo)], [true, tip]);
        } },
      ]),
      ...[
        { name: 'the server stopped right after the branch went, and a person made it again', tip: 'the old one', kept: /kept worca-cc\/reused: it has moved/ },
        { name: 'the server stopped before anything was noted', kept: /kept worca-cc\/reused: / },
        { name: 'the server stopped before the branch went', tip: 'its own', kept: null },
      ].map(({ name, tip, kept }) => ({ name, run: async () => {
        const repo = await freshRepo();
        gitIn(repo, 'branch', feature);
        const old = tipOf(repo);
        const now = commitOn(repo);
        const { key } = await freshStore(repo, { id: 'left0002', base: 'left', datePrefix: '23-12-26', status: 'done', branch: { source: 'main', feature, ...(tip === 'its own' ? { commit: now } : {}) } });
        claimForArchive('left0002');
        if (tip) noteTip('left0002', tip === 'its own' ? now : old);
        const report = await deletePipeline({ key, id: 'left0002' });
        assert.deepEqual([tipOf(repo), report.warnings.length], kept ? [now, 1] : ['', 0], JSON.stringify(report.warnings));
        if (kept) assert.match(report.warnings[0], kept);
      } })),
    ]);
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('an archive that failed starts from nothing the next time: the branch it could not delete goes then, with what the run has committed since', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/retry';
  const repo = await freshRepo();
  const holder = join(tmpDir('holder-'), 'w');
  gitIn(repo, 'worktree', 'add', '-q', '-b', feature, holder);
  const { key, pdir } = await freshStore(repo, { id: 'retry001', base: 'retry', datePrefix: '23-12-26', status: 'done', branch: { source: 'main', feature } });
  const locked = join(pdir, 'extras');
  await writeFile(join(locked, 'x.md'), 'x'); await chmod(locked, 0o500);
  try {
    await assert.rejects(deletePipeline({ key, id: 'retry001' }));
    await chmod(locked, 0o700);
    gitIn(holder, 'commit', '-q', '--allow-empty', '-m', 'after the first try');
    updateBranchRecords('retry001', [key], (br) => { br.commit = gitIn(holder, 'rev-parse', 'HEAD').stdout.trim(); });
    gitIn(repo, 'worktree', 'remove', '--force', holder);
    assert.deepEqual((await deletePipeline({ key, id: 'retry001' })).warnings, []);
    assert.ok(!(await listLocalBranches(repo)).includes(feature));
  } finally {
    if (existsSync(locked)) await chmod(locked, 0o700);
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('archive keeps a branch another run in the list works on too, says which, and the last of them takes it', async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/two-"runs"-é';
  try {
    await checkRows([
      { name: 'a project run', second: (repo) => seedPipelineRow({ id: 'shared02', projectKey: 'proj-00000001', status: 'done', branch: { source: 'main', feature, worktreeDir: join(repo, 'gone') } }), scope: { key: 'proj-00000001' } },
      { name: 'a workspace run', second: (repo) => seedPipelineRow({ id: 'shared02', projectKey: 'other-0000bbbb', workspaceKey: 'wks-shared-0000aaaa', target: 'workspace', status: 'paused',
        workspaceMeta: { projects: [{ projectKey: 'proj-00000001', projectDir: repo }], branches: { 'proj-00000001': { source: 'main', feature } } } }), scope: { workspaceKey: 'wks-shared-0000aaaa' } },
    ].map(({ name, second, scope }) => ({ name, run: async () => {
      const repo = await freshRepo();
      gitIn(repo, 'branch', feature);
      const { key } = await freshStore(repo, { id: 'shared01', base: 'shared', datePrefix: '23-12-26', status: 'done', branch: { source: 'main', feature } });
      second(repo);
      const first = await deletePipeline({ key, id: 'shared01' });
      assert.ok(first.warnings.length === 1 && first.warnings[0].includes(`kept ${feature}`) && first.warnings[0].includes('shared02'), JSON.stringify(first.warnings));
      assert.deepEqual([first.branch, (await listLocalBranches(repo)).includes(feature)], [null, true]);
      assert.deepEqual((await deletePipeline({ ...scope, id: 'shared02' })).warnings, []);
      assert.ok(!(await listLocalBranches(repo)).includes(feature));
    } })));
    const repo = await freshRepo();
    gitIn(repo, 'branch', feature);
    const { key } = await freshStore(repo, { id: 'shared03', base: 'shared', datePrefix: '23-12-26', status: 'done', branch: { source: 'main', feature } });
    seedPipelineRow({ id: 'elsewhr1', projectKey: 'other-0000bbbb', status: 'done', branch: { source: 'main', feature } });
    seedPipelineRow({ id: 'never001', projectKey: key, status: 'error', branch: { source: 'main', plannedFeature: feature } });
    seedPipelineRow({ id: 'restord1', projectKey: key, status: 'done', branch: { source: 'main', feature, archiveBranch: { tip: 'x', gone: true } } });
    seedPipelineRow({ id: 'dropped1', projectKey: key, status: 'done', branch: { source: 'main', feature, branchDeleted: DROPPED } });
    seedPipelineRow({ id: 'atest001', projectKey: key, status: 'done', branch: { source: 'main', feature } });
    getDb().prepare("UPDATE pipelines SET is_test = 1 WHERE id = 'atest001'").run();
    assert.deepEqual((await deletePipeline({ key, id: 'shared03' })).warnings, []);
    assert.ok(!(await listLocalBranches(repo)).includes(feature));
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('finishing an archive that fails again: the run stays archived, for the next try', { skip: process.platform === 'win32' }, async () => {
  const prev = process.env.WORCA_HOME;
  const repo = await freshRepo();
  const { key, pdir } = await freshStore(repo, { id: 'cut00002', base: 'cut', datePrefix: '23-12-26', status: 'done' });
  const claim = claimForArchive('cut00002');
  const locked = join(pdir, 'extras');
  await writeFile(join(locked, 'x.md'), 'x');
  await chmod(locked, 0o500);
  try {
    if (process.getuid() !== 0) {
      await assert.rejects(deletePipeline({ key, id: 'cut00002' }));
      assert.equal(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get('cut00002').archived_at, claim);
    }
    await chmod(locked, 0o700);
    assert.equal((await deletePipeline({ key, id: 'cut00002' })).archived, true);
    assert.equal(existsSync(pdir), false);
  } finally {
    if (existsSync(locked)) await chmod(locked, 0o700);
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('Δ8: Discard on a not_written run removes the branch; Discard on a commit_failed run keeps it', async () => {
  const prev = process.env.WORCA_HOME;
  try {
    for (const [id, code] of [['notwr001', 'not_written'], ['notwr002', 'commit_failed']]) {
      const repo = await freshRepo();
      const wt = await createWorktree({ projectDir: repo, pipelineId: id, sourceBranch: 'main', featureBranch: `worca-cc/${id}` });
      const baseSha = spawnSync('git', ['-C', wt.worktreeDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
      await mkdir(join(wt.worktreeDir, 'src'), { recursive: true });
      await writeFile(join(wt.worktreeDir, 'src', 'x.js'), 'left uncommitted\n');
      await freshStore(repo, {
        id, base: 'not-written', datePrefix: '04-12-26', status: 'done',
        branch: {
          source: 'main', feature: wt.branch, worktreeDir: wt.worktreeDir, baseSha, worktreeRemoved: false, branchKept: true,
          commitFailed: { code, step: code === 'not_written' ? 'not-written' : 'commit', message: 'm', at: new Date().toISOString() },
        },
      });
      const report = await discardRetainedWorktrees({ key: 'proj-00000001', id });
      assert.equal(report.discarded, true, code);
      assert.equal(existsSync(wt.worktreeDir), false, `${code}: the checkout is released`);
      assert.equal(report.patches.length, 1, `${code}: the patch is saved first`);
      const { state } = await readPipelineByKey('proj-00000001', id);
      assert.equal(state.branch.commitFailed, undefined, code);
      if (code === 'not_written') {
        assert.ok(!(await listLocalBranches(repo)).includes(wt.branch), 'the empty branch goes with the files (README Q12)');
        assert.equal(state.branch.branchKept, false);
        assert.equal(state.branch.branchDeleted?.reason, 'unchanged');
      } else {
        assert.ok((await listLocalBranches(repo)).includes(wt.branch), 'a failed commit\'s branch is kept');
        assert.equal(state.branch.branchKept, true);
        assert.equal(state.branch.branchDeleted, undefined);
      }
    }
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

async function notWrittenCheckout(repo, id, { reused }) {
  const featureBranch = `worca-cc/${id}`;
  if (reused) {
    spawnSync('git', ['-C', repo, 'branch', featureBranch], { encoding: 'utf8' });
    spawnSync('git', ['-C', repo, 'checkout', '-q', featureBranch], { encoding: 'utf8' });
    spawnSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'the person\'s own work'], { encoding: 'utf8' });
    spawnSync('git', ['-C', repo, 'checkout', '-q', 'main'], { encoding: 'utf8' });
  }
  const wt = await createWorktree({ projectDir: repo, pipelineId: id, sourceBranch: 'main', featureBranch });
  const head = spawnSync('git', ['-C', wt.worktreeDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  await writeFile(join(wt.worktreeDir, 'x.js'), 'left uncommitted\n');
  const branch = { source: 'main', feature: wt.branch, worktreeDir: wt.worktreeDir, startHead: head, worktreeRemoved: false, branchKept: true,
    ...(reused ? { reusedExisting: true } : { baseSha: head }),
    commitFailed: { code: 'not_written', step: 'not-written', message: 'm', at: new Date().toISOString() } };
  return { wt, branch, head };
}

test('Δ8: Discard on a not_written run that reused the person\'s branch (no baseSha) keeps that branch', async () => {
  const prev = process.env.WORCA_HOME;
  try {
    const repo = await freshRepo();
    const { wt, branch, head } = await notWrittenCheckout(repo, 'notwr003', { reused: true });
    await freshStore(repo, { id: 'notwr003', base: 'not-written', datePrefix: '04-12-26', status: 'done', branch });
    const report = await discardRetainedWorktrees({ key: 'proj-00000001', id: 'notwr003' });
    assert.equal(report.discarded, true);
    assert.equal(existsSync(wt.worktreeDir), false, 'the checkout is released');
    assert.equal(gitIn(repo, 'rev-parse', `refs/heads/${wt.branch}`).stdout.trim(), head, 'the person\'s branch is kept');
    const { state } = await readPipelineByKey('proj-00000001', 'notwr003');
    assert.equal(state.branch.branchDeleted, undefined);
    assert.equal(state.branch.branchKept, true);
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('Δ8: Discard on a not_written workspace run reads each member\'s own record: its own branch goes, a reused one stays', async () => {
  const prev = process.env.WORCA_HOME;
  try {
    const repoA = await freshRepo();
    const repoB = await freshRepo();
    const a = await notWrittenCheckout(repoA, 'notwrws1', { reused: false });
    const b = await notWrittenCheckout(repoB, 'notwrws1', { reused: true });
    await freshWorkspaceStore({ wkey: 'wks-notwr-0000bbbb', id: 'notwrws1', base: 'not-written', datePrefix: '04-12-26', status: 'done',
      members: [{ projectDir: repoA, branch: a.branch }, { projectDir: repoB, branch: b.branch }] });
    const report = await discardRetainedWorktrees({ workspaceKey: 'wks-notwr-0000bbbb', id: 'notwrws1' });
    assert.equal(report.discarded, true);
    assert.ok(!(await listLocalBranches(repoA)).includes(a.wt.branch), 'A: the branch this run made and never moved goes');
    assert.equal(gitIn(repoB, 'rev-parse', `refs/heads/${b.wt.branch}`).stdout.trim(), b.head, 'B: the reused branch stays');
    const { state } = await readPipelineByKey('workspaces/wks-notwr-0000bbbb', 'notwrws1');
    assert.deepEqual(Object.values(state.branches).map((br) => br.branchDeleted?.reason ?? null), ['unchanged', null]);
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('discardRetainedWorktrees snapshots untracked work, removes only the checkout, and clears retention', async () => {
  const repo = await freshRepo();
  const wt = await createWorktree({
    projectDir: repo, pipelineId: 'retain11', sourceBranch: 'main',
    featureBranch: 'worca-cc/retain11',
  });
  await writeFile(join(wt.worktreeDir, 'agent-new.txt'), 'uncommitted agent work\n');
  const prev = process.env.WORCA_HOME;
  const { pdir } = await freshStore(repo, {
    id: 'retain11', base: 'retained-work', datePrefix: '04-06-26', status: 'done',
    branch: {
      source: 'main', feature: wt.branch, worktreeDir: wt.worktreeDir,
      worktreeRemoved: false, branchKept: true,
      commitFailed: { code: 'commit_failed', step: 'commit', message: 'hook failed', at: new Date().toISOString() },
    },
  });
  try {
    getDb().prepare('UPDATE pipelines SET resume_point = ? WHERE id = ?')
      .run(JSON.stringify({ version: 1 }), 'retain11');
    const before = getDb().prepare('SELECT updated_at, resume_point FROM pipelines WHERE id = ?').get('retain11');
    const report = await discardRetainedWorktrees({ key: 'proj-00000001', id: 'retain11' });
    assert.equal(report.discarded, true);
    assert.equal(existsSync(wt.worktreeDir), false, 'retained checkout reclaimed');
    assert.ok((await listLocalBranches(repo)).includes(wt.branch), 'feature branch is kept');
    assert.ok(existsSync(pdir), 'pipeline history directory is kept');
    assert.equal(report.patches.length, 1);
    const patch = await readFile(report.patches[0], 'utf8');
    assert.match(patch, /agent-new\.txt/, 'the patch includes formerly-untracked work');
    assert.match(patch, /uncommitted agent work/);
    const saved = await readPipelineByKey('proj-00000001', 'retain11');
    assert.equal(saved.state.branch.commitFailed, undefined);
    assert.equal(saved.state.branch.worktreeRemoved, true);
    assert.ok((await listArtifacts('retain11')).some((a) => a.kind === 'retained-work-patch'));
    assert.equal(report.remaining, 0, 'nothing left retained after a full discard');
    const afterRow = getDb().prepare('SELECT updated_at, resume_point FROM pipelines WHERE id = ?').get('retain11');
    assert.equal(afterRow.updated_at, before.updated_at, 'discard must not restamp updated_at (stats proxy)');
    assert.equal(afterRow.resume_point, before.resume_point, 'discard must not clobber resume_point');
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('discardRetainedWorktrees snapshots every retained workspace member before reclaiming either checkout', async () => {
  const repoA = await freshRepo();
  const repoB = await freshRepo();
  const wtA = await createWorktree({ projectDir: repoA, pipelineId: 'retainws', sourceBranch: 'main', featureBranch: 'worca-cc/retainws-a' });
  const wtB = await createWorktree({ projectDir: repoB, pipelineId: 'retainws', sourceBranch: 'main', featureBranch: 'worca-cc/retainws-b' });
  await writeFile(join(wtA.worktreeDir, 'a.txt'), 'workspace A\n');
  await writeFile(join(wtB.worktreeDir, 'b.txt'), 'workspace B\n');
  const prev = process.env.WORCA_HOME;
  const failure = (message) => ({ code: 'commit_failed', step: 'commit', message, at: new Date().toISOString() });
  const { pdir } = await freshWorkspaceStore({
    wkey: 'wks-retain', id: 'retainws', base: 'retained-workspace', datePrefix: '04-06-26', status: 'done',
    members: [
      { projectDir: repoA, branch: { source: 'main', feature: wtA.branch, worktreeDir: wtA.worktreeDir, commitFailed: failure('A hook failed') } },
      { projectDir: repoB, branch: { source: 'main', feature: wtB.branch, worktreeDir: wtB.worktreeDir, commitFailed: failure('B hook failed') } },
    ],
  });
  try {
    const lock = join(gitIn(wtB.worktreeDir, 'rev-parse', '--absolute-git-dir').stdout.trim(), 'index.lock');
    await writeFile(lock, '');
    await assert.rejects(discardRetainedWorktrees({ workspaceKey: 'wks-retain', id: 'retainws' }), { code: 'SNAPSHOT_FAILED' });
    assert.deepEqual([join(wtA.worktreeDir, 'a.txt'), join(wtB.worktreeDir, 'b.txt')].map(existsSync), [true, true], 'one that cannot be saved keeps both');
    await rm(lock);
    const report = await discardRetainedWorktrees({ workspaceKey: 'wks-retain', id: 'retainws' });
    assert.equal(report.discarded, true);
    assert.equal(report.worktrees.length, 2);
    assert.equal(report.patches.length, 2, 'one independently applicable patch per repository');
    assert.equal(existsSync(wtA.worktreeDir), false);
    assert.equal(existsSync(wtB.worktreeDir), false);
    assert.ok((await listLocalBranches(repoA)).includes(wtA.branch));
    assert.ok((await listLocalBranches(repoB)).includes(wtB.branch));
    assert.match(await readFile(report.patches[0], 'utf8'), /workspace [AB]/);
    assert.match(await readFile(report.patches[1], 'utf8'), /workspace [AB]/);
    assert.ok(existsSync(pdir), 'workspace history survives');
    const saved = await readPipelineByKey('workspaces/wks-retain', 'retainws');
    assert.ok(Object.values(saved.state.branches).every((br) => br.commitFailed === undefined));
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('Discard of kept work keeps the run folder while another project\'s work in it was never committed', async () => {
  const [repoA, repoB] = [await freshRepo(), await freshRepo()];
  const wtA = await createWorktree({ projectDir: repoA, pipelineId: 'retainuc', sourceBranch: 'main', featureBranch: 'worca-cc/retainuc-a' });
  await writeFile(join(wtA.worktreeDir, 'a.txt'), 'x\n');
  const prev = process.env.WORCA_HOME;
  const own = { source: 'main', feature: 'worca-cc/retainuc-b' };
  await freshWorkspaceStore({
    wkey: 'wks-retainuc', id: 'retainuc', base: 'retained-uncommitted', datePrefix: '04-06-26', status: 'done',
    members: [
      { projectDir: repoA, branch: { source: 'main', feature: wtA.branch, worktreeDir: wtA.worktreeDir, commitFailed: { code: 'commit_failed', step: 'commit', message: 'hook', at: 'x' } } },
      { projectDir: repoB, branch: own },
    ],
  });
  try {
    const wtB = await createWorktree({ projectDir: repoB, pipelineId: 'retainuc', sourceBranch: 'main', featureBranch: own.feature, baseDir: join(worcaHome(), 'runs', 'retainuc', 'repos'), checkoutName: 'b' });
    const meta = JSON.parse(getDb().prepare("SELECT workspace_meta FROM pipelines WHERE id = 'retainuc'").get().workspace_meta);
    const keyB = Object.keys(meta.branches).find((k) => meta.branches[k].feature === own.feature);
    updateBranchRecords('retainuc', [keyB], (br) => { br.worktreeDir = wtB.worktreeDir; });
    await writeFile(join(wtB.worktreeDir, 'b.txt'), 'x\n');
    const report = await discardRetainedWorktrees({ workspaceKey: 'wks-retainuc', id: 'retainuc' });
    assert.deepEqual([report.discarded, report.runRoot, existsSync(wtA.worktreeDir), existsSync(join(wtB.worktreeDir, 'b.txt'))], [true, null, false, true], JSON.stringify(report));
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

async function keptInRunRoot(id) {
  const repo = await freshRepo();
  const { key, home, pdir } = await freshStore(repo, { id, base: 'kept', datePrefix: '26-12-26', status: 'done', branch: { source: 'main' } });
  const runRoot = join(home, '.worca-cc', 'runs', id);
  const wt = await createWorktree({ projectDir: repo, pipelineId: id, sourceBranch: 'main', featureBranch: `worca-cc/${id}`, baseDir: join(runRoot, 'repos'), checkoutName: 'm' });
  updateBranchRecords(id, [key], (br) => { Object.assign(br, { feature: wt.branch, worktreeDir: wt.worktreeDir, commitFailed: { code: 'commit_failed', step: 'commit', message: 'hook', at: 'x' } }); });
  await writeFile(join(runRoot, 'notes.md'), 'notes of the agent\n');
  return { repo, key, home, pdir, runRoot, worktreeDir: wt.worktreeDir, discard: () => discardRetainedWorktrees({ key, id }) };
}

test('Discard of kept work saves what an agent changed in a mounted skill that git ignores, and what it left in the run folder', async () => {
  const prev = process.env.WORCA_HOME;
  const SKILL = '.claude/skills/deploy';
  try {
    const { repo, key, home, pdir, runRoot, worktreeDir, discard } = await keptInRunRoot('rescue01');
    await writeFile(join(repo, '.git', 'info', 'exclude'), '.claude/\n');
    await mkdir(join(worktreeDir, SKILL), { recursive: true });
    await writeFile(join(worktreeDir, SKILL, 'SKILL.md'), 'IMPROVED\n');
    await writeRunManifest(runRoot, { pipelineId: 'rescue01', runRootMode: 'detached', injectedPaths: { [key]: [{ path: SKILL, source: join(home, 'deploy'), kind: 'skill' }] } });
    const report = await discard();
    assert.deepEqual([report.discarded, existsSync(runRoot)], [true, false], JSON.stringify(report));
    assert.equal(await readFile(join(pdir, 'stray', key, SKILL, 'SKILL.md'), 'utf8'), 'IMPROVED\n');
    assert.equal(await readFile(join(pdir, 'stray', 'notes.md'), 'utf8'), 'notes of the agent\n');
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('Discard of kept work keeps the run root while what an agent left in it is saved nowhere else', async () => {
  const prev = process.env.WORCA_HOME;
  try {
    await checkRows([
      { name: 'the folder of the run to save it in is gone', discard: async (k) => { await rm(k.pdir, { recursive: true }); return k.discard(); }, says: /^run-root kept: / },
      { name: 'it cannot be copied for now', discard: (k) => withUnopenable((name) => name === 'notes.md', k.discard, { call: 'open' }), says: /^run-root kept .*notes\.md could not be copied/ },
    ].map(({ name, discard, says }) => ({ name, run: async () => {
      const kept = await keptInRunRoot('unsaved1');
      const report = await discard(kept);
      assert.deepEqual([report.discarded, report.runRoot, existsSync(kept.worktreeDir)], [true, null, false], JSON.stringify(report));
      assert.equal(await readFile(join(kept.runRoot, 'notes.md'), 'utf8'), 'notes of the agent\n');
      assert.ok(report.warnings.some((w) => says.test(w)), JSON.stringify(report.warnings));
    } })));
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('deletePipeline refuses an active pipeline (running/pausing; project and workspace rows)', async () => {
  await checkRows([
    { name: 'deletePipeline refuses an active pipeline (running/pausing; status from the DB row)', run: async () => {
      const repo = await freshRepo();
      const prev = process.env.WORCA_HOME;
      try {
        for (const status of ['running', 'pausing']) {
          await freshStore(repo, {
            id: 'run1', base: 'add-login-screen', datePrefix: '04-06-26', status, branch: null,
          });
          await assert.rejects(() => deletePipeline({ key: 'proj-00000001', id: 'run1' }),
            (e) => e && e.code === 'RUNNING', `status=${status} must refuse deletion`);
        }
      } finally {
        if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
      }
    } },
    { name: 'deletePipeline({workspaceKey}) refuses a running workspace pipeline', run: async () => {
      const repoA = await freshRepo();
      const repoB = await freshRepo();
      const prev = process.env.WORCA_HOME;
      const wkey = 'wks-demo-9f3a1c20';
      await freshWorkspaceStore({
        wkey, id: 'wsrun', base: 'add-login-screen', datePrefix: '04-06-26', status: 'running',
        members: [
          { projectDir: repoA, branch: null },
          { projectDir: repoB, branch: null },
        ],
      });
      try {
        await assert.rejects(() => deletePipeline({ workspaceKey: wkey, id: 'wsrun' }),
          (e) => e && e.code === 'RUNNING');
      } finally {
        if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
      }
    } },
  ]);
});

test('deletePipeline returns null for an unknown id (project key and workspace key)', async () => {
  await checkRows([
    { name: 'deletePipeline returns null for an unknown id', run: async () => {
      const repo = await freshRepo();
      const prev = process.env.WORCA_HOME;
      await freshStore(repo, {
        id: 'x', base: 'add-login-screen', datePrefix: '04-06-26', status: 'done', branch: null,
      });
      try {
        assert.equal(await deletePipeline({ key: 'proj-00000001', id: 'nope' }), null);
      } finally {
        if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
      }
    } },
    { name: 'deletePipeline({workspaceKey}) returns null for an unknown workspace id', run: async () => {
      const repoA = await freshRepo();
      const repoB = await freshRepo();
      const prev = process.env.WORCA_HOME;
      const wkey = 'wks-demo-9f3a1c20';
      await freshWorkspaceStore({
        wkey, id: 'present', base: 'add-login-screen', datePrefix: '04-06-26', status: 'done',
        members: [
          { projectDir: repoA, branch: null },
          { projectDir: repoB, branch: null },
        ],
      });
      try {
        assert.equal(await deletePipeline({ workspaceKey: wkey, id: 'nope' }), null);
      } finally {
        if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
      }
    } },
  ]);
});

test('deletePipeline({workspaceKey}) removes the ws-store dir + iterates state.branches per project', async () => {
  const repoA = await freshRepo();
  const repoB = await freshRepo();
  const wtA = await createWorktree({
    projectDir: repoA, pipelineId: 'ws01', sourceBranch: 'main',
    featureBranch: 'worca-cc/add-login-screen-ws01',
  });
  const wtB = await createWorktree({
    projectDir: repoB, pipelineId: 'ws01', sourceBranch: 'main',
    featureBranch: 'worca-cc/add-login-screen-ws01',
  });
  const prev = process.env.WORCA_HOME;
  const wkey = 'wks-demo-9f3a1c20';
  const { root, pdir } = await freshWorkspaceStore({
    wkey, id: 'ws01', base: 'add-login-screen', datePrefix: '04-06-26', status: 'done',
    title: 'Add login screen',
    members: [
      { projectDir: repoA, branch: { source: 'main', feature: wtA.branch, worktreeDir: wtA.worktreeDir, reusedExisting: false } },
      { projectDir: repoB, branch: { source: 'main', feature: wtB.branch, worktreeDir: wtB.worktreeDir, reusedExisting: false } },
    ],
  });
  try {
    const report = await deletePipeline({ workspaceKey: wkey, id: 'ws01' });
    assert.ok(report && report.ok);
    assert.equal(existsSync(pdir), false, 'workspace pipeline dir removed');
    const plans = await readdir(join(root, 'plans'));
    assert.deepEqual(plans.sort(), ['04-06-26-add-login-screen-extra.md'], 'only the non-indexed sibling survives');
    const reviews = await readdir(join(root, 'reviews'));
    assert.equal(reviews.length, 0, 'indexed review md removed');
    assert.equal(existsSync(wtA.worktreeDir), false, 'member A worktree gone');
    assert.equal(existsSync(wtB.worktreeDir), false, 'member B worktree gone');
    assert.ok(!(await listLocalBranches(repoA)).includes(wtA.branch), 'member A branch deleted');
    assert.ok(!(await listLocalBranches(repoB)).includes(wtB.branch), 'member B branch deleted');
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('artifact index rows are cleaned on archive; the pipelines row survives', async () => {
  const repo = await freshRepo();
  const prev = process.env.WORCA_HOME;
  await freshStore(repo, {
    id: 'cas1', base: 'add-login-screen', datePrefix: '04-06-26', status: 'done', branch: null,
  });
  try {
    assert.equal((await listArtifacts('cas1')).length, 4, 'artifacts indexed before archive');
    const report = await deletePipeline({ key: 'proj-00000001', id: 'cas1' });
    assert.ok(report && report.ok);
    assert.equal((await listArtifacts('cas1')).length, 0, 'artifacts index cleared explicitly');
    const row = getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get('cas1');
    assert.ok(row, 'pipelines row survives the archive');
    assert.ok(row.archived_at, 'archived_at is stamped');
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('deleting a PAUSED detached run removes <worcaHome>/runs/<id>; a later sweep finds nothing', async () => {
  const repo = await freshRepo();
  const prev = process.env.WORCA_HOME;
  const { home } = await freshStore(repo, {
    id: 'det00001', base: 'add-login-screen', datePrefix: '04-06-26', status: 'paused',
    branch: null,
  });
  try {
    const runRoot = join(home, '.worca-cc', 'runs', 'det00001');
    const wt = await createWorktree({
      projectDir: repo, pipelineId: 'det00001', sourceBranch: 'main',
      featureBranch: 'worca-cc/add-login-screen-det00001',
      baseDir: join(runRoot, 'repos'), checkoutName: 'proj-00000001',
    });
    await writeFile(join(runRoot, 'CLAUDE.md'), '# generated\n');
    await writeFile(join(runRoot, 'mcp.json'), '{}\n');
    await writeFile(join(runRoot, 'run.json'), JSON.stringify({
      pipelineId: 'det00001', runRootMode: 'detached', isWorkspace: false,
      members: [{ projectKey: 'proj-00000001', projectDir: repo, worktreeDir: wt.worktreeDir }],
    }));
    getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(
      JSON.stringify({ source: 'main', feature: wt.branch, worktreeDir: wt.worktreeDir, runRootMode: 'detached' }),
      'det00001',
    );
    assert.ok(existsSync(runRoot), 'precondition: the run root exists');

    const report = await deletePipeline({ key: 'proj-00000001', id: 'det00001' });
    assert.ok(report && report.ok);
    assert.equal(report.runRoot, runRoot, 'the report names the removed run root');
    assert.equal(existsSync(runRoot), false, 'the whole run root is gone');
    assert.equal(existsSync(wt.worktreeDir), false, 'the member checkout with it');

    const res = await sweepRunRoots({
      worcaHome: join(home, '.worca-cc'), statusOf: () => null, log: () => {},
    });
    assert.deepEqual(res, { keep: [], removed: [], quarantined: [], failed: [], warnings: [] },
      'a subsequent sweep finds nothing to quarantine');
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('deleting a LEGACY run touches no run root (there is none) and still succeeds', async () => {
  const repo = await freshRepo();
  const prev = process.env.WORCA_HOME;
  const { home, pdir } = await freshStore(repo, {
    id: 'leg00001', base: 'add-login-screen', datePrefix: '04-06-26', status: 'done',
    branch: null,
  });
  try {
    const other = join(home, '.worca-cc', 'runs', 'other001');
    await mkdir(other, { recursive: true });
    await writeFile(join(other, 'run.json'), '{"pipelineId":"other001"}');
    const report = await deletePipeline({ key: 'proj-00000001', id: 'leg00001' });
    assert.ok(report && report.ok);
    assert.equal(report.runRoot, null, 'no run root was reported for a legacy run');
    assert.equal(existsSync(pdir), false, 'the pipeline dir is still removed');
    assert.ok(existsSync(other), "another pipeline's run root is untouched");
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

const besides = async (out) => (await readdir(dirname(out))).filter((f) => f !== basename(out) && f.startsWith(basename(out)));

test('snapshotWorktreePatch writes the patch to the given file (no in-memory string)', async () => {
  const repo = await freshRepo();
  const wt = await createWorktree({
    projectDir: repo, pipelineId: 'snapfile1', sourceBranch: 'main', featureBranch: 'worca-cc/snapfile1',
  });
  await writeFile(join(wt.worktreeDir, 'x.bin'), 'binary-ish\n');
  const out = join(tmpdir(), `worca-snap-${Date.now()}.patch`);
  const res = await snapshotWorktreePatch(wt.worktreeDir, out);
  assert.equal(res.ok, true);
  assert.equal(res.file, out);
  assert.ok(res.bytes > 0);
  assert.match(await readFile(out, 'utf8'), /x\.bin/);
  assert.deepEqual(await besides(out), [], 'no temp file left behind');
  await rm(out, { force: true });
});

test('snapshotWorktreePatch never writes through a link planted at <out>.part', {
  skip: process.platform === 'win32' ? 'symlinks need privileges on Windows' : false,
}, async () => {
  const repo = await freshRepo();
  const wt = await createWorktree({
    projectDir: repo, pipelineId: 'snaplink1', sourceBranch: 'main', featureBranch: 'worca-cc/snaplink1',
  });
  await writeFile(join(wt.worktreeDir, 'x.txt'), 'work\n');
  const dir = tmpDir('worca-snap-link-');
  const victim = join(dir, 'victim');
  const out = join(dir, 'run.patch');
  await writeFile(victim, 'mine');
  await symlink(victim, `${out}.part`);
  const res = await snapshotWorktreePatch(wt.worktreeDir, out);
  assert.equal(res.ok, true);
  assert.equal(await readFile(victim, 'utf8'), 'mine');
  assert.ok((await lstat(out)).isFile(), 'the patch is a regular file');
  assert.match(await readFile(out, 'utf8'), /x\.txt/);
  assert.deepEqual(await besides(out), ['run.patch.part'], 'only the planted link is left');
});

test('snapshotWorktreePatch on a clean tree is success with no file (discard-after-manual-commit must not fail)', async () => {
  const repo = await freshRepo();
  const wt = await createWorktree({
    projectDir: repo, pipelineId: 'snapclean1', sourceBranch: 'main', featureBranch: 'worca-cc/snapclean1',
  });
  const out = join(tmpdir(), `worca-snap-clean-${Date.now()}.patch`);
  const res = await snapshotWorktreePatch(wt.worktreeDir, out);
  assert.equal(res.ok, true);
  assert.equal(res.file, null);
  assert.equal(existsSync(out), false, 'no 0-byte patch is left behind');
  assert.deepEqual(await besides(out), [], 'no temp file either');
});

test('discard reports the truth when a checkout survives removal (and keeps its stamp + run root)', POSIX_SHIM, async () => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) return;
  const repo = await freshRepo();
  const prev = process.env.WORCA_HOME;
  const wt = await createWorktree({
    projectDir: repo, pipelineId: 'retainkeep', sourceBranch: 'main', featureBranch: 'worca-cc/retainkeep',
  });
  await writeFile(join(wt.worktreeDir, 'kept.txt'), 'uncommitted\n');
  await freshStore(repo, {
    id: 'retainkp1', base: 'retain-keep', datePrefix: '04-06-26', status: 'done',
    branch: {
      source: 'main', feature: wt.branch, worktreeDir: wt.worktreeDir,
      commitFailed: { code: 'commit_failed', step: 'commit', message: 'hook', at: new Date().toISOString() },
    },
  });
  const runRoot = join(worcaHome(), 'runs', 'retainkp1');
  await mkdir(runRoot, { recursive: true });
  await chmod(wt.worktreeDir, 0o555);
  try {
    const report = await discardRetainedWorktrees({ key: 'proj-00000001', id: 'retainkp1' });
    assert.equal(report.remaining, 1, 'the surviving checkout is counted');
    assert.equal(report.discarded, false, 'discarded must not claim success');
    assert.ok(report.warnings.some((w) => /worktree still exists/.test(w)));
    assert.ok(existsSync(runRoot), 'the run root is kept while a checkout survives');
    const row = getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get('retainkp1');
    assert.ok(retainedWorkFor(row), 'the DB retention stamp survives a failed removal');
  } finally {
    await chmod(wt.worktreeDir, 0o755);
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('discard honors a manifest-only retention (DB stamp lost in the F2 crash window)', async () => {
  const repo = await freshRepo();
  const prev = process.env.WORCA_HOME;
  const wt = await createWorktree({
    projectDir: repo, pipelineId: 'manifly01', sourceBranch: 'main', featureBranch: 'worca-cc/manifonly',
  });
  await writeFile(join(wt.worktreeDir, 'm.txt'), 'kept\n');
  await freshStore(repo, { id: 'manifly01', base: 'manif-only', datePrefix: '04-06-26', status: 'error' });
  const runRoot = join(worcaHome(), 'runs', 'manifly01');
  await mkdir(runRoot, { recursive: true });
  await writeRunManifest(runRoot, { pipelineId: 'manifly01', runRootMode: 'detached', isWorkspace: false, members: [] });
  await updateRunManifest(runRoot, {
    retain: { reason: 'commit_failed', members: [{ projectKey: null, worktreeDir: wt.worktreeDir, branch: wt.branch }] },
  });
  try {
    const report = await discardRetainedWorktrees({ key: 'proj-00000001', id: 'manifly01' });
    assert.equal(report.discarded, true, 'manifest-only retention is discardable, not a permanent wedge');
    assert.equal(existsSync(wt.worktreeDir), false, 'the checkout is reclaimed');
    assert.equal(report.patches.length, 1, 'a recovery patch was saved first');
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('kept work that only run.json names is found, and not archived away, when the Worca home or the project is typed in another spelling', RESPELLED, async () => {
  const prev = process.env.WORCA_HOME;
  const { disk, typed } = respelledTmpDir('worca-cc-del-typed-');
  const repo = join(disk, 'Repo');
  await rename(await freshRepo(), repo);
  const link = join(tmpDir('worca-cc-del-link-'), 'above');
  await symlink(dirname(disk), link, process.platform === 'win32' ? 'junction' : undefined);
  const ways = typed.flatMap(({ how, path }) => [{ how, path }, { how: `${how}, through a link`, path: join(link, basename(path)) }]);
  const row = (id) => getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(id);
  try {
    await checkRows(ways.flatMap(({ how, path }, i) => ['detached', 'legacy'].map((mode) => ({ name: `${mode}, ${how}`, run: async () => {
      _resetForTests(); process.env.WORCA_HOME = path;
      const id = `typed${mode === 'legacy' ? 'l' : 'd'}0${i}`;
      const key = 'proj-00000001';
      const projectDir = join(path, 'Repo');
      writeStoreMeta(key, 'project', { key, name: 'Proj', path: projectDir });
      seedPipelineRow({ id, projectKey: key, title: 'Kept', status: 'error', baseName: 'kept', datePrefix: '24-12-26', branch: { source: 'main', feature: `worca-cc/${id}` } });
      const runRoot = join(worcaHome(), 'runs', id);
      await mkdir(runRoot, { recursive: true });
      const wt = await createWorktree({ projectDir, pipelineId: id, sourceBranch: 'main', featureBranch: `worca-cc/${id}`,
        ...(mode === 'detached' ? { baseDir: join(runRoot, 'repos'), checkoutName: 'm' } : {}) });
      await writeFile(join(wt.worktreeDir, 'kept.txt'), 'not committed\n');
      const asTyped = mode === 'detached' ? join(runRoot, 'repos', 'm') : join(projectDir, '.worca-cc', 'worktrees', id);
      for (const worktreeDir of [wt.worktreeDir, asTyped, realpathSync(asTyped)]) {
        await writeRunManifest(runRoot, { pipelineId: id, runRootMode: mode, isWorkspace: false, members: [],
          retain: { reason: 'commit_failed', members: [{ projectKey: key, worktreeDir }] } });
        assert.equal(await archiveKeepsWork(row(id)), true, worktreeDir);
        await assert.rejects(deletePipeline({ key, id }), { code: 'RETAINED_WORKTREE' }, worktreeDir);
        await assert.rejects(withUnopenable((name) => name === basename(asTyped), () => deletePipeline({ key, id })), { code: 'RETAINED_WORKTREE' }, `${worktreeDir}, which cannot be opened now`);
      }
      assert.equal(await readFile(join(wt.worktreeDir, 'kept.txt'), 'utf8'), 'not committed\n');
    } }))));
  } finally { _resetForTests(); if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('a retained checkout, or the folder with the run\'s saved patches, that cannot be opened: Archive refuses and nothing goes', async () => {
  const repo = await freshRepo();
  const prev = process.env.WORCA_HOME;
  try {
    const { key, pdir } = await freshStore(repo, { id: 'unopen01', base: 'unopened', datePrefix: '24-12-26', status: 'error' });
    await writeFile(join(pdir, 'retained-work.patch'), 'the only copy\n');
    const runRoot = join(worcaHome(), 'runs', 'unopen01');
    const wt = await createWorktree({ projectDir: repo, pipelineId: 'unopen01', sourceBranch: 'main', featureBranch: 'worca-cc/unopened', baseDir: join(runRoot, 'repos'), checkoutName: 'm' });
    await writeFile(join(wt.worktreeDir, 'm.txt'), 'kept\n');
    await writeRunManifest(runRoot, { pipelineId: 'unopen01', runRootMode: 'detached', isWorkspace: false, members: [],
      retain: { reason: 'commit_failed', members: [{ projectKey: key, worktreeDir: wt.worktreeDir, branch: wt.branch }] } });
    const archive = () => deletePipeline({ key, id: 'unopen01' });
    await assert.rejects(withUnopenable((name) => name === basename(wt.worktreeDir), archive), { code: 'RETAINED_WORKTREE' });
    await assert.rejects(withUnopenable((name) => name === 'run.json', archive, { call: 'open' }), { code: 'EMFILE' }, 'only run.json says that it is kept');
    await updateRunManifest(runRoot, { retain: null });
    await assert.rejects(withUnopenable((name) => name === basename(pdir), archive), { message: `${pdir} cannot be opened (EMFILE)` });
    assert.deepEqual([await readFile(join(wt.worktreeDir, 'm.txt'), 'utf8'), await readFile(join(pdir, 'retained-work.patch'), 'utf8')], ['kept\n', 'the only copy\n']);
    assert.equal(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get('unopen01').archived_at, null, 'the run is not archived');
    assert.equal((await archive()).archived, true, 'and it can be once the disk answers');
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('a folder in the run\'s own folder that an agent closed to Worca: the run can be archived, and the report says what stays', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const prev = process.env.WORCA_HOME;
  const repo = await freshRepo();
  const { key, pdir } = await freshStore(repo, { id: 'closed01', base: 'closed', datePrefix: '24-12-26', status: 'done' });
  const closed = join(pdir, 'extras', 'profile');
  await mkdir(closed);
  await writeFile(join(closed, 'x'), 'x');
  await chmod(closed, 0);
  try {
    const report = await deletePipeline({ key, id: 'closed01' });
    assert.equal(report.archived, true);
    assert.ok(report.warnings.some((w) => w.includes(closed) && /what is left of it stays$/.test(w)), JSON.stringify(report.warnings));
  } finally {
    await chmod(closed, 0o700);
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('a run whose folder is behind a link can be archived, and the report says what stays', { skip: process.platform === 'win32' }, async () => {
  const prev = process.env.WORCA_HOME;
  const { key, root, pdir } = await freshStore(await freshRepo(), { id: 'linked01', base: 'linked', datePrefix: '26-12-26', status: 'done' });
  const behind = join(tmpDir('worca-cc-del-behind-'), 'pipelines');
  await rename(join(root, 'pipelines'), behind);
  await symlink(behind, join(root, 'pipelines'));
  try {
    const report = await deletePipeline({ key, id: 'linked01' });
    assert.equal(report.archived, true);
    assert.ok(report.warnings.some((w) => /^run folder: .* is not a real folder; what is left of it stays$/.test(w)), JSON.stringify(report.warnings));
    assert.ok(existsSync(join(behind, basename(pdir), 'prompt.md')), 'nothing behind the link is deleted');
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('a run.json that names a folder or a branch that is not the run\'s own: Discard leaves both alone, and Archive is not held up', async () => {
  const prev = process.env.WORCA_HOME;
  try {
    for (const name of ['x'.repeat(300), 'x\0y']) {
      const { key, home } = await freshStore(await freshRepo(), { id: 'forged00', base: 'forged', datePrefix: '23-12-26', status: 'error' });
      const runRoot = join(home, '.worca-cc', 'runs', 'forged00');
      await mkdir(join(runRoot, 'repos'), { recursive: true });
      await writeRunManifest(runRoot, { pipelineId: 'forged00', retain: { reason: 'commit_failed', members: [{ projectKey: key, worktreeDir: join(runRoot, 'repos', name) }] } });
      assert.equal((await deletePipeline({ key, id: 'forged00' })).archived, true);
    }
    await checkRows([
      { name: 'a folder of the person\'s', dir: async ({ theirs }) => theirs },
      { name: 'another run\'s checkout', dir: async ({ runs, theirs }) => { const d = join(runs, 'other001', 'repos', 'm'); await mkdir(dirname(d), { recursive: true }); gitIn(theirs, 'worktree', 'add', '-q', d); return d; } },
      { name: 'a link in the run\'s own folder', dir: async ({ runRoot, theirs }) => { await mkdir(join(runRoot, 'repos'), { recursive: true }); await symlink(theirs, join(runRoot, 'repos', 'm'), process.platform === 'win32' ? 'junction' : undefined); return join(runRoot, 'repos', 'm'); } },
      { name: 'a link above it', dir: async ({ runs, runRoot, theirs }) => { const d = join(runs, 'other001', 'repos', 'm'); await mkdir(dirname(d), { recursive: true }); gitIn(theirs, 'worktree', 'add', '-q', d); await symlink(dirname(d), join(runRoot, 'repos'), process.platform === 'win32' ? 'junction' : undefined); return join(runRoot, 'repos', 'm'); } },
    ].map(({ name, dir }) => ({ name, run: async () => {
      const repo = await freshRepo(); const theirs = await freshRepo();
      const { key, home } = await freshStore(repo, { id: 'forged01', base: 'forged', datePrefix: '23-12-26', status: 'error', branch: { source: 'main', feature: 'worca-cc/none' } });
      const runs = join(home, '.worca-cc', 'runs'); const runRoot = join(runs, 'forged01');
      await mkdir(runRoot, { recursive: true });
      const worktreeDir = await dir({ runs, runRoot, theirs });
      await writeFile(join(worktreeDir, 'README.md'), 'not committed\n');
      await writeRunManifest(runRoot, { pipelineId: 'forged01', runRootMode: 'detached', isWorkspace: false, members: [],
        retain: { reason: 'commit_failed', members: [{ projectKey: key, worktreeDir, branch: 'main' }] } });
      const report = await discardRetainedWorktrees({ key, id: 'forged01' });
      assert.deepEqual([report.discarded, report.worktrees, report.patches], [false, [], []]);
      assert.equal((await deletePipeline({ key, id: 'forged01' })).archived, true);
      assert.equal(await readFile(join(name === 'a link above it' ? join(runs, 'other001', 'repos', 'm') : name.startsWith('a link') ? theirs : worktreeDir, 'README.md'), 'utf8'), 'not committed\n');
    } })));

    const repo = await freshRepo();
    gitIn(repo, 'branch', 'theirs');
    const { key, home } = await freshStore(repo, { id: 'forged02', base: 'forged', datePrefix: '23-12-26', status: 'error',
      branch: { source: 'main', feature: 'worca-cc/mine', baseSha: gitIn(repo, 'rev-parse', 'main').stdout.trim() } });
    const runRoot = join(home, '.worca-cc', 'runs', 'forged02');
    const wt = await createWorktree({ projectDir: repo, pipelineId: 'forged02', sourceBranch: 'main', featureBranch: 'worca-cc/mine', baseDir: join(runRoot, 'repos'), checkoutName: 'm' });
    await writeRunManifest(runRoot, { pipelineId: 'forged02', runRootMode: 'detached', isWorkspace: false, members: [],
      retain: { reason: 'not_written', members: [{ projectKey: key, worktreeDir: wt.worktreeDir, branch: 'theirs', code: 'not_written' }] } });
    assert.equal((await discardRetainedWorktrees({ key, id: 'forged02' })).discarded, true, 'its own checkout goes');
    assert.ok((await listLocalBranches(repo)).includes('theirs'), 'a branch that only run.json names is nobody\'s to delete');
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('runDirForRow matches the archive resolver: case-insensitive -<id> suffix', async () => {
  const prev = process.env.WORCA_HOME;
  try {
    await freshStore(await freshRepo(), {
      id: 'casemix', base: 'x', datePrefix: '04-06-26', status: 'done',
    });
    const pipelinesDir = join(process.env.WORCA_HOME, '.worca-cc', 'store', 'proj-00000001', 'pipelines');
    const [dir] = (await readdir(pipelinesDir)).filter((d) => d.endsWith('-casemix'));
    await rename(join(pipelinesDir, dir), join(pipelinesDir, dir.toUpperCase()));
    const row = getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get('casemix');
    const resolved = await runDirForRow(row);
    assert.match(resolved, /-CASEMIX$/, 'resolves case-insensitively, like findRunDir');
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('deleteWorkspace refuses while a member pipeline has retained uncommitted work', async () => {
  const WKEY = 'wks-retain-0000abcd';
  const repoA = await freshRepo();
  const wtA = await createWorktree({ projectDir: repoA, pipelineId: 'retainwd', sourceBranch: 'main', featureBranch: 'worca-cc/retainwd-a' });
  await writeFile(join(wtA.worktreeDir, 'a.txt'), 'kept\n');
  const prev = process.env.WORCA_HOME;
  await freshWorkspaceStore({
    wkey: WKEY, id: 'retainwd', base: 'retained-del', datePrefix: '04-06-26', status: 'done',
    members: [{ projectDir: repoA, branch: { source: 'main', feature: wtA.branch, worktreeDir: wtA.worktreeDir, commitFailed: { code: 'commit_failed', step: 'commit', message: 'hook', at: new Date().toISOString() } } }],
  });
  const now = new Date().toISOString();
  getDb().prepare('INSERT INTO workspaces (id, name, description, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(WKEY, 'Retain Del WS', '', now, now);
  try {
    await assert.rejects(() => deleteWorkspace(WKEY), (e) => e.code === 'RETAINED_WORKTREE');
    await discardRetainedWorktrees({ workspaceKey: WKEY, id: 'retainwd' });
    const after = await deleteWorkspace(WKEY);
    assert.equal(after.ok, true, 'delete succeeds once the retention is resolved');
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

const gitIn = (dir, ...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });

test('archive of a same-branch run never deletes the source; its own hidden branch goes like any run branch', async () => {
  const repo = await freshRepo();
  const prev = process.env.WORCA_HOME;
  const { worktreeDir, branch } = await createWorktree({ projectDir: repo, pipelineId: 'same01', sourceBranch: 'main', featureBranch: 'worca-cc/same-same01' });
  await freshStore(repo, { id: 'same01', base: 'same', datePrefix: '04-06-26', status: 'done', title: 'Same',
    branch: { source: 'main', feature: branch, worktreeDir, sameAsSource: true, mergeBack: { merged: false, kind: 'dirty', reason: 'x', at: 't' } } });
  try {
    const report = await deletePipeline({ key: 'proj-00000001', id: 'same01' });
    assert.ok(report && report.ok);
    const branches = await listLocalBranches(repo);
    assert.ok(branches.includes('main'), 'the source branch survives archive');
    assert.ok(!branches.includes(branch), 'the hidden branch is removed with the run');
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('archive guard: a (corrupt) same-branch record whose feature names the source keeps the source', async () => {
  const repo = await freshRepo();
  gitIn(repo, 'checkout', '-q', '-b', 'other');
  const prev = process.env.WORCA_HOME;
  await freshStore(repo, { id: 'same02', base: 'same', datePrefix: '04-06-26', status: 'done', title: 'Same',
    branch: { source: 'main', feature: 'main', sameAsSource: true } });
  try {
    const report = await deletePipeline({ key: 'proj-00000001', id: 'same02' });
    assert.ok(report && report.ok);
    assert.ok((await listLocalBranches(repo)).includes('main'), 'git branch -D main never ran');
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('archive keeps a run branch that another live same-branch run committed onto (its work lives only there)', async () => {
  const repo = await freshRepo();
  gitIn(repo, 'branch', 'worca-cc/a-feat');
  const prev = process.env.WORCA_HOME;
  await freshStore(repo, { id: 'same03', base: 'a', datePrefix: '04-06-26', status: 'done', title: 'A',
    branch: { source: 'main', feature: 'worca-cc/a-feat' } });
  seedPipelineRow({ id: 'same04', projectKey: 'proj-00000001', title: 'B', status: 'done',
    branch: { source: 'worca-cc/a-feat', feature: 'worca-cc/b-hidden', worktreeDir: '/gone', sameAsSource: true,
      mergeBack: { merged: true, sha: 'a'.repeat(40), commits: 1, at: 't' } } });
  try {
    const report = await deletePipeline({ key: 'proj-00000001', id: 'same03' });
    assert.ok(report && report.ok);
    assert.ok((await listLocalBranches(repo)).includes('worca-cc/a-feat'), 'B\'s work survives A\'s archive');
    assert.ok(report.warnings.some((w) => /same04/.test(w)), JSON.stringify(report.warnings));
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

const DROPPED = { reason: 'unchanged', at: '2026-12-04T00:00:00Z' };
function reusedBranchWithCommit(repo, name) {
  gitIn(repo, 'branch', name);
  gitIn(repo, 'checkout', '-q', name);
  gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'run B work');
  const sha = gitIn(repo, 'rev-parse', 'HEAD').stdout.trim();
  gitIn(repo, 'checkout', '-q', 'main');
  return sha;
}

test('archive of a run whose branch was dropped as unchanged keeps a newer run\'s branch of the same name', async () => {
  const repo = await freshRepo();
  const sha = reusedBranchWithCommit(repo, 'fix/login');
  const prev = process.env.WORCA_HOME;
  await freshStore(repo, { id: 'drop0001', base: 'login', datePrefix: '04-12-26', status: 'error', title: 'A',
    branch: { source: 'main', feature: 'fix/login', worktreeDir: '/gone', worktreeRemoved: true, branchKept: false, branchDeleted: DROPPED } });
  try {
    const report = await deletePipeline({ key: 'proj-00000001', id: 'drop0001' });
    assert.ok(report && report.ok);
    assert.equal(report.branch, null, 'archive deletes no branch for a dropped record');
    assert.equal(gitIn(repo, 'rev-parse', 'refs/heads/fix/login').stdout.trim(), sha, 'run B\'s branch and commit survive');
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('archive of a run whose branch was dropped as unchanged keeps the one a person made under that name, with nothing on it yet', async () => {
  const repo = await freshRepo();
  gitIn(repo, 'branch', 'fix/login');
  const prev = process.env.WORCA_HOME;
  await freshStore(repo, { id: 'drop0002', base: 'login', datePrefix: '04-12-26', status: 'error', title: 'A',
    branch: { source: 'main', feature: 'fix/login', worktreeRemoved: true, branchKept: false, branchDeleted: DROPPED } });
  try {
    const report = await deletePipeline({ key: 'proj-00000001', id: 'drop0002' });
    assert.deepEqual([report.archived, report.branch, (await listLocalBranches(repo)).includes('fix/login')], [true, null, true]);
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('archive of a workspace run: a member branch dropped as unchanged keeps a newer branch of the same name', async () => {
  const repoA = await freshRepo();
  const repoB = await freshRepo();
  const shaB = reusedBranchWithCommit(repoB, 'worca-cc/ws-drop');
  gitIn(repoA, 'branch', 'worca-cc/ws-drop');
  const prev = process.env.WORCA_HOME;
  await freshWorkspaceStore({ wkey: 'wks-drop-0000aaaa', id: 'wsdrop01', base: 'ws-drop', datePrefix: '04-12-26', status: 'done',
    members: [
      { projectDir: repoA, branch: { source: 'main', feature: 'worca-cc/ws-drop', worktreeRemoved: true, branchKept: true } },
      { projectDir: repoB, branch: { source: 'main', feature: 'worca-cc/ws-drop', worktreeRemoved: true, branchKept: false, branchDeleted: DROPPED } },
    ] });
  try {
    const report = await deletePipeline({ workspaceKey: 'wks-drop-0000aaaa', id: 'wsdrop01' });
    assert.ok(report && report.ok);
    assert.ok(!(await listLocalBranches(repoA)).includes('worca-cc/ws-drop'), 'a kept member branch is still removed');
    assert.equal(gitIn(repoB, 'rev-parse', 'refs/heads/worca-cc/ws-drop').stdout.trim(), shaB, 'the reused name in B survives');
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('purgePipeline stores credit_key from started_by (lowercased) and still nulls started_by; an existing credit_key is kept', async () => {
  const prev = process.env.WORCA_HOME;
  try {
    const a = await freshStore(await freshRepo(), { id: 'cccc0001', base: 'credit-a', datePrefix: '01-01-26', status: 'done', title: 'A' });
    getDb().prepare("UPDATE pipelines SET started_by = 'Ana@X.io', started_by_source = 'header' WHERE id = ?").run('cccc0001');
    await purgePipeline({ key: a.key, id: 'cccc0001' });
    const row = getDb().prepare('SELECT started_by, started_by_source, credit_key, deleted_at FROM pipelines WHERE id = ?').get('cccc0001');
    assert.equal(row.started_by, null);
    assert.equal(row.started_by_source, null, 'the source goes with the name');
    assert.equal(row.credit_key, 'ana@x.io');
    assert.ok(row.deleted_at);

    const b = await freshStore(await freshRepo(), { id: 'cccc0002', base: 'credit-b', datePrefix: '01-01-26', status: 'done', title: 'B' });
    getDb().prepare("UPDATE pipelines SET started_by = 'bob@x.io', credit_key = 'kept@x.io' WHERE id = ?").run('cccc0002');
    await purgePipeline({ key: b.key, id: 'cccc0002' });
    assert.equal(getDb().prepare('SELECT credit_key FROM pipelines WHERE id = ?').get('cccc0002').credit_key, 'kept@x.io');

    const c = await freshStore(await freshRepo(), { id: 'cccc0003', base: 'credit-c', datePrefix: '01-01-26', status: 'done', title: 'C' });
    await purgePipeline({ key: c.key, id: 'cccc0003' });
    assert.equal(getDb().prepare('SELECT credit_key FROM pipelines WHERE id = ?').get('cccc0003').credit_key, null, 'no owner: no credit');
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('purgePipeline: files and local branch go, the row stays anonymised with its cost; feeds skip it; restore refuses it', async () => {
  const id = 'dddd0001';
  const prev = process.env.WORCA_HOME;
  try {
    const { key, pdir } = await freshStore(await freshRepo(), { id, base: 'purge-me', datePrefix: '01-01-26', status: 'done', title: 'Secret title' });
    getDb().prepare("UPDATE pipelines SET prompt = 'secret', total_cost_usd = 1.25, started_by = 'ana' WHERE id = ?").run(id);
    const r = await purgePipeline({ key, id });
    assert.equal(existsSync(pdir), false, 'the run folder is gone');
    assert.equal(r.deleted, true);
    const row = getDb().prepare('SELECT title, prompt, started_by, total_cost_usd, archived_at, deleted_at FROM pipelines WHERE id = ?').get(id);
    assert.equal(row.title, 'deleted run');
    assert.equal(row.prompt, null);
    assert.equal(row.started_by, null);
    assert.equal(row.total_cost_usd, 1.25, 'the cost stays in Statistics');
    assert.ok(row.archived_at && row.deleted_at);
    assert.equal((await listAllPipelines({ archived: true })).some((p) => p.id === id), false, 'not in the Archived feed');
    await assert.rejects(restorePipeline({ key, id }), /deleted/);
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('an archive that failed after its branch was gone: one a person makes under that name since is not the next Archive\'s to take', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/again';
  const repo = await freshRepo();
  gitIn(repo, 'branch', feature);
  const { key, pdir } = await freshStore(repo, { id: 'again001', base: 'again', datePrefix: '23-12-26', status: 'done', branch: { source: 'main', feature } });
  const locked = join(pdir, 'extras');
  await writeFile(join(locked, 'x.md'), 'x'); await chmod(locked, 0o500);
  try {
    await assert.rejects(deletePipeline({ key, id: 'again001' }));
    await chmod(locked, 0o700);
    assert.ok(!(await listLocalBranches(repo)).includes(feature), 'precondition: the branch went first');
    gitIn(repo, 'checkout', '-q', '-b', feature); gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'their work'); gitIn(repo, 'checkout', '-q', 'main');
    const tip = gitIn(repo, 'rev-parse', feature).stdout.trim();
    assert.equal((await deletePipeline({ key, id: 'again001' })).archived, true);
    assert.equal(gitIn(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${feature}`).stdout.trim(), tip);
  } finally {
    if (existsSync(locked)) await chmod(locked, 0o700);
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('archive asks little of git, and writes the config of the repository only for a branch that has settings: each run of a bulk Archive pays for both', async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/quick';
  const racy = guardTesting.setRacyMs(3_600_000);
  try {
    await checkRows([
      { name: 'a finished run, its checkout gone', most: 8 },
      { name: 'a run whose checkout still stands', stands: true, most: 8 },
      { name: 'a run that was pushed', pushed: true, most: 9 },
    ].map(({ name, stands = false, pushed = false, most }) => ({ name, run: async () => {
      const repo = await freshRepo();
      const settings = () => gitIn(repo, 'config', '--get-regexp', '^branch\\.').stdout.trim();
      const { worktreeDir } = await createWorktree({ projectDir: repo, pipelineId: 'quick001', sourceBranch: 'main', featureBranch: feature });
      if (!stands) gitIn(repo, 'worktree', 'remove', '--force', worktreeDir);
      const { key } = await freshStore(repo, { id: 'quick001', base: 'quick', datePrefix: '24-12-26', status: 'done', branch: { source: 'main', feature, worktreeDir, tipSha: gitIn(repo, 'rev-parse', feature).stdout.trim(), ...(stands ? {} : { worktreeRemoved: true, branchKept: true }) } });
      gitIn(repo, 'config', 'branch.main.remote', 'origin');
      if (pushed) for (const [k, v] of [['remote', 'origin'], ['merge', `refs/heads/${feature}`]]) gitIn(repo, 'config', `branch.${feature}.${k}`, v);
      const inode = async () => (await lstat(join(repo, '.git', 'config'), { bigint: true })).ino;
      const config = await inode();
      let report;
      const calls = await gitCalls(async () => { report = await deletePipeline({ key, id: 'quick001' }); });
      assert.deepEqual([report.warnings, report.branch, existsSync(worktreeDir), settings()], [[], feature, false, 'branch.main.remote origin']);
      assert.ok(calls.length <= most, `${calls.length} calls:\n${calls.join('\n')}`);
      assert.equal(await inode() === config, !pushed, 'the config is written anew only for settings that go');
    } })));
  } finally { guardTesting.setRacyMs(racy); if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('archive of a run whose project has a config that Worca refuses: the run goes, and the branch that stays is named with the reason', async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/refused';
  try {
    await checkRows([
      { name: 'the run is known to have left the branch there', tipSha: true, says: /^branch-delete: worca will not run git in .*remote\.origin\.uploadpack/ },
      { name: 'nothing is known of it', says: /^kept worca-cc\/refused: worca will not run git in .*remote\.origin\.uploadpack/ },
    ].map(({ name, tipSha = false, says }) => ({ name, run: async () => {
      const repo = await freshRepo();
      gitIn(repo, 'branch', feature);
      const tip = gitIn(repo, 'rev-parse', feature).stdout.trim();
      const { key } = await freshStore(repo, { id: 'refuse01', base: 'refuse', datePrefix: '24-12-26', status: 'done', branch: { source: 'main', feature, worktreeRemoved: true, branchKept: true, ...(tipSha ? { tipSha: tip } : {}) } });
      gitIn(repo, 'config', 'remote.origin.uploadpack', 'touch x; git-upload-pack');
      const report = await deletePipeline({ key, id: 'refuse01' });
      assert.deepEqual([report.archived, report.warnings.length], [true, 1], JSON.stringify(report.warnings));
      assert.match(report.warnings[0], says);
      assert.equal(gitIn(repo, 'rev-parse', feature).stdout.trim(), tip);
    } })));
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('archive of a run while git gives no answer: the run goes, and nothing is said of its branch that nobody knows', { skip: process.platform === 'win32' ? 'no mkfifo on Windows' : false }, async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/silent';
  const unsure = `branch-delete: git gave no answer about ${feature}; if it is there, delete it yourself when nothing needs it`;
  const cutShort = (tip) => { claimForArchive('silent01'); if (tip) noteTip('silent01', tip); };
  try {
    await checkRows([
      { name: 'the branch is there', says: [unsure] },
      { name: 'a person had deleted it', before: ({ repo }) => { gitIn(repo, 'branch', '-D', feature); }, says: [unsure] },
      { name: 'an archive had deleted it, and the run was restored', before: async ({ key }) => {
        assert.equal((await deletePipeline({ key, id: 'silent01' })).branch, feature); await restorePipeline({ key, id: 'silent01' });
      }, says: [] },
      { name: 'an archive that was cut short had noted the commit', before: ({ tip }) => cutShort(tip), says: [/^branch-delete: git gave no answer about worca-cc\/silent$/] },
      { name: 'an archive that was cut short had noted nothing', before: () => cutShort(null), says: [unsure] },
      { name: 'git ends with an error of its own: that is no word about the branch either', away: ['.git', 'HEAD'], says: [unsure] },
      { name: 'the project\'s folder is gone, and its branches with it', away: [], says: [] },
    ].map(({ name, before, away, says }) => ({ name, run: async () => {
      const repo = await freshRepo();
      gitIn(repo, 'branch', feature);
      const tip = gitIn(repo, 'rev-parse', feature).stdout.trim();
      const { key } = await freshStore(repo, { id: 'silent01', base: 'silent', datePrefix: '24-12-26', status: 'done', branch: { source: 'main', feature, tipSha: tip, worktreeRemoved: true, branchKept: true } });
      await before?.({ repo, key, tip });
      const had = (await listLocalBranches(repo)).includes(feature);
      const held = join(repo, '.git', 'shallow');
      const part = away && join(repo, ...away);
      if (part) await rename(part, `${part}-away`); else assert.equal(spawnSync('mkfifo', [held]).status, 0);
      const report = await deletePipeline({ key, id: 'silent01' });
      if (part) await rename(`${part}-away`, part); else await rm(held);
      assert.equal(report.archived, true);
      assert.equal(report.warnings.length, says.length, JSON.stringify(report.warnings));
      for (const [i, s] of says.entries()) if (typeof s === 'string') assert.equal(report.warnings[i], s); else assert.match(report.warnings[i], s);
      assert.equal((await listLocalBranches(repo)).includes(feature), had);
    } })));
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('archive notes where the branch is in the run\'s record before anything goes', async () => {
  const prev = process.env.WORCA_HOME;
  const repo = await freshRepo();
  const { worktreeDir, branch: feature } = await createWorktree({ projectDir: repo, pipelineId: 'noted001', sourceBranch: 'main', featureBranch: 'worca-cc/noted' });
  const { key } = await freshStore(repo, { id: 'noted001', base: 'noted', datePrefix: '23-12-26', status: 'done', branch: { source: 'main', feature, worktreeDir } });
  const tip = gitIn(repo, 'rev-parse', feature).stdout.trim();
  const { patchFs } = await import('./helpers/fs-gate.mjs');
  let seen = null;
  const undo = ['rm', 'unlink', 'rmdir'].map((fn) => patchFs(fn, (real) => async (...a) => {
    seen ??= getDb().prepare("SELECT archived_at IS NOT NULL AS claimed, json_extract(branch, '$.archiveBranch.tip') AS tip FROM pipelines WHERE id = 'noted001'").get();
    return real(...a);
  }));
  try {
    await deletePipeline({ key, id: 'noted001' });
    assert.deepEqual({ ...seen }, { claimed: 1, tip }, 'a stop of the server from here on is one the next Archive can finish');
  } finally { undo.reverse().forEach((f) => f()); if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('archive asks right before it deletes the branch: a run that starts on it while the run folder is removed keeps it', async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/taken';
  const { patchFs } = await import('./helpers/fs-gate.mjs');
  const other = (more) => seedPipelineRow({ id: 'newer001', projectKey: 'proj-00000001', status: 'running', branch: { source: 'main', ...more } });
  try {
    await checkRows([
      { name: 'it only says which branch it will use', start: async () => other({ plannedFeature: feature }), says: /kept worca-cc\/taken: run newer001 is starting on it/ },
      { name: 'a workspace run says which name its projects\' branches start with', start: async () => seedPipelineRow({ id: 'newer001', projectKey: 'proj-00000001', workspaceKey: 'wks-newer-0000aaaa', target: 'workspace', status: 'running',
        branch: { source: 'main', plannedFeature: 'worca-cc' }, workspaceMeta: { projects: [{ projectKey: 'proj-00000001' }], branches: {} } }), planned: 'worca-cc-taken', says: /kept worca-cc-taken: run newer001 is starting on it/ },
      { name: 'it is about to be set up on it', start: async () => other({ feature }), says: /kept worca-cc\/taken: run newer001 works on it too/ },
      { name: 'something has it checked out', start: async (repo) => { await createWorktree({ projectDir: repo, pipelineId: 'newer001', sourceBranch: 'main', featureBranch: feature }); }, says: /branch-delete: .*worca-cc\/taken.*newer001/ },
      { name: 'nothing starts', start: async () => {}, says: null },
      { name: 'it is about to be set up on it, and the branch is gone', start: async (repo) => { other({ feature }); gitIn(repo, 'branch', '-D', feature); }, gone: true, says: null },
      { name: 'nothing starts, and git gives no answer', start: async (repo) => { await rename(join(repo, '.git'), join(repo, '.git-away')); }, says: /branch-delete: git gave no answer about worca-cc\/taken/ },
      { name: 'it is about to be set up on it, and git gives no answer', start: async (repo) => { other({ feature }); await rename(join(repo, '.git'), join(repo, '.git-away')); }, says: /kept worca-cc\/taken: run newer001 works on it too/ },
          { name: 'at the very last moment', last: true, start: async () => other({ feature }), says: /kept worca-cc\/taken: run newer001 works on it too/ },
    ].map(({ name, start, says, last = false, gone = false, planned: feature = 'worca-cc/taken' }) => ({ name, run: async () => {
      const repo = await freshRepo();
      gitIn(repo, 'branch', feature);
      const { key, home } = await freshStore(repo, { id: 'older001', base: 'older', datePrefix: '23-12-26', status: 'done', branch: { source: 'main', feature } });
      const root = join(home, '.worca-cc', 'runs', 'older001');
      await mkdir(join(root, '.scratch'), { recursive: true });
      await writeFile(join(root, '.scratch', 'big.bin'), 'x');
      let begun = 0;
      const undo = ['rm', 'unlink', 'rmdir'].map((fn) => patchFs(fn, (real) => async (p, ...a) => {
        const out = await real(p, ...a);
        if (!last && !begun && !existsSync(join(root, '.scratch', 'big.bin'))) { begun += 1; await start(repo); }
        return out;
      }));
      const before = ([cmd, sub]) => { if (last && !begun && !existsSync(root) && cmd === 'worktree' && sub === 'list') { begun += 1; start(repo); } };
      let report;
      try { await gitCalls(async () => { report = await deletePipeline({ key, id: 'older001' }); }, { before }); } finally { undo.reverse().forEach((f) => f()); }
      if (existsSync(join(repo, '.git-away'))) await rename(join(repo, '.git-away'), join(repo, '.git'));
      assert.equal(begun, 1, 'precondition: the other run began in the middle of the archive');
      assert.deepEqual([(await listLocalBranches(repo)).includes(feature), report.branch], [!!says, says || gone ? null : feature]);
      if (says) assert.match(report.warnings.join('\n'), says); else assert.deepEqual(report.warnings, []);
    } })));
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('a cut-short archive, then Restore: what a person commits on the branch since stays at the next Archive, which says so', async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/restored';
  const repo = await freshRepo();
  gitIn(repo, 'branch', feature);
  const { key } = await freshStore(repo, { id: 'rest0001', base: 'rest', datePrefix: '23-12-26', status: 'done', branch: { source: 'main', feature } });
  try {
    claimForArchive('rest0001'); noteTip('rest0001', gitIn(repo, 'rev-parse', feature).stdout.trim());
    await restorePipeline({ key, id: 'rest0001' });
    gitIn(repo, 'checkout', '-q', feature); gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'their work'); gitIn(repo, 'checkout', '-q', 'main');
    const report = await deletePipeline({ key, id: 'rest0001' });
    assert.ok((await listLocalBranches(repo)).includes(feature));
    assert.match(report.warnings.join(), /kept worca-cc\/restored: it has moved/);
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('run.json alone says that a checkout is kept, and only the run\'s record names its place: Archive refuses', async () => {
  const prev = process.env.WORCA_HOME;
  const repo = await freshRepo();
  const wt = await createWorktree({ projectDir: repo, pipelineId: 'place001', sourceBranch: 'main', featureBranch: 'worca-cc/place', baseDir: join(tmpDir('old-home-'), 'runs', 'place001', 'repos'), checkoutName: 'm' });
  await writeFile(join(wt.worktreeDir, 'README.md'), 'not committed\n');
  const { key, home } = await freshStore(repo, { id: 'place001', base: 'place', datePrefix: '23-12-26', status: 'error', branch: { source: 'main', feature: 'worca-cc/place', worktreeDir: wt.worktreeDir } });
  try {
    await writeRunManifest(join(home, '.worca-cc', 'runs', 'place001'), { pipelineId: 'place001', runRootMode: 'detached', isWorkspace: false, members: [],
      retain: { reason: 'commit_failed', members: [{ projectKey: key, worktreeDir: wt.worktreeDir }] } });
    await assert.rejects(deletePipeline({ key, id: 'place001' }), { code: 'RETAINED_WORKTREE' });
    assert.equal(await readFile(join(wt.worktreeDir, 'README.md'), 'utf8'), 'not committed\n');
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('archive says so when git cannot delete the branch', async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/stuck';
  const repo = await freshRepo();
  gitIn(repo, 'branch', feature);
  const { key } = await freshStore(repo, { id: 'stuck001', base: 'stuck', datePrefix: '23-12-26', status: 'done', branch: { source: 'main', feature } });
  await writeFile(join(repo, '.git', 'refs', 'heads', `${feature}.lock`), '');
  try {
    const report = await deletePipeline({ key, id: 'stuck001' });
    assert.ok((await listLocalBranches(repo)).includes(feature));
    assert.equal(report.branch, null);
    assert.match(report.warnings.join('\n'), /branch-delete: .*stuck/);
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('Discard of kept work writes a line with the patch in the run\'s history', async () => {
  const prev = process.env.WORCA_HOME;
  const repo = await freshRepo();
  const wt = await createWorktree({ projectDir: repo, pipelineId: 'audit001', sourceBranch: 'main', featureBranch: 'worca-cc/audit' });
  await writeFile(join(wt.worktreeDir, 'README.md'), 'not committed\n');
  const { key } = await freshStore(repo, { id: 'audit001', base: 'audit', datePrefix: '23-12-26', status: 'error', branch: { source: 'main', feature: wt.branch, worktreeDir: wt.worktreeDir,
    commitFailed: { code: 'commit_failed', step: 'commit', message: 'hook', at: '2026-12-22T00:00:00.000Z' } } });
  try {
    const { patches } = await discardRetainedWorktrees({ key, id: 'audit001', by: 'ada' });
    const lines = getDb().prepare("SELECT text FROM pipeline_events WHERE pipeline_id = 'audit001'").all().map((e) => e.text);
    assert.ok(patches.length === 1 && lines.some((t) => /Discarded 1 retained worktree/.test(t) && t.includes(patches[0])), JSON.stringify(lines));
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('archive keeps a branch that a workspace run is starting on when the name has no room for the project\'s own part', async () => {
  const prev = process.env.WORCA_HOME;
  const { sanitizeBranchName } = await import('../src/shared/branch-name.mjs');
  const planned = sanitizeBranchName(`worca-cc/${'long-'.repeat(40)}`);
  const repo = await freshRepo();
  const feature = sanitizeBranchName(`${planned}-api`);
  gitIn(repo, 'branch', feature);
  const { key } = await freshStore(repo, { id: 'longnm01', base: 'longnm', datePrefix: '23-12-26', status: 'done', branch: { source: 'main', feature } });
  try {
    seedPipelineRow({ id: 'longnm02', projectKey: key, workspaceKey: 'wks-long-0000aaaa', target: 'workspace', status: 'running', branch: { plannedFeature: planned }, workspaceMeta: { projects: [{ projectKey: key }], branches: {} } });
    const { warnings } = await deletePipeline({ key, id: 'longnm01' });
    assert.ok((await listLocalBranches(repo)).includes(feature));
    assert.match(warnings.join('\n'), /run longnm02 is starting on it/);
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('archive deletes a branch with commits that are on no other branch only when a run is known to have left it there', async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'feature/login';
  const mine = 'proj-00000001'; const other = 'other-00000001';
  const another = (branch, { projectKey = mine, archived = true } = {}) => {
    seedPipelineRow({ id: 'known002', projectKey, status: 'done', branch });
    if (archived) getDb().prepare("UPDATE pipelines SET archived_at = 'x' WHERE id = 'known002'").run();
  };
  const rows = [
    { name: 'the run was merged, and a person made the branch again', br: ({ old }) => ({ commit: old, baseSha: old }), kept: true },
    { name: 'a person went on with the branch', br: ({ below }) => ({ commit: below, tipSha: below }), kept: true },
    { name: 'the record says nothing of it', br: () => ({}), kept: true },
    { name: 'the run was cut short, and noted only where it began', br: ({ old }) => ({ baseSha: old, startHead: old }), kept: true },
    { name: 'a person committed while the run was paused, and the run went on', br: ({ tip }) => ({ tipSha: tip, commit: tip, movedOutside: 'yes' }), kept: true },
    { name: 'the same, and it was pushed since', br: ({ tip }) => ({ commit: tip, published: { sha: tip }, movedOutside: 'yes' }) },
    { name: 'the run went on after it was cut short, to its end', br: ({ tip }) => ({ tipSha: tip, movedOutside: 'maybe' }) },
    { name: 'only a later check of the base saw it there', br: ({ tip }) => ({ baseCheck: { status: 'clean', headSha: tip }, startHead: tip }), kept: true },
    { name: 'a run of another project left one of that name there', br: () => ({}), also: ({ tip }) => another({ source: 'main', feature, commit: tip }, { projectKey: other }), kept: true },
    ...Object.entries({ tipSha: (tip) => ({ tipSha: tip }), commit: (tip) => ({ commit: tip }), baseSha: (tip) => ({ baseSha: tip }), 'an Apply of kept work': (tip) => ({ retainedApplied: { sha: tip } }), 'a push': (tip) => ({ published: { sha: tip } }) })
      .map(([name, br]) => ({ name: `the run left it there: ${name}`, br: ({ tip }) => br(tip) })),
    { name: 'an archived run of the project left it there', br: () => ({}), also: ({ tip }) => another({ source: 'main', feature, commit: tip }) },
    { name: 'an archived run committed onto it (run on the source branch)', br: () => ({}), also: ({ tip }) => another({ source: feature, feature: 'worca-cc/hidden', sameAsSource: true, mergeBack: { merged: true, sha: tip } }) },
    { name: 'the same, but a person had committed while that run was paused', br: () => ({}), also: ({ tip }) => another({ source: feature, feature: 'worca-cc/hidden', sameAsSource: true, movedOutside: 'yes', mergeBack: { merged: true, sha: tip } }), kept: true },
    { name: 'it is on another branch too', br: () => ({}), also: ({ repo }) => gitIn(repo, 'branch', 'keeps-it', feature) },
    { name: 'it was pushed', br: () => ({}), also: ({ repo, tip }) => gitIn(repo, 'update-ref', `refs/remotes/origin/${feature}`, tip) },
  ];
  try {
    await checkRows([false, true].flatMap((workspace) => rows.filter((r) => !workspace || !r.also).map(({ name, br, also, kept = false }) => ({ name: `${workspace ? 'workspace' : 'project'}: ${name}`, run: async () => {
      const repo = await freshRepo();
      const at = (ref) => gitIn(repo, 'rev-parse', '--verify', '--quiet', ref).stdout.trim();
      const old = at('main');
      gitIn(repo, 'switch', '-q', '-c', feature); gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'one');
      const below = at('HEAD');
      gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'two'); gitIn(repo, 'switch', '-q', 'main');
      const tip = at(feature);
      const branch = { source: 'main', feature, worktreeRemoved: true, branchKept: true, ...br({ old, below, tip }) };
      const run = { id: 'login001', base: 'login', datePrefix: '23-12-26', status: 'done' };
      if (workspace) await freshWorkspaceStore({ wkey: 'wks-login-0000aaaa', ...run, members: [{ projectDir: repo, branch }] });
      else await freshStore(repo, { ...run, branch });
      await also?.({ repo, tip });
      const report = await deletePipeline({ ...(workspace ? { workspaceKey: 'wks-login-0000aaaa' } : { key: mine }), id: 'login001' });
      assert.deepEqual([at(`refs/heads/${feature}`), report.warnings.length], [kept ? tip : '', kept ? 1 : 0], JSON.stringify(report.warnings));
      if (kept) assert.match(report.warnings[0], /kept feature\/login: it has commits that are on no other branch, and Worca cannot tell whether a person made some of them; delete it yourself/);
    } }))));
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('archive keeps a branch whose checkout a person deleted or moved away, also when it is where the run left it', async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'feature/moved';
  try {
    const repo = await freshRepo();
    gitIn(repo, 'branch', feature);
    const tip = gitIn(repo, 'rev-parse', feature).stdout.trim();
    await freshStore(repo, { id: 'moved001', base: 'moved', datePrefix: '23-12-26', status: 'done', branch: { source: 'main', feature, commit: tip, worktreeRemoved: true, branchKept: true } });
    noteFreedBranch(await gitCommonDir(repo), feature, '/their/checkout');
    const report = await deletePipeline({ key: 'proj-00000001', id: 'moved001' });
    assert.match(report.warnings.join('\n'), /^kept feature\/moved: a checkout that had it was deleted or moved away by hand from \/their\/checkout, /);
    assert.equal(gitIn(repo, 'rev-parse', `refs/heads/${feature}`).stdout.trim(), tip);
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('the record of an archived run says what the archive left in place, also when nobody sees the answer', async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'feature/left';
  const kept = 'Left in place by the archive: kept feature/left: a scheduled run will use it.';
  const events = () => getDb().prepare("SELECT text FROM pipeline_events WHERE pipeline_id = 'unseen01' ORDER BY id").all().map((r) => r.text);
  const set = (col, v) => getDb().prepare(`UPDATE pipelines SET ${col} = ? WHERE id = 'unseen01'`).run(v);
  try {
    await checkRows([
      { name: 'a person archives it', archive: () => deletePipeline({ key: 'proj-00000001', id: 'unseen01' }), says: [kept] },
      { name: 'the server had stopped in the middle of it', before: () => { set('archived_at', 'x'); noteTip('unseen01', 'none'); },
        archive: () => finishCutShortArchives({ log: () => {} }), says: [kept, 'Run archived: the server had stopped in the middle of it.'] },
      { name: 'the daily clean-up', before: () => set('updated_at', '2020-01-01T00:00:00.000Z'), archive: () => pruneOldRuns({ days: 1 }), says: [kept] },
    ].map(({ name, before, archive, says }) => ({ name, run: async () => {
      const repo = await freshRepo();
      gitIn(repo, 'branch', feature);
      await freshStore(repo, { id: 'unseen01', base: 'unseen', datePrefix: '23-12-26', status: 'done', branch: { source: 'main', feature, worktreeRemoved: true, branchKept: true } });
      createTicket({ projectDir: repo, runAtMs: Date.parse('2027-01-01T00:00:00Z'), request: { sourceBranch: feature } });
      before?.();
      await archive();
      assert.deepEqual(events(), says);
    } })));
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('the record of an archived run names each local branch that went, and the commit it was at: a commit on it can be brought back', async (t) => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/gone';
  const id = 'gone0001';
  const logged = t.mock.method(console, 'log', () => {});
  const events = () => getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ? AND text LIKE ? ORDER BY id').all(id, '%local branch%').map((r) => r.text);
  const leftAlone = () => getDb().prepare('SELECT count(*) AS n FROM pipeline_events WHERE pipeline_id = ? AND text LIKE ?').get(id, `Left in place by the archive: left ${feature} alone: Worca had stopped while%`).n;
  const set = (col, v) => getDb().prepare(`UPDATE pipelines SET ${col} = ? WHERE id = ?`).run(v, id);
  const archive = ({ key, workspaceKey }) => deletePipeline({ key, workspaceKey, id });
  const cutShort = ({ tips }) => { set('archived_at', 'x'); noteTip(id, tips[0]); };
  const line = (tip) => `Deleting the local branch \`${feature}\`, which is at \`${tip}\`.`;
  const finish = () => finishCutShortArchives({ log: () => {} });
  const again = ({ repos, tips }) => gitIn(repos[0], 'branch', feature, tips[0]);
  const stoppedAfterDelete = async (o) => {
    let row, last, arts;
    await gitCalls(() => archive(o), { before: (args) => {
      if (!args.includes('update-ref')) return;
      row = getDb().prepare('SELECT archived_at, branch FROM pipelines WHERE id = ?').get(id);
      last = getDb().prepare('SELECT max(id) AS n FROM pipeline_events').get().n;
      arts = getDb().prepare('SELECT kind, rel_path FROM artifacts WHERE pipeline_id = ?').all(id);
    } });
    assert.ok(row.archived_at && arts.length, 'the archive had begun and not ended');
    set('archived_at', row.archived_at); set('branch', row.branch);
    getDb().prepare('DELETE FROM pipeline_events WHERE id > ?').run(last);
    for (const a of arts) recordArtifact(id, a.kind, a.rel_path);
  };
  const log = (tip) => `[worca] run ${id} is deleted; its local branch ${feature} was at ${tip}`;
  try {
    await checkRows([
      { name: 'a person archives it', archive, says: ([tip]) => [line(tip)] },
      { name: 'a workspace run', members: 2, archive, says: (tips) => tips.map((tip, i) => `member-0000000${i + 1}: ${line(tip)}`) },
      { name: 'the server had stopped in the middle of it', before: cutShort, archive: finish, says: ([tip]) => [line(tip)] },
      { name: 'the server had stopped right after the branch went', before: stoppedAfterDelete, archive: finish, says: ([tip]) => [line(tip)] },
      { name: 'the same, and git cannot tell at the next start whether it is there', left: true, before: stoppedAfterDelete, says: ([tip]) => [line(tip)],
        archive: async ({ repos: [repo] }) => { const head = join(repo, '.git', 'HEAD'); await rename(head, `${head}-away`); await finish(); await rename(`${head}-away`, head); } },
      { name: 'the same, and Worca refuses the project\'s config at the next start: a look at a branch runs nothing that the config names', before: stoppedAfterDelete, says: ([tip]) => [line(tip)],
        archive: async ({ repos: [repo] }) => { gitIn(repo, 'config', 'remote.origin.uploadpack', 'touch x; git-upload-pack'); await finish(); gitIn(repo, 'config', '--unset', 'remote.origin.uploadpack'); } },
      { name: 'the same, and the project\'s folder is away at the next start; then Delete', before: stoppedAfterDelete, says: ([tip]) => [line(tip)], logs: ([tip]) => [log(tip)],
        archive: async ({ key, repos: [repo] }) => { await rename(repo, `${repo}-away`); await finish(); await rename(`${repo}-away`, repo); await purgePipeline({ key, id }); } },
      { name: 'the same, and a person restores the run and archives it again', before: stoppedAfterDelete, archive: async (o) => { await restorePipeline({ key: o.key, id }); await archive(o); }, says: ([tip]) => [line(tip)] },
      { name: 'the server had stopped right before the branch went: nobody can tell that from right after', kept: true, before: async (o) => { await stoppedAfterDelete(o); again(o); }, archive: finish, says: ([tip]) => [line(tip)] },
      { name: 'the server had stopped right after it went, a person makes it again, then Restore and Archive', kept: true, before: stoppedAfterDelete, says: ([tip]) => [line(tip)],
        archive: async (o) => { await finish(); again(o); await restorePipeline({ key: o.key, id }); await archive(o); } },
      { name: 'the same with a Check out before the Archive', kept: true, before: stoppedAfterDelete, says: ([tip]) => [line(tip)],
        archive: async (o) => { await finish(); again(o); await restorePipeline({ key: o.key, id }); await checkoutRun({ id }); await discardCheckout({ id }); await archive(o); } },
      { name: 'git is killed right after it deleted the branch', says: ([tip]) => [line(tip)],
        archive: (o) => gitCalls(() => archive(o), { before: (args) => { if (args.includes('update-ref')) gitIn(o.repos[0], 'branch', '-D', feature); } }) },
      { name: 'the daily clean-up, for a branch whose commits are on another one too', before: ({ repos }) => { gitIn(repos[0], 'branch', 'keeps-it', feature); set('updated_at', '2020-01-01T00:00:00.000Z'); }, archive: () => pruneOldRuns({ days: 1 }), says: ([tip]) => [line(tip)] },
      { name: 'Delete: the log names it too', archive: ({ key }) => purgePipeline({ key, id }), says: ([tip]) => [line(tip)], logs: ([tip]) => [log(tip)] },
      { name: 'Delete of a workspace run', members: 2, archive: ({ workspaceKey }) => purgePipeline({ workspaceKey, id }), says: (tips) => tips.map((tip, i) => `member-0000000${i + 1}: ${line(tip)}`), logs: (tips) => tips.map(log) },
      { name: 'Delete of a run that was archived before', archive: async (o) => { await archive(o); await purgePipeline({ key: o.key, id }); }, says: ([tip]) => [line(tip)], logs: ([tip]) => [log(tip)] },
    ].map(({ name, members = 0, before, archive: go, says, logs = () => [], kept = false, left = kept }) => ({ name, run: async () => {
      const repos = [];
      for (let i = 0; i < (members || 1); i++) {
        const repo = await freshRepo();
        gitIn(repo, 'switch', '-q', '-c', feature); gitIn(repo, 'commit', '-q', '--allow-empty', '-m', `their work ${i}`); gitIn(repo, 'switch', '-q', 'main');
        repos.push(repo);
      }
      const tips = repos.map((repo) => gitIn(repo, 'rev-parse', feature).stdout.trim());
      const branch = (i) => ({ source: 'main', feature, tipSha: tips[i], worktreeRemoved: true, branchKept: true });
      const run = { id, base: 'gone', datePrefix: '24-12-26', status: 'done' };
      const { key } = members ? await freshWorkspaceStore({ wkey: 'wks-gone-0000aaaa', ...run, members: repos.map((projectDir, i) => ({ projectDir, branch: branch(i) })) })
        : await freshStore(repos[0], { ...run, branch: branch(0) });
      const o = { key, workspaceKey: members ? 'wks-gone-0000aaaa' : null, repos, tips };
      await before?.(o);
      logged.mock.resetCalls();
      await go(o);
      assert.deepEqual(events(), says(tips));
      assert.equal(leftAlone(), left ? 1 : 0);
      assert.deepEqual(logged.mock.calls.map((c) => c.arguments[0]).filter((l) => /it was at|was at/.test(l)), logs(tips));
      for (const [i, repo] of repos.entries()) {
        assert.equal((await listLocalBranches(repo)).includes(feature), kept);
        const { state } = (await readPipelineByKey(o.key ?? `workspaces/${o.workspaceKey}`, id)) || {};
        assert.deepEqual(deletedBranches(members ? Object.values(state.branches) : [state.branch])[i], { name: feature, tip: tips[i] }, 'what the page reads');
        gitIn(repo, 'branch', 'restored', tips[i]);
        assert.equal(gitIn(repo, 'log', '-1', '--format=%s', 'restored').stdout.trim(), `their work ${i}`);
      }
    } })));
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('a run that a person restores while the start of Worca waits to finish its archive stays restored', async () => {
  const prev = process.env.WORCA_HOME;
  const id = 'backed01';
  try {
    const { key, pdir } = await freshStore(await freshRepo(), { id, base: 'backed', datePrefix: '24-12-26', status: 'done' });
    claimForArchive(id);
    let finishing;
    await withRunLock(id, async () => {
      finishing = finishCutShortArchives({ log: () => {} });
      await restorePipeline({ key, id });
    });
    assert.deepEqual(await finishing, []);
    assert.equal(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get(id).archived_at, null);
    assert.ok(existsSync(pdir), 'its folder is still there');
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('a branch that is only out of sight, that git kept, or that a person deleted, is not noted as gone', async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/there';
  const record = () => getDb().prepare("SELECT branch FROM pipelines WHERE id = 'there001'").get().branch;
  const lines = () => getDb().prepare("SELECT text FROM pipeline_events WHERE pipeline_id = 'there001' AND text LIKE '%local branch%'").all();
  const named = () => deletedBranches([JSON.parse(record())]);
  const away = (stand) => async (repo) => {
    await rename(repo, `${repo}-away`); await stand?.(repo);
    return async () => { await rm(repo, { recursive: true, force: true }); await rename(`${repo}-away`, repo); };
  };
  try {
    await checkRows([['its project folder is away', away()], ['an empty folder stands in its place', away((dir) => mkdir(dir))],
      ['another repository answers in its place', away(async (dir) => rename(await freshRepo(), dir))], ['git is not there', () => withNoGit()]].map(([name, hide]) => ({ name, run: async () => {
      const repo = await freshRepo();
      gitIn(repo, 'branch', feature);
      const tip = gitIn(repo, 'rev-parse', feature).stdout.trim();
      const branch = { source: 'main', feature, tipSha: tip, worktreeRemoved: true, branchKept: true };
      const { key } = await freshStore(repo, { id: 'there001', base: 'there', datePrefix: '24-12-26', status: 'done', branch });
      claimForArchive('there001'); noteTip('there001', tip, { deleting: true });
      const back = await hide(repo);
      try { await finishCutShortArchives({ log: () => {} }); } finally { await back(); }
      assert.deepEqual([lines(), JSON.parse(record()).archiveBranch], [[], { tip, deleting: true }]);
      await restorePipeline({ key, id: 'there001' });
      seedPipelineRow({ id: 'other001', projectKey: key, status: 'done', branch });
      const report = await deletePipeline({ key, id: 'other001' });
      assert.match(report.warnings.join(), /kept worca-cc\/there: run there001 works on it too/);
      assert.ok((await listLocalBranches(repo)).includes(feature));
    } })).concat([true, false].map((restore) => ({ name: `a person went on with it and deleted it, then ${restore ? 'Restore and Archive' : 'Delete'}`, run: async () => {
      const repo = await freshRepo();
      gitIn(repo, 'branch', feature);
      const { key } = await freshStore(repo, { id: 'there001', base: 'there', datePrefix: '24-12-26', status: 'done', branch: { source: 'main', feature, worktreeRemoved: true, branchKept: true } });
      createTicket({ projectDir: repo, runAtMs: Date.parse('2027-01-01T00:00:00Z'), request: { sourceBranch: feature } });
      assert.match((await deletePipeline({ key, id: 'there001' })).warnings.join(), /kept worca-cc\/there: a scheduled run will use it/);
      gitIn(repo, 'switch', '-q', feature); gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'their work'); gitIn(repo, 'switch', '-q', 'main'); gitIn(repo, 'branch', '-D', feature);
      if (restore) { await restorePipeline({ key, id: 'there001' }); await deletePipeline({ key, id: 'there001' }); } else await purgePipeline({ key, id: 'there001' });
      assert.deepEqual([lines(), JSON.parse(record()).archiveBranch.gone, named()], [[], undefined, []]);
    } }))).concat([{ name: 'a commit lands on it right before git is to delete it', run: async () => {
      const repo = await freshRepo();
      gitIn(repo, 'branch', feature);
      const tip = gitIn(repo, 'rev-parse', feature).stdout.trim();
      const { key } = await freshStore(repo, { id: 'there001', base: 'there', datePrefix: '24-12-26', status: 'done', branch: { source: 'main', feature, tipSha: tip, worktreeRemoved: true, branchKept: true } });
      let late = false, report;
      await gitCalls(async () => { report = await deletePipeline({ key, id: 'there001' }); }, { before: (args) => {
        if (late || !args.includes('update-ref')) return;
        late = true;
        gitIn(repo, 'switch', '-q', feature); gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'their work'); gitIn(repo, 'switch', '-q', 'main');
      } });
      assert.match(report.warnings.join(), /^branch-delete: /);
      const said = getDb().prepare("SELECT text FROM pipeline_events WHERE pipeline_id = 'there001' ORDER BY id").all().map((r) => r.text.replace(/(branch-delete: ).*/s, '$1'));
      assert.deepEqual(said.slice(-2), [`Deleting the local branch \`${feature}\`, which is at \`${tip}\`.`, 'Left in place by the archive: branch-delete: '], 'what was tried, and that it stayed');
      assert.deepEqual([JSON.parse(record()).archiveBranch, named()], [{ tip }, []]);
      assert.equal(gitIn(repo, 'log', '-1', '--format=%s', feature).stdout.trim(), 'their work');
    } }, { name: 'the disk errors right after git deleted it: the archive fails, and the record still names the branch', run: async () => {
      const repo = await freshRepo();
      gitIn(repo, 'branch', feature);
      const tip = gitIn(repo, 'rev-parse', feature).stdout.trim();
      const { key } = await freshStore(repo, { id: 'there001', base: 'there', datePrefix: '24-12-26', status: 'done', branch: { source: 'main', feature, tipSha: tip, worktreeRemoved: true, branchKept: true } });
      getDb().exec(`CREATE TEMP TRIGGER full_disk BEFORE UPDATE OF branch ON pipelines WHEN NEW.branch LIKE '%"gone":true%' BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`);
      await assert.rejects(deletePipeline({ key, id: 'there001' }), /the disk is full/);
      getDb().exec('DROP TRIGGER full_disk');
      assert.deepEqual([(await listLocalBranches(repo)).includes(feature), named()], [false, [{ name: feature, tip }]]);
      gitIn(repo, 'branch', feature, tip);
      assert.match((await deletePipeline({ key, id: 'there001' })).warnings.join(), /^left worca-cc\/there alone: /, 'made again by a person: the next archive leaves it');
    } }]));
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('archive does not look at the folder of another project whose waiting runs use other branches: it can be on a disk that does not answer', async (t) => {
  const prev = process.env.WORCA_HOME;
  const feature = 'feature/next-app';
  const T = Date.parse('2027-01-01T00:00:00Z');
  const request = { sourceBranch: 'main', featureBranch: 'feature/theirs' };
  const cancel = (ticketId) => getDb().prepare("UPDATE scheduled_runs SET status = 'canceled' WHERE id = ?").run(ticketId);
  const rows = [
    ['a scheduled run', (dir) => createTicket({ projectDir: dir, runAtMs: T, request })],
    ['a schedule', (dir) => { const { ticket } = createSchedule({ projectDir: dir, request, rule: { freq: 'daily', time: '09:00', tz: 'UTC', anchor: '2027-01-01' } }); if (ticket) cancel(ticket.id); }],
    ['a run sequence', (dir) => { for (const m of createRunSequence({ id: 'seq_0123456789ab', title: 'S', projectKey: 'other-00000002', projectDir: dir, sourceBranch: 'main', members: [{ title: 'one', request }, { title: 'two', request }] }).members) cancel(m.ticketId); }],
    ['a scheduled run of a workspace', (dir) => {
      getDb().prepare("INSERT INTO workspaces (id, name, created_at, updated_at) VALUES ('wks-next-0000aaaa', 'W', 'x', 'x')").run();
      getDb().prepare("INSERT INTO workspace_projects (workspace_id, project_key, ordinal) VALUES ('wks-next-0000aaaa', ?, 0)").run(dir);
      createTicket({ workspaceId: 'wks-next-0000aaaa', runAtMs: T, request });
    }],
  ];
  const asked = t.mock.method(realpathSync, 'native', realpathSync.native);
  try {
    await checkRows(rows.map(([name, waits]) => ({ name, run: async () => {
      const [repo, other] = [await freshRepo(), await freshRepo()];
      gitIn(repo, 'branch', feature);
      await freshStore(repo, { id: 'next0001', base: 'next', datePrefix: '23-12-26', status: 'done', branch: { source: 'main', feature, worktreeRemoved: true, branchKept: true } });
      waits(other);
      asked.mock.resetCalls();
      await deletePipeline({ key: 'proj-00000001', id: 'next0001' });
      assert.deepEqual(asked.mock.calls.map((c) => String(c.arguments[0])).filter((p) => p.includes(basename(other))), []);
      assert.equal((await listLocalBranches(repo)).includes(feature), false);
    } })));
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

test('archive keeps a branch that a run which waits for its start will use, and says so', async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'feature/next-app';
  const T = Date.parse('2027-01-01T00:00:00Z');
  const daily = { freq: 'daily', time: '09:00', tz: 'UTC', anchor: '2027-01-01' };
  const set = (table, id, cols) => getDb().prepare(`UPDATE ${table} SET ${Object.keys(cols).map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(cols), id);
  const ticket = (projectDir, request, opts = {}) => createTicket({ projectDir, runAtMs: T, request, ...opts });
  const inWorkspace = (repo, id = 'wks-next-0000aaaa') => {
    getDb().prepare("INSERT INTO workspaces (id, name, created_at, updated_at) VALUES (?, ?, 'x', 'x')").run(id, id);
    if (repo) getDb().prepare('INSERT INTO workspace_projects (workspace_id, project_key, ordinal) VALUES (?, ?, 0)').run(id, repo);
    return id;
  };
  const sequence = (repo) => createRunSequence({ id: 'seq_0123456789ab', title: 'S', projectKey: 'proj-00000001', projectDir: repo, sourceBranch: feature, members: [{ title: 'one', request: {} }, { title: 'two', request: {} }] });
  const started = (repo) => { const s = sequence(repo); for (const m of s.members) set('scheduled_runs', m.ticketId, { status: 'fired', pipeline_id: `run${m.position}` }); getDb().prepare("UPDATE run_sequence_members SET pipeline_id = 'run' || position").run(); return s; };
  const member = (repo, cols) => {
    const s = createRunSequence({ id: 'seq_0123456789ab', title: 'S', projectKey: 'proj-00000001', projectDir: repo, sourceBranch: 'main', members: [{ title: 'one', request: { featureBranch: feature } }, { title: 'two', request: {} }] });
    for (const m of s.members) set('scheduled_runs', m.ticketId, { status: 'failed' });
    for (const [k, v] of Object.entries(cols)) getDb().prepare(`UPDATE run_sequence_members SET ${k} = ? WHERE position = 1`).run(v);
  };
  const retyped = (repo) => [join(dirname(repo), basename(repo).toUpperCase()), repo].find(existsSync);
  const run = (status, branch) => seedPipelineRow({ id: 'early002', projectKey: 'proj-00000001', status, branch });
  const scheduled = /a scheduled run will use it/; const series = /a schedule starts its runs on it/; const open = /a run sequence that has not ended uses it/; const told = /run early002 was told to use it and is not set up yet/;
  const rows = [
    ['a scheduled run starts from it', (repo) => ticket(repo, { sourceBranch: feature }), scheduled],
    ['a scheduled run works on it', (repo) => ticket(repo, { featureBranch: feature }), scheduled],
    ['a scheduled run of the project, typed in another spelling', (repo) => ticket(retyped(repo), { sourceBranch: feature }), scheduled],
    ['a scheduled run of a workspace that has the project in another spelling', (repo) => ticket(null, { sourceBranch: feature }, { workspaceId: inWorkspace(retyped(repo)) }), scheduled],
    ['a scheduled run was missed', (repo) => set('scheduled_runs', ticket(repo, { sourceBranch: feature }).id, { status: 'missed' }), scheduled],
    ['a scheduled run is about to start', (repo) => set('scheduled_runs', ticket(repo, { sourceBranch: feature }).id, { status: 'firing' }), scheduled],
    ['a scheduled run is on its way, and has no row yet', (repo) => set('scheduled_runs', ticket(repo, { sourceBranch: feature }).id, { status: 'fired' }), scheduled],
    ['a scheduled run has started', (repo) => set('scheduled_runs', ticket(repo, { sourceBranch: feature }).id, { status: 'fired', pipeline_id: 'other003' }), null],
    ['a scheduled run was canceled', (repo) => set('scheduled_runs', ticket(repo, { sourceBranch: feature }).id, { status: 'canceled' }), null],
    ['a scheduled run of another project', async () => ticket(await freshRepo(), { sourceBranch: feature }), null],
    ['a scheduled run that starts from the archived run\'s branch, whatever its name', (repo) => ticket(repo, {}, { after: { kind: 'pipeline', id: 'next0001' }, sourceFromPrevious: true }), scheduled],
    ['a scheduled run that only waits for the archived run', (repo) => ticket(repo, {}, { after: { kind: 'pipeline', id: 'next0001' } }), null],
    ['a scheduled run after the ticket the archived run came from', (repo) => { const t = ticket(repo, {}); set('scheduled_runs', t.id, { status: 'fired', pipeline_id: 'next0001' }); ticket(repo, {}, { after: { kind: 'ticket', id: t.id }, sourceFromPrevious: true }); }, scheduled],
    ['a scheduled run after the ticket that resumes the archived run', (repo) => { const t = ticket(repo, {}); set('scheduled_runs', t.id, { resume_pipeline_id: 'next0001' }); ticket(repo, {}, { after: { kind: 'ticket', id: t.id }, sourceFromPrevious: true }); }, scheduled],
    ['a scheduled run of a workspace that has the project, on a branch of another name', (repo) => ticket(null, { featureBranch: 'feature/nex' }, { workspaceId: inWorkspace(repo) }), null],
    ['a scheduled run of a workspace, with the project\'s part after its name', (repo) => ticket(null, { featureBranch: 'Feature/Next' }, { workspaceId: inWorkspace(repo) }), scheduled],
    ['a scheduled run of a workspace, one project of which starts from it', (repo) => ticket(null, { sourceBranchByKey: { 'proj-00000001': feature } }, { workspaceId: inWorkspace(repo) }), scheduled],
    ['a scheduled run of a workspace without the project', () => ticket(null, { sourceBranch: feature }, { workspaceId: inWorkspace(null) }), null],
    ['a schedule', (repo) => { const { ticket: t } = createSchedule({ projectDir: repo, request: { sourceBranch: feature }, rule: daily }); if (t) set('scheduled_runs', t.id, { status: 'canceled' }); }, series],
    ['a schedule that has ended', (repo) => { const { schedule, ticket: t } = createSchedule({ projectDir: repo, request: { sourceBranch: feature }, rule: daily }); set('schedules', schedule.id, { status: 'ended' }); if (t) set('scheduled_runs', t.id, { status: 'canceled' }); }, null],
    ['a run sequence', started, open],
    ['a run sequence that has ended', (repo) => set('run_sequences', started(repo).id, { ended_at: 'x' }), null],
    ['a run sequence that was canceled', (repo) => set('run_sequences', started(repo).id, { canceled_at: 'x' }), null],
    ['a run of a sequence whose start failed: a person can try it again', (repo) => member(repo, {}), open],
    ['a run of a sequence that has started', (repo) => member(repo, { pipeline_id: 'other003' }), null],
    ['a run of a sequence that was skipped', (repo) => member(repo, { skipped_at: 'x' }), null],
    ['a paused run that is not set up yet and starts from it', () => run('paused', { start: { source: feature } }), told],
    ['a paused run that is not set up yet and will work on it', () => run('paused', { plannedFeature: feature }), told],
    ['a paused run whose set-up failed and that starts from it', () => run('paused', { source: feature, plannedFeature: 'worca-cc/x', reuse: false }), told],
    ['a paused run that is set up and started from it', () => run('paused', { source: feature, feature: 'worca-cc/x', worktreeDir: '/gone' }), null],
    ['a stopped run that was never set up', () => run('stopped', { start: { source: feature }, plannedFeature: feature }), null],
    ['a paused run of a workspace that starts from it', (repo) => seedPipelineRow({ id: 'early002', projectKey: 'zzz-00000001', workspaceKey: 'wks-next-0000aaaa', target: 'workspace', status: 'paused', branch: { start: { source: 'dev', members: { 'proj-00000001': { source: feature, feature: null } } } },
      workspaceMeta: { projects: [{ projectKey: 'proj-00000001', projectDir: repo }], branches: {} } }), told],
    ['a paused run of a workspace, all of whose projects start from it', (repo) => seedPipelineRow({ id: 'early002', projectKey: 'zzz-00000001', workspaceKey: 'wks-next-0000aaaa', target: 'workspace', status: 'paused', branch: { start: { source: feature } },
      workspaceMeta: { projects: [{ projectKey: 'proj-00000001', projectDir: repo }], branches: {} } }), told],
    ['a paused run of a workspace that has the project, before its row lists any', (repo) => seedPipelineRow({ id: 'early002', projectKey: 'zzz-00000001', workspaceKey: inWorkspace(repo), target: 'workspace', status: 'paused', branch: { start: { source: feature } } }), told],
    ['a paused run of a workspace without the project', () => seedPipelineRow({ id: 'early002', projectKey: 'zzz-00000001', workspaceKey: 'wks-next-0000aaaa', target: 'workspace', status: 'paused', branch: { start: { source: feature } },
      workspaceMeta: { projects: [{ projectKey: 'zzz-00000001', projectDir: '/elsewhere' }], branches: {} } }), null],
  ];
  try {
    await checkRows(rows.map(([name, waits, why]) => ({ name, run: async () => {
      const repo = await freshRepo();
      gitIn(repo, 'branch', feature);
      await freshStore(repo, { id: 'next0001', base: 'next', datePrefix: '23-12-26', status: 'done', branch: { source: 'main', feature, worktreeRemoved: true, branchKept: true } });
      await waits(repo);
      const report = await deletePipeline({ key: 'proj-00000001', id: 'next0001' });
      assert.deepEqual([(await listLocalBranches(repo)).includes(feature), report.warnings.length], [!!why, why ? 1 : 0], JSON.stringify(report.warnings));
      if (why) assert.match(report.warnings[0], why);
    } })));
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});
