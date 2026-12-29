import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, existsSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { sweepRunRoots } from '../src/core/worktree.mjs';
import { writeRunManifest } from '../src/core/run-manifest.mjs';
import { findPipelineRowById, listAllPipelines, runDirForRow, runRootSweepLookups } from '../src/core/artifacts.mjs';
import { archivePipeline, discardRetainedWorktrees, restorePipeline } from '../src/core/pipeline-delete.mjs';
import { pruneOldRuns } from '../src/core/run-retention.mjs';
import { checkRows } from './helpers/rows.mjs';
import { seedPipeline, seedPipelineRow } from './helpers/db-seed.mjs';
import { projectStorePath } from '../src/core/store.mjs';
import { NO_PROJECT_KEY } from '../src/shared/no-project.mjs';
import { getDb } from '../src/core/db.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = (p) => { const d = tmpDir(`worca-retain-${p}-`); dirs.push(d); return d; };
function folderRoot(id) {
  const root = join(worcaHome(), 'runs', id); const copyDir = join(root, 'repos', 'site-00000001');
  mkdirSync(copyDir, { recursive: true }); writeFileSync(join(copyDir, 'x.txt'), 'x\n');
  return { root, copyDir };
}

async function withRunsAway(fn) {
  const runs = join(worcaHome(), 'runs');
  renameSync(runs, `${runs}-away`);
  try { return await fn(); } finally { rmSync(runs, { recursive: true, force: true }); renameSync(`${runs}-away`, runs); }
}

function noProjectRun(id, { files = ['report.md'], manifest = {} } = {}) {
  seedPipelineRow({ id, projectKey: NO_PROJECT_KEY, title: id, baseName: 'np', datePrefix: '01-01-26', branch: { workMode: 'none' }, updatedAt: '2020-01-01T00:00:00.000Z', startedAt: '2020-01-01T00:00:00.000Z' });
  mkdirSync(join(projectStorePath(NO_PROJECT_KEY), 'pipelines', `01-01-26-np-${id}`), { recursive: true });
  const root = join(worcaHome(), 'runs', id); const work = join(root, 'work');
  mkdirSync(work, { recursive: true });
  for (const f of files) writeFileSync(join(work, f), 'x\n');
  return writeRunManifest(root, { pipelineId: id, workMode: 'none', ...manifest }).then(() => ({ id, key: NO_PROJECT_KEY, root, work }));
}

