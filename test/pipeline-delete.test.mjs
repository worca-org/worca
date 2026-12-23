// test/pipeline-delete.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, rm, readdir, chmod, rename, lstat, symlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { deletePipeline, discardRetainedWorktrees, purgePipeline, restorePipeline } from '../src/core/pipeline-delete.mjs';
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
import { updateBranchRecords } from '../src/core/checkout.mjs';
import { createSchedule, createTicket } from '../src/core/scheduler.mjs';
import { createRunSequence } from '../src/core/run-sequences.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { checkRows } from './helpers/rows.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { claimForArchive } from '../src/core/runs/run-ownership.mjs';
import { agentWorktree, isRegistered, moveAway, worktreeOutOfReach } from './helpers/own-worktree.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX_SHIM = { skip: process.platform === 'win32' ? 'fake claude shim is a POSIX shell script (no .exe stand-in on Windows)' : false };

const created = [];
after(() => {
  _resetForTests();
  return Promise.all(created.map((d) => rm(d, { recursive: true, force: true })));
});

// A real git repo so branch/worktree teardown is exercised for real.
async function freshRepo() {
  const dir = templateRepo('del-repo', { branch: 'main', user: true, files: { 'README.md': '# hi\n' } });
  created.push(dir);
  return dir;
}

