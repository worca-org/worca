import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { cpSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { deletePipeline, discardRetainedWorktrees, purgePipeline, restorePipeline } from '../src/core/pipeline-delete.mjs';
import { recordArtifact, listArtifacts, writeStoreMeta, readPipelineByKey, listAllPipelines } from '../src/core/artifacts.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { listLocalBranches, createWorktree } from '../src/core/worktree.mjs';
import { writeRunManifest, updateRunManifest } from '../src/core/run-manifest.mjs';
import { deleteWorkspace } from '../src/core/workspaces.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { checkRows } from './helpers/rows.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { claimForArchive } from '../src/core/runs/run-ownership.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withUnopenable } from './helpers/fs-gate.mjs';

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

const noteTip = (id, tip, more) => getDb().prepare("UPDATE pipelines SET branch = json_set(branch, '$.archiveBranch', json(?)) WHERE id = ?").run(JSON.stringify({ tip, ...more }), id);

test('archive keeps a branch another run in the list works on too or a waiting run will use, says which, and the last of them takes it', async () => {
  const prev = process.env.WORCA_HOME;
  const feature = 'worca-cc/two-runs';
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
      assert.ok(first.warnings.length === 1 && first.warnings[0].includes('shared02'), JSON.stringify(first.warnings));
      assert.deepEqual([first.branch, (await listLocalBranches(repo)).includes(feature)], [null, true]);
      assert.deepEqual((await deletePipeline({ ...scope, id: 'shared02' })).warnings, []);
      assert.ok(!(await listLocalBranches(repo)).includes(feature));
    } })));
    const NOW = '2026-06-01T00:00:00.000Z';
    const next = (request) => JSON.stringify({ prompt: 'x', ...request });
    const insert = (table, row) => getDb().prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
    const sequence = (row, request) => (repo, key) => {
      insert('run_sequences', { id: 'seq1', title: 'Stack', project_key: key, project_dir: repo, source_branch: 'main', created_at: NOW, updated_at: NOW, ...row });
      insert('run_sequence_members', { sequence_id: 'seq1', position: 0, title: 'Next', request: next(request) });
    };
    await checkRows([
      { name: 'a sequence that starts on it', waits: sequence({ source_branch: feature }), done: "UPDATE run_sequences SET canceled_at = 'x'" },
      { name: 'the next run of a sequence', waits: sequence({}, { sourceBranch: feature }), done: "UPDATE run_sequence_members SET skipped_at = 'x'" },
    ].map(({ name, waits, done }, i) => ({ name, run: async () => {
      const repo = await freshRepo();
      gitIn(repo, 'branch', feature);
      for (const [id, needed] of [[`waited${i}0`, true], [`waited${i}1`, false]]) {
        const { key } = await freshStore(repo, { id, base: 'waited', datePrefix: '23-12-26', status: 'done', branch: { source: 'main', feature } });
        waits(repo, key);
        if (!needed) getDb().exec(done);
        const { warnings } = await deletePipeline({ key, id });
        assert.deepEqual([warnings.length, (await listLocalBranches(repo)).includes(feature)], needed ? [1, true] : [0, false], JSON.stringify(warnings));
      }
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
    await assert.rejects(withUnopenable((name) => name === basename(pdir), archive), /EMFILE/);
    assert.deepEqual([await readFile(join(wt.worktreeDir, 'm.txt'), 'utf8'), await readFile(join(pdir, 'retained-work.patch'), 'utf8')], ['kept\n', 'the only copy\n']);
    assert.equal(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get('unopen01').archived_at, null, 'the run is not archived');
    assert.equal((await archive()).archived, true, 'and it can be once the disk answers');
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

const DROPPED = { reason: 'unchanged', at: '2026-12-04T00:00:00Z' };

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
    { name: 'a person went on with the branch', br: ({ below }) => ({ commit: below, tipSha: below }), kept: true, members: true },
    { name: 'the record says nothing of it', br: () => ({}), kept: true, members: true },
    { name: 'the run was cut short, and noted only where it began', br: ({ old }) => ({ baseSha: old, startHead: old }), kept: true },
    { name: 'a person committed while the run was paused, and the run went on', br: ({ tip }) => ({ tipSha: tip, commit: tip, movedOutside: 'yes' }), kept: true },
    { name: 'the same, and it was pushed since', br: ({ tip }) => ({ commit: tip, published: { sha: tip }, movedOutside: 'yes' }), members: true },
    { name: 'the run went on after it was cut short, to its end', br: ({ tip }) => ({ tipSha: tip, movedOutside: 'maybe' }) },
    { name: 'only a later check of the base saw it there', br: ({ tip }) => ({ baseCheck: { status: 'clean', headSha: tip }, startHead: tip }), kept: true },
    { name: 'a run of another project left one of that name there', br: () => ({}), also: ({ tip }) => another({ source: 'main', feature, commit: tip }, { projectKey: other }), kept: true },
    ...Object.entries({ tipSha: (tip) => ({ tipSha: tip }), commit: (tip) => ({ commit: tip }), baseSha: (tip) => ({ baseSha: tip }), 'an Apply of kept work': (tip) => ({ retainedApplied: { sha: tip } }), 'a push': (tip) => ({ published: { sha: tip } }) })
      .map(([name, br]) => ({ name: `the run left it there: ${name}`, br: ({ tip }) => br(tip) })),
    { name: 'an archived run of the project left it there', br: () => ({}), also: ({ tip }) => another({ source: 'main', feature, commit: tip }) },
    { name: 'an archived run committed onto it (run on the source branch)', br: () => ({}), also: ({ tip }) => another({ source: feature, feature: 'worca-cc/hidden', sameAsSource: true, mergeBack: { merged: true, sha: tip } }) },
    { name: 'an archived run on the source branch was refused its merge back, and a person merged it by hand', br: () => ({}), also: ({ tip }) => another({ source: feature, feature: 'worca-cc/hidden', sameAsSource: true, mergeBack: { merged: false, sha: tip } }), kept: true },
    { name: 'the same, but a person had committed while that run was paused', br: () => ({}), also: ({ tip }) => another({ source: feature, feature: 'worca-cc/hidden', sameAsSource: true, movedOutside: 'yes', mergeBack: { merged: true, sha: tip } }), kept: true },
    { name: 'it is on another branch too', br: () => ({}), also: ({ repo }) => gitIn(repo, 'branch', 'keeps-it', feature) },
    { name: 'it was pushed', br: () => ({}), also: ({ repo, tip }) => gitIn(repo, 'update-ref', `refs/remotes/origin/${feature}`, tip) },
  ];
  const template = await freshRepo();
  const head = () => gitIn(template, 'rev-parse', 'HEAD').stdout.trim();
  const old = head();
  gitIn(template, 'switch', '-q', '-c', feature); gitIn(template, 'commit', '-q', '--allow-empty', '-m', 'one');
  const below = head();
  gitIn(template, 'commit', '-q', '--allow-empty', '-m', 'two');
  const tip = head();
  gitIn(template, 'switch', '-q', 'main');
  try {
    await checkRows([false, true].flatMap((workspace) => rows.filter((r) => !workspace || r.members).map(({ name, br, also, kept = false }) => ({ name: `${workspace ? 'workspace' : 'project'}: ${name}`, run: async () => {
      const repo = tmpDir('worca-cc-del-copy-');
      cpSync(template, repo, { recursive: true });
      const at = (ref) => gitIn(repo, 'rev-parse', '--verify', '--quiet', ref).stdout.trim();
      const branch = { source: 'main', feature, worktreeRemoved: true, branchKept: true, ...br({ old, below, tip }) };
      const run = { id: 'login001', base: 'login', datePrefix: '23-12-26', status: 'done' };
      if (workspace) await freshWorkspaceStore({ wkey: 'wks-login-0000aaaa', ...run, members: [{ projectDir: repo, branch }] });
      else await freshStore(repo, { ...run, branch });
      await also?.({ repo, tip });
      const report = await deletePipeline({ ...(workspace ? { workspaceKey: 'wks-login-0000aaaa' } : { key: mine }), id: 'login001' });
      assert.deepEqual([at(`refs/heads/${feature}`), report.warnings.length], [kept ? tip : '', kept ? 1 : 0], JSON.stringify(report.warnings));
    } }))));
  } finally { if (prev === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prev; }
});