test('the daily clean-up archives no Folder run whose copy still holds work; once it is settled, or the copy is gone, it goes; a paused or a recent run stays', async () => {
  const pending = { state: 'pending', counts: { added: 1, modified: 0, deleted: 0 } };
  await checkRows([
    { name: 'changes that wait for Apply', changes: pending, kept: true },
    { name: 'changes that were never listed', kept: true },
    { name: 'applied', changes: { state: 'applied' }, kept: false },
    { name: 'the copy was removed by hand', changes: pending, gone: true, kept: false },
    { name: 'the run folders were moved away, or their disk is not there', changes: pending, away: true, kept: true },
  ].map(({ name, changes, gone, away, kept }) => ({ name, run: async () => {
    const { id } = await seedPipeline(tmp('old'), { status: 'done' });
    const { root, copyDir } = folderRoot(id);
    getDb().prepare('UPDATE pipelines SET branch = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify({ workMode: 'folder', copyDir, ...(changes ? { changes } : {}) }), '2020-01-01T00:00:00.000Z', id);
    if (gone) rmSync(copyDir, { recursive: true, force: true });
    const out = await (away ? withRunsAway : (fn) => fn())(() => pruneOldRuns({ days: 30 }));
    assert.deepEqual([out.archived.includes(id), existsSync(join(copyDir, 'x.txt'))], [!kept, kept]);
    assert.equal(out.skipped.some((x) => x.id === id), kept);
    if (!kept) assert.equal(existsSync(root), false);
    getDb().prepare("UPDATE pipelines SET archived_at = 'x' WHERE id = ?").run(id);
  } })));
  const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
  const ids = {};
  for (const [name, status, days] of [['paused', 'paused', 400], ['interrupted', 'interrupted', 400], ['recent', 'done', 29], ['old', 'done', 31], ['oldest', 'stopped', 400]]) {
    ids[name] = (await seedPipeline(tmp(name), { status })).id;
    getDb().prepare('UPDATE pipelines SET status = ?, updated_at = ? WHERE id = ?').run(status, daysAgo(days), ids[name]);
  }
  const { archived } = await pruneOldRuns({ days: 30 });
  assert.deepEqual(archived, [ids.oldest, ids.old], 'the oldest first, and none that can go on or is younger than the limit');
});

test('the files of a run without a project that are only in its own folder: the daily clean-up leaves the run alone, and the list says so', async () => {
  let n = 0;
  await checkRows([
    { name: 'the end of the run could not copy them', manifest: { retain: { reason: 'work_copy_failed', at: 'x', members: [] } }, kept: true },
    { name: 'the run stopped before it copied them', kept: true },
    { name: 'they were copied to where they are kept', manifest: { workHarvested: true }, kept: false },
    { name: 'it made none', files: ['.DS_Store', '.git'], kept: false },
    { name: 'all it made is a file whose name starts with a dot', files: ['.env'], kept: true },
  ].map(({ name, files, manifest, kept }) => ({ name, run: async () => {
    const { id, work } = await noProjectRun(`cafe000${++n}`, { files, manifest });
    assert.equal((await listAllPipelines({ withPr: false })).find((r) => r.id === id).unappliedCopy === true, kept);
    const out = await pruneOldRuns({ days: 30 });
    assert.deepEqual([out.archived.includes(id), out.skipped.some((x) => x.id === id), existsSync(work)], [!kept, kept, kept]);
    getDb().prepare("UPDATE pipelines SET archived_at = 'x' WHERE id = ?").run(id);
  } })));
  const { id } = await noProjectRun('cafe0008');
  getDb().prepare("UPDATE pipelines SET status = 'running' WHERE id = ?").run(id);
  assert.equal((await listAllPipelines({ withPr: false })).find((r) => r.id === id).unappliedCopy, undefined, 'a run at work has them there anyway');
});

test('files that were out of sight when their run was archived, and came back: the next start keeps them, and Restore brings the run back to them', async () => {
  const proj = tmp('back');
  const folderRun = async () => {
    const { id, key } = await seedPipeline(proj, { status: 'done' });
    const { root, copyDir } = folderRoot(id);
    getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify({ workMode: 'folder', copyDir, realDir: proj, changes: { state: 'pending', counts: { added: 1 } } }), id);
    return { id, key, root, work: copyDir };
  };
  const sweep = () => sweepRunRoots({ worcaHome: worcaHome(), ...runRootSweepLookups(), log: () => {} });
  await checkRows([
    ['a Folder run', folderRun, async (_id, work) => join(work, 'x.txt')],
    ['a run without a project: its files go where they are kept, as at the end of a run', () => noProjectRun('cafe000a'), async (id) => join(await runDirForRow(findPipelineRowById(id)), 'work', 'report.md')],
  ].map(([name, seed, at]) => ({ name, run: async () => {
    const { id, key, root, work } = await seed();
    assert.equal((await withRunsAway(() => archivePipeline({ key, id }))).archived, true);
    const swept = await sweep();
    assert.deepEqual([swept.keep.includes(root), readdirSync(work).length], [true, 1]);
    assert.ok(swept.warnings.some((w) => w.includes(work)), JSON.stringify(swept.warnings));
    assert.equal((await restorePipeline({ key, id })).ok, true);
    await sweep();
    assert.equal(existsSync(await at(id, work)), true, 'the restored run has them');
    assert.equal((await archivePipeline({ key, id })).archived, true, 'and this time the person could be asked');
    assert.equal(existsSync(root), false);
    assert.equal(JSON.parse(findPipelineRowById(id).branch).unseenAtArchive, name === 'a Folder run' ? undefined : true, 'nothing says any more that a copy is out of sight');
  } })));
});

test('Archive of a pending folder run discards the copy and marks it discarded, never touching the folder; discard-worktree leaves it alone', async () => {
  const proj = tmp('arch'); writeFileSync(join(proj, 'mine.txt'), 'mine\n');
  const { id, key } = await seedPipeline(proj, { status: 'done' });
  const { root, copyDir } = folderRoot(id);
  getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify({ workMode: 'folder', runRootMode: 'detached', copyDir, realDir: proj,
    changes: { state: 'pending', counts: { added: 1, modified: 0, deleted: 0 } } }), id);
  await writeRunManifest(root, { pipelineId: id, workMode: 'folder', members: [{ projectKey: key, copyDir }], retain: { reason: 'folder-apply', members: [{ projectKey: key, copyDir, reason: 'folder-apply' }] } });
  assert.equal((await discardRetainedWorktrees({ key, id })).discarded, false);
  assert.ok(existsSync(copyDir), 'discard-worktree never snapshots or removes a folder copy');
  assert.equal((await archivePipeline({ key, id })).archived, true);
  assert.equal(existsSync(root), false);
  assert.equal(JSON.parse(getDb().prepare('SELECT branch FROM pipelines WHERE id = ?').get(id).branch).changes.state, 'discarded');
  assert.ok(existsSync(join(proj, 'mine.txt')));
});