// A store key dir with one pipeline + its plan/review files, plus a sibling that
// must survive (proves the index-based deleter only ever unlinks the EXACT
// recorded files). The pipeline dir is named exactly like the real one:
// <datePrefix>-<base>-<id>. The plan/review md live on the FS (still markdown);
// the durable record is the DB pipelines row + the artifacts index pointing at
// those store-root-relative paths.
async function freshStore(repoDir, { id, base, datePrefix, status, branch, title }) {
  const home = tmpDir('worca-cc-del-store-');
  created.push(home);
  _resetForTests(); process.env.WORCA_HOME = home;           // DB opens under this home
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
  await writeFile(join(root, 'plans', `${datePrefix}-${base}-extra.md`), '# keep', 'utf8'); // NOT indexed -> survives
  // DB: the project store_meta (so rowToState reconstructs state.projectDir, the
  // teardown repo), the pipeline row, and the indexed artifacts (store-root-relative
  // for plan/review). Mirrors what createPipeline's ensureMeta + INSERT persist.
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

// A workspace store dir (store/workspaces/<wkey>/) with one pipeline whose
// workspaceMeta.branches is the per-project map. `members` is [{ projectDir, branch }].
// The ws row stores branches/projects in the workspace_meta JSON column; the
// reconstructed state.branches/state.projects drive the per-member teardown.
async function freshWorkspaceStore({ wkey, id, base, datePrefix, status, title, members }) {
  const home = tmpDir('worca-cc-del-ws-');
  created.push(home);
  _resetForTests(); process.env.WORCA_HOME = home;           // DB opens under this home
  const root = join(home, '.worca-cc', 'store', 'workspaces', wkey);
  const pdir = join(root, 'pipelines', `${datePrefix}-${base}-${id}`);
  await mkdir(pdir, { recursive: true });
  const branches = {};
  const projects = [];
  for (let i = 0; i < members.length; i++) {
    const pk = `member-0000000${i + 1}`;
    projects.push({ projectKey: pk, projectDir: members[i].projectDir, projectName: `m${i}` });
    branches[pk] = members[i].branch; // { source, feature, worktreeDir, reusedExisting }
  }
  await writeFile(join(pdir, 'prompt.md'), `# ${title ?? 'Add login screen'}\n`, 'utf8');
  await mkdir(join(root, 'plans'), { recursive: true });
  await mkdir(join(root, 'reviews'), { recursive: true });
  await writeFile(join(root, 'plans', `${datePrefix}-${base}.md`), '# plan', 'utf8');
  await writeFile(join(root, 'reviews', `${datePrefix}-${base}-impl-review.md`), '# r', 'utf8');
  await writeFile(join(root, 'plans', `${datePrefix}-${base}-extra.md`), '# keep', 'utf8'); // NOT indexed -> survives
  // DB: ws pipeline row (workspace_meta carries branches/projects) + indexed md.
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
  // Real worktree + feature branch off main.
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

// Archive deletes a run's branch with `git branch -D`. What stops it from taking a person's commits is git's refusal while a
// worktree holds the branch, and that worktree may be out of reach right now.
test('archive keeps a branch that a worktree out of reach holds, and says so; the run\'s own missing checkout is no reason', async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/shared-branch';
  /** Archive a run of `repo` as a project run and as a workspace run: [name, report]. */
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
    { name: `${kind}: a person checked the run out and moved the folder`, run: async () => {
      const repo = await freshRepo();
      const wt = await createWorktree({ projectDir: repo, pipelineId: 'mine03', sourceBranch: 'main', featureBranch: feature });
      gitIn(wt.worktreeDir, 'commit', '-q', '--allow-empty', '-m', 'their commit in the checkout');
      const tip = gitIn(wt.worktreeDir, 'rev-parse', 'HEAD').stdout.trim();
      const putBack = moveAway(wt.worktreeDir);
      const report = await run(repo, { source: 'main', feature, worktreeDir: wt.worktreeDir, checkout: { at: '2026-12-22T00:00:00Z', policy: 'on-demand' } });
      assert.ok(report.warnings.some((w) => w.includes(`kept ${feature}: its checkout`) && w.includes(wt.worktreeDir)), JSON.stringify(report.warnings));
      assert.equal(gitIn(repo, 'rev-parse', `refs/heads/${feature}`).stdout.trim(), tip);
      assert.ok(isRegistered(repo, wt.worktreeDir));
      putBack();
      assert.equal(gitIn(wt.worktreeDir, 'rev-parse', 'HEAD').stdout.trim(), tip, 'the moved checkout works once it is back');
    } },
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

/** What an archive writes in the run's record right after its claim. */
const noteTip = (id, tip) => getDb().prepare("UPDATE pipelines SET branch = json_set(branch, '$.archiveBranch', json(?)) WHERE id = ?").run(JSON.stringify({ tip }), id);

test('an archive that is finished later deletes its own branch and no other of that name', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/reused';
  const tipOf = (repo) => gitIn(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${feature}`).stdout.trim();
  const commitOn = (repo) => { gitIn(repo, 'checkout', '-q', feature); gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'newer work'); gitIn(repo, 'checkout', '-q', 'main'); return tipOf(repo); };
  /** A finished run whose archive left a folder it could not remove; its branch is gone. */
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
    // Another project, a run that ended before it got to it, a restored run whose branch its archive had deleted, a workflow
    // test's own copy, or a run whose branch was dropped: none of them needs this branch.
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

// A not_written record on a branch this run did NOT create: the person's own branch, reused (no baseSha; its startHead
// is the tip it started from). Discard drops the files and keeps that branch.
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
  // Two real repos, each with its own worktree + feature branch, recorded in the
  // per-project workspace_meta.branches map. Delete must clean BOTH and remove the
  // ws dir + the indexed ws-store markdown.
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
    // Indexed plan/review markdown in the WORKSPACE store removed (sibling kept).
    const plans = await readdir(join(root, 'plans'));
    assert.deepEqual(plans.sort(), ['04-06-26-add-login-screen-extra.md'], 'only the non-indexed sibling survives');
    const reviews = await readdir(join(root, 'reviews'));
    assert.equal(reviews.length, 0, 'indexed review md removed');
    // BOTH per-project worktrees + branches cleaned.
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
    // No FK cascade fires any more (the row is UPDATEd, not DELETEd) — the archive
    // deletes the artifacts index explicitly, because its files were just unlinked.
    assert.equal((await listArtifacts('cas1')).length, 0, 'artifacts index cleared explicitly');
    // Inverted expectation: archive is a SOFT delete. The row is the permanent
    // statistical record of the run, so it must outlive its files.
    const row = getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get('cas1');
    assert.ok(row, 'pipelines row survives the archive');
    assert.ok(row.archived_at, 'archived_at is stamped');
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

// ── Phase 1: the detached run root is removed too (§8.13 guards) ──────────────
// Without this, archiving a paused or interrupted detached run from the UI would
// leave the generated CLAUDE.md, mcp.json, run.json, the workspace skill mount and
// the emptied repos/ shell on disk permanently — nothing else ever reclaims a run
// root, and the archived row keeps pointing at it.

test('deleting a PAUSED detached run removes <worcaHome>/runs/<id>; a later sweep finds nothing', async () => {
  const repo = await freshRepo();
  const prev = process.env.WORCA_HOME;
  const { home } = await freshStore(repo, {
    id: 'det00001', base: 'add-login-screen', datePrefix: '04-06-26', status: 'paused',
    branch: null,
  });
  try {
    // A realistic detached run root: repos/<key> holding a live checkout, plus the
    // generated files a completed run would have left had it not been paused.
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
    // Re-point the row's branch column at the run-root checkout so the existing
    // per-member cleanup has something to do, exactly as a real run would.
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

    // The sweep now has nothing to do: no row-less run root is left to quarantine.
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
    // A sibling run root belonging to a DIFFERENT pipeline must survive untouched
    // (the §8.13 basename guard is what makes that true).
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

/** What sits beside `out` under its own name. Its folder is the shared temp dir, so only names that start with it count. */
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
  if (typeof process.getuid === 'function' && process.getuid() === 0) return; // chmod is inert under root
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
  // Make removal fail while the snapshot still works: the worktree DIR is made
  // read-only, so `git add -A` / `git diff` still READ it (the index lives in the
  // main repo's .git), but neither `git worktree remove --force` nor the rm
  // backstop can unlink its contents. (Assumes a non-root test user, like the
  // rest of the suite.)
  await chmod(wt.worktreeDir, 0o555);
  try {
    // freshStore hardcodes store key 'proj-00000001' (NOT projectKey(repo)), so
    // the discard must address the row by key — projectDir would miss it.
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
    // Address by store key: freshStore hardcodes 'proj-00000001' (see Task 9).
    const report = await discardRetainedWorktrees({ key: 'proj-00000001', id: 'manifly01' });
    assert.equal(report.discarded, true, 'manifest-only retention is discardable, not a permanent wedge');
    assert.equal(existsSync(wt.worktreeDir), false, 'the checkout is reclaimed');
    assert.equal(report.patches.length, 1, 'a recovery patch was saved first');
  } finally {
    if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev;
  }
});

test('a run.json that names a folder or a branch that is not the run\'s own: Discard leaves both alone, and Archive is not held up', async () => {
  const prev = process.env.WORCA_HOME;
  try {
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
    // Rename the run dir to an upper-cased suffix the current readdir fallback misses.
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
  const WKEY = 'wks-retain-0000abcd'; // MUST satisfy WORKSPACE_KEY_RE (8-hex tail)
  const repoA = await freshRepo();
  const wtA = await createWorktree({ projectDir: repoA, pipelineId: 'retainwd', sourceBranch: 'main', featureBranch: 'worca-cc/retainwd-a' });
  await writeFile(join(wtA.worktreeDir, 'a.txt'), 'kept\n');
  const prev = process.env.WORCA_HOME;
  await freshWorkspaceStore({
    wkey: WKEY, id: 'retainwd', base: 'retained-del', datePrefix: '04-06-26', status: 'done',
    members: [{ projectDir: repoA, branch: { source: 'main', feature: wtA.branch, worktreeDir: wtA.worktreeDir, commitFailed: { code: 'commit_failed', step: 'commit', message: 'hook', at: new Date().toISOString() } } }],
  });
  // freshWorkspaceStore seeds only the pipelines row; deleteWorkspace's
  // membership-first check needs the registry row too. Insert AFTER
  // freshWorkspaceStore (its _resetForTests() wipes anything earlier).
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

// Shape/regression check, NOT a guard test: `feature` is the hidden branch, so this passes with or
// without Step 5. It pins that a same-branch row archives like any run (hidden branch gone, source kept).
// The two tests after it are the guard tests: each fails without the change.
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
  gitIn(repo, 'checkout', '-q', '-b', 'other');   // main checked out NOWHERE: without the guard, `git branch -D main` would succeed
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
  gitIn(repo, 'branch', 'worca-cc/a-feat');       // A's feature branch, NOT checked out: `git branch -D` would succeed
  const prev = process.env.WORCA_HOME;
  await freshStore(repo, { id: 'same03', base: 'a', datePrefix: '04-06-26', status: 'done', title: 'A',
    branch: { source: 'main', feature: 'worca-cc/a-feat' } });
  // B ran on A's branch (a chain after A, or a "Run branches" pick) and merged back into it.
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

// 07-3 C14 keeps a dropped branch's NAME in the record. A later run may reuse that name (typed, or Smart naming:
// uniqueBranch only suffixes while the old branch exists) and commit onto it: archiving the old run must not delete it.
const DROPPED = { reason: 'unchanged', at: '2026-12-04T00:00:00Z' };
function reusedBranchWithCommit(repo, name) {
  gitIn(repo, 'branch', name);
  gitIn(repo, 'checkout', '-q', name);
  gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'run B work');
  const sha = gitIn(repo, 'rev-parse', 'HEAD').stdout.trim();
  gitIn(repo, 'checkout', '-q', 'main');            // not checked out anywhere: `git branch -D` would succeed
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

test('archive of a workspace run: a member branch dropped as unchanged keeps a newer branch of the same name', async () => {
  const repoA = await freshRepo();
  const repoB = await freshRepo();
  const shaB = reusedBranchWithCommit(repoB, 'worca-cc/ws-drop');
  gitIn(repoA, 'branch', 'worca-cc/ws-drop');         // A's member changed: its own branch goes as before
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
          { name: 'at the very last moment', last: true, start: async () => other({ feature }), says: /kept worca-cc\/taken: run newer001 works on it too/ },
    ].map(({ name, start, says, last = false, planned: feature = 'worca-cc/taken' }) => ({ name, run: async () => {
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
      let looks = 0;   // the archive asks where the repository is for its own look at the branch, and then for git's
      if (last) undo.push(patchFs('realpath', (real) => async (p, ...a) => {
        if (String(p).endsWith('.git') && !existsSync(root) && ++looks === 2) { begun += 1; await start(repo); }
        return real(p, ...a);
      }));
      let report;
      try { report = await deletePipeline({ key, id: 'older001' }); } finally { undo.reverse().forEach((f) => f()); }
      assert.equal(begun, 1, 'precondition: the other run began in the middle of the archive');
      assert.deepEqual([(await listLocalBranches(repo)).includes(feature), report.branch], [!!says, says ? null : feature]);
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
  await writeFile(join(repo, '.git', 'refs', 'heads', `${feature}.lock`), '');   // another git at work on it, or one that was killed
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
  const feature = sanitizeBranchName(`${planned}-api`);   // as resolveMemberBranches names it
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
  /** Another run of the project, in the list or not, with this branch record. */
  const another = (branch, { projectKey = mine, archived = true } = {}) => {
    seedPipelineRow({ id: 'known002', projectKey, status: 'done', branch });
    if (archived) getDb().prepare("UPDATE pipelines SET archived_at = 'x' WHERE id = 'known002'").run();
  };
  const rows = [
    { name: 'the run was merged, and a person made the branch again', br: ({ old }) => ({ commit: old, baseSha: old }), kept: true },
    { name: 'a person went on with the branch', br: ({ below }) => ({ commit: below, tipSha: below }), kept: true },
    { name: 'the record says nothing of it', br: () => ({}), kept: true },
    { name: 'only a later check of the base saw it there', br: ({ tip }) => ({ baseCheck: { status: 'clean', headSha: tip }, startHead: tip }), kept: true },
    { name: 'a run of another project left one of that name there', br: () => ({}), also: ({ tip }) => another({ source: 'main', feature, commit: tip }, { projectKey: other }), kept: true },
    ...Object.entries({ tipSha: (tip) => ({ tipSha: tip }), commit: (tip) => ({ commit: tip }), baseSha: (tip) => ({ baseSha: tip }), 'an Apply of kept work': (tip) => ({ retainedApplied: { sha: tip } }), 'a push': (tip) => ({ published: { sha: tip } }) })
      .map(([name, br]) => ({ name: `the run left it there: ${name}`, br: ({ tip }) => br(tip) })),
    { name: 'an archived run of the project left it there', br: () => ({}), also: ({ tip }) => another({ source: 'main', feature, commit: tip }) },
    { name: 'an archived run committed onto it (run on the source branch)', br: () => ({}), also: ({ tip }) => another({ source: feature, feature: 'worca-cc/hidden', sameAsSource: true, mergeBack: { merged: true, sha: tip } }) },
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
      also?.({ repo, tip });
      const report = await deletePipeline({ ...(workspace ? { workspaceKey: 'wks-login-0000aaaa' } : { key: mine }), id: 'login001' });
      assert.deepEqual([at(`refs/heads/${feature}`), report.warnings.length], [kept ? tip : '', kept ? 1 : 0], JSON.stringify(report.warnings));
      if (kept) assert.match(report.warnings[0], /kept feature\/login: it has commits that are on no other branch, and no run is known to have left it there; delete it yourself/);
    } }))));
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
  /** Every run of the sequence has its row: only the sequence itself names the branch. */
  const started = (repo) => { const s = sequence(repo); for (const m of s.members) set('scheduled_runs', m.ticketId, { status: 'fired', pipeline_id: `run${m.position}` }); getDb().prepare("UPDATE run_sequence_members SET pipeline_id = 'run' || position").run(); return s; };
  /** A sequence that starts from main, the first run of which works on the branch; `cols`: how far that run is. No ticket waits. */
  const member = (repo, cols) => {
    const s = createRunSequence({ id: 'seq_0123456789ab', title: 'S', projectKey: 'proj-00000001', projectDir: repo, sourceBranch: 'main', members: [{ title: 'one', request: { featureBranch: feature } }, { title: 'two', request: {} }] });
    for (const m of s.members) set('scheduled_runs', m.ticketId, { status: 'failed' });
    for (const [k, v] of Object.entries(cols)) getDb().prepare(`UPDATE run_sequence_members SET ${k} = ? WHERE position = 1`).run(v);
  };
  const run = (status, branch) => seedPipelineRow({ id: 'early002', projectKey: 'proj-00000001', status, branch });
  const scheduled = /a scheduled run will use it/; const series = /a schedule starts its runs on it/; const open = /a run sequence that has not ended uses it/; const told = /run early002 was told to use it and is not set up yet/;
  const rows = [
    ['a scheduled run starts from it', (repo) => ticket(repo, { sourceBranch: feature }), scheduled],
    ['a scheduled run works on it', (repo) => ticket(repo, { featureBranch: feature }), scheduled],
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
