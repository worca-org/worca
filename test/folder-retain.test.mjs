import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, renameSync, rmSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { sweepRunRoots, withUncommittedWork } from '../src/core/worktree.mjs';
import { writeRunManifest, liveRetainMembers } from '../src/core/run-manifest.mjs';
import { findPipelineRowById, folderApplyRetainFor, listAllPipelines, runDirForRow, runRootSweepLookups } from '../src/core/artifacts.mjs';
import { archivePipeline, discardRetainedWorktrees, purgePipeline, restorePipeline } from '../src/core/pipeline-delete.mjs';
import { withRunLock } from '../src/core/checkout.mjs';
import { cameBackFor, checkoutRecordsFor, retainedWorkFor, unharvestedWorkFor } from '../src/core/runs/run-state.mjs';
import { releaseFolderCopy } from '../src/core/folder-apply.mjs';
import { releaseFolderMember } from '../src/core/folder-members.mjs';
import { claimForArchive } from '../src/core/runs/run-ownership.mjs';
import { pruneOldRuns } from '../src/core/run-retention.mjs';
import { checkRows } from './helpers/rows.mjs';
import { seedPipeline, seedPipelineRow } from './helpers/db-seed.mjs';
import { projectStorePath } from '../src/core/store.mjs';
import { NO_PROJECT_KEY } from '../src/shared/no-project.mjs';
import { getDb } from '../src/core/db.mjs';
import { worcaHome } from '../src/core/projects.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { withDiskError, withUnopenable } from './helpers/fs-gate.mjs';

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

test('liveRetainMembers honours worktreeDir and copyDir', () => {
  const { copyDir } = folderRoot('aaaa0001');
  assert.equal(liveRetainMembers({ members: [{ copyDir }] }).length, 1);
  assert.equal(liveRetainMembers({ members: [{ worktreeDir: copyDir }] }).length, 1);
  assert.equal(liveRetainMembers({ members: [{ copyDir: join(copyDir, 'gone') }] }).length, 0);
  assert.deepEqual(liveRetainMembers(null), []);
});

test('the boot sweep keeps a folder-apply root while its copy exists and reclaims it once the copy is gone', async () => {
  const { root, copyDir } = folderRoot('aaaa0002');
  await writeRunManifest(root, { pipelineId: 'aaaa0002', runRootMode: 'detached', workMode: 'folder', members: [{ projectKey: 'site-00000001', copyDir, workMode: 'folder' }],
    retain: { reason: 'folder-apply', at: 'now', members: [{ projectKey: 'site-00000001', copyDir, reason: 'folder-apply' }] } });
  const lookups = { statusOf: () => 'done', membersOf: async () => [], pipelineDirOf: async () => null, retainOf: async () => null, log: () => {} };
  assert.deepEqual((await sweepRunRoots({ worcaHome: worcaHome(), ...lookups })).keep, [root]);
  rmSync(copyDir, { recursive: true, force: true });
  assert.deepEqual((await sweepRunRoots({ worcaHome: worcaHome(), ...lookups })).removed, [root]);
});

const RELEASES = [
  { name: 'the copy of a project run is released', release: (id, dir) => releaseFolderCopy(id, dir).then((r) => r.removed) },
  { name: 'the last copy of a workspace run is released', release: (id, dir) => releaseFolderMember({ worcaHome: worcaHome(), pipelineId: id, pipelineDir: dir, memberKey: 'site-00000001' }).then((r) => r.runRootRemoved) },
];

test('a copy released after its run folder is gone leaves the run.json that was saved for the run as it is', async () => {
  await checkRows(RELEASES.map(({ name, release }) => ({ name, run: async () => {
    const { id, dir } = await seedPipeline(tmp('ledger'), { status: 'done' });
    const saved = JSON.stringify({ pipelineId: id, members: [{ projectKey: 'site-00000001' }], injectedPaths: ['a'] });
    writeFileSync(join(dir, 'run.json'), saved);
    await release(id, dir);
    assert.equal(readFileSync(join(dir, 'run.json'), 'utf8'), saved);
    assert.equal(existsSync(join(worcaHome(), 'runs', id)), false);
  } })));
});

test('a file at the run root that the end of the run could not copy out does not go with the root later: the root stays until it is copied', async () => {
  await checkRows(RELEASES.map(({ name, release }) => ({ name, run: async () => {
    const { id, dir, key } = await seedPipeline(tmp('stray'), { status: 'done' });
    const { root, copyDir } = folderRoot(id);
    await writeRunManifest(root, { pipelineId: id, members: [{ projectKey: key, copyDir }] });
    const note = join(root, 'oops-notes.md');
    writeFileSync(note, 'valuable\n');
    assert.equal(await withUnopenable((n) => n === 'oops-notes.md', () => release(id, dir), { call: 'open' }), false);
    assert.equal(readFileSync(note, 'utf8'), 'valuable\n');
    await sweepRunRoots({ worcaHome: worcaHome(), ...runRootSweepLookups(), log: () => {} });
    assert.deepEqual([existsSync(root), readFileSync(join(dir, 'stray', 'oops-notes.md'), 'utf8')], [false, 'valuable\n']);
  } })));
});

test('a copy whose changes were never listed is retained too, on a project row and on a workspace row; a read-only scan\'s is not', () => {
  const { copyDir } = folderRoot('aaaa0003');
  const single = (br) => ({ project_key: 'site-00000001', branch: JSON.stringify({ workMode: 'folder', copyDir, ...br }) });
  const workspace = (br, workflow) => ({ target: 'workspace', project_key: 'site-00000001', branch: null, stepper: JSON.stringify({ template: { id: workflow } }),
    workspace_meta: JSON.stringify({ projects: [{ projectKey: 'site-00000001', workMode: 'folder' }], branches: { 'site-00000001': { copyDir, ...br } } }) });
  const kept = { reason: 'folder-apply', members: [{ projectKey: 'site-00000001', copyDir }] };
  assert.deepEqual(folderApplyRetainFor(single({})), kept);
  assert.deepEqual(folderApplyRetainFor(workspace({}, 'wf_default')), kept);
  for (const state of ['applied', 'discarded']) {
    assert.equal(folderApplyRetainFor(single({ changes: { state } })), null, state);
    assert.equal(folderApplyRetainFor(workspace({ changes: { state } }, 'wf_default')), null, state);
  }
  for (const scan of ['wf_workspace_scan', 'wf_workspace_resynth']) assert.equal(folderApplyRetainFor(workspace({}, scan)), null, scan);
});

test('the history lists say which runs hold Folder changes nobody applied; a scan and a run without its copy do not', async () => {
  const proj = tmp('listed');
  const want = {};
  let key;
  for (const [name, says, { state = null, gone = false, workflow = null } = {}] of [
    ['pending', true, { state: 'pending' }], ['never listed', true], ['applied', false, { state: 'applied' }], ['discarded', false, { state: 'discarded' }],
    ['its copy is gone', false, { state: 'pending', gone: true }], ['a workspace run', true, { workflow: 'wf_default' }], ['a workspace scan', false, { workflow: 'wf_workspace_scan' }],
  ]) {
    const seeded = await seedPipeline(proj, { status: 'done', title: name });
    key = seeded.key;
    const { copyDir } = folderRoot(seeded.id);
    if (gone) rmSync(copyDir, { recursive: true, force: true });
    const br = { workMode: 'folder', copyDir, realDir: proj, ...(state ? { changes: { state, counts: { added: 1 } } } : {}) };
    if (workflow) {
      getDb().prepare("UPDATE pipelines SET target = 'workspace', workspace_meta = ?, stepper = ? WHERE id = ?").run(JSON.stringify({
        projects: [{ projectKey: key, projectDir: proj, workMode: 'folder' }], branches: { [key]: br } }), JSON.stringify({ template: { id: workflow } }), seeded.id);
    } else getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify(br), seeded.id);
    want[name] = says || undefined;
  }
  const said = (rows) => Object.fromEntries(rows.filter((r) => r.title in want).map((r) => [r.title, r.unappliedCopy]));
  assert.deepEqual(said(await listAllPipelines({ withPr: false })), want);
  for (const { id, title } of (await listAllPipelines({ withPr: false })).filter((r) => r.title in want)) assert.ok(claimForArchive(id), title);
  assert.deepEqual(said(await listAllPipelines({ withPr: false, archived: true })), want);
});

test('the daily clean-up archives no Folder run whose copy still holds work; once it is settled, or the copy is gone, it goes', async () => {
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
    if (kept) assert.deepEqual(out.skipped.filter((x) => x.id === id), [{ id, reason: away ? 'its copy with changes nobody applied cannot be found now' : 'its Folder changes are neither applied nor discarded' }]);
    else assert.equal(existsSync(root), false);
    getDb().prepare("UPDATE pipelines SET archived_at = 'x' WHERE id = ?").run(id);
  } })));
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
    assert.deepEqual([out.archived.includes(id), out.skipped.filter((x) => x.id === id), existsSync(work)],
      [!kept, kept ? [{ id, reason: 'its files are only in the run\'s own folder' }] : [], kept]);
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
    const events = () => getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ?').all(id).map((e) => e.text).filter((t) => /copy|changes/.test(t));
    assert.equal((await withRunsAway(() => archivePipeline({ key, id }))).archived, true);
    assert.deepEqual(events(), name === 'a Folder run' ? [`Left in place by the archive: kept the list of its changes: ${work} cannot be found now; if it comes back, restore the run to apply or discard them.`] : [], 'nobody deleted a copy');
    const swept = await sweep();
    assert.deepEqual([swept.keep.includes(root), readdirSync(work).length], [true, 1]);
    assert.ok(swept.warnings.some((w) => w.includes(work) && /restore the run/.test(w)), JSON.stringify(swept.warnings));
    assert.equal((await restorePipeline({ key, id })).ok, true);
    await sweep();
    assert.equal(existsSync(await at(id, work)), true, 'the restored run has them');
    assert.equal((await archivePipeline({ key, id })).archived, true, 'and this time the person could be asked');
    assert.equal(existsSync(root), false);
    assert.equal(JSON.parse(findPipelineRowById(id).branch).unseenAtArchive, name === 'a Folder run' ? undefined : true, 'nothing says any more that a copy is out of sight');
  } })));
});

test('what came back after its run was archived: the next start says what a person can really do about it', async () => {
  const byHand = 'copy what you need out of there, then restore the run and archive it again';
  const pending = { state: 'pending', counts: { added: 1 } };
  const folderRun = (status, changes) => async () => {
    const { id, key } = await seedPipeline(tmp('way'), { status });
    getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify({ workMode: 'folder', copyDir: folderRoot(id).copyDir, ...(changes ? { changes } : {}) }), id);
    return { id, key };
  };
  const noProject = (id, status) => async () => {
    const r = await noProjectRun(id);
    getDb().prepare('UPDATE pipelines SET status = ? WHERE id = ?').run(status, id);
    return r;
  };
  await checkRows([
    ['a Folder run that ended', folderRun('done', pending), 'restore the run, then apply or discard its changes'],
    ['a Folder run that was paused: Apply needs one that has ended', folderRun('interrupted', pending), byHand],
    ['a Folder run whose changes were never listed: there is nothing to apply', folderRun('done'), byHand],
    ['a run without a project that ended', noProject('cafe0011', 'done'), 'restore the run: the next start of Worca moves its files to where they are kept'],
    ['a run without a project that could still resume', noProject('cafe0012', 'interrupted'), byHand],
  ].map(([name, seed, wayOut]) => ({ name, run: async () => {
    const { id, key } = await seed();
    await withRunsAway(() => archivePipeline({ key, id }));
    const { warnings } = await sweepRunRoots({ worcaHome: worcaHome(), ...runRootSweepLookups(), log: () => {} });
    assert.ok(warnings.some((w) => w.includes(id) && w.endsWith(`; ${wayOut}`)), JSON.stringify(warnings));
  } })));
});

test('files that Archive could see when it took the run go at the next start: the person was asked about them', async () => {
  await checkRows([['a Folder run', async () => {
    const { id } = await seedPipeline(tmp('asked'), { status: 'done' });
    const { root, copyDir } = folderRoot(id);
    getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify({ workMode: 'folder', copyDir, changes: { state: 'pending' } }), id);
    return { id, root };
  }], ['a run without a project', () => noProjectRun('cafe0010')]].map(([name, seed]) => ({ name, run: async () => {
    const { id, root } = await seed();
    assert.ok(claimForArchive(id));
    assert.ok((await sweepRunRoots({ worcaHome: worcaHome(), ...runRootSweepLookups(), log: () => {} })).removed.includes(root));
  } })));
});

test('the daily clean-up waits for the run lock, and then looks at the run again: one that somebody used meanwhile stays', async () => {
  const seed = async () => {
    const { id, dir } = await seedPipeline(tmp('old'), { status: 'done' });
    getDb().prepare('UPDATE pipelines SET updated_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', id);
    return { id, dir };
  };
  const archivedAt = (id) => getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get(id).archived_at;
  await checkRows([
    { name: 'nobody changed it', kept: false },
    { name: 'it was worked on while the clean-up waited', change: "updated_at = '2999-01-01T00:00:00.000Z'", kept: true },
    { name: 'it was archived meanwhile', change: "archived_at = 'by hand'", kept: true },
  ].map(({ name, change, kept }) => ({ name, run: async () => {
    const { id, dir } = await seed();
    let sweep;
    await withRunLock(id, async () => {
      sweep = pruneOldRuns({ days: 30 });
      await Promise.race([sweep, new Promise((r) => setTimeout(r, 200))]);
      assert.deepEqual([archivedAt(id), existsSync(dir)], [null, true], 'nothing before its turn');
      if (change) getDb().prepare(`UPDATE pipelines SET ${change} WHERE id = ?`).run(id);
    });
    const out = await sweep;
    assert.deepEqual([out.archived.includes(id), out.skipped.some((s) => s.id === id), existsSync(dir)], [!kept, false, kept]);
    getDb().prepare("UPDATE pipelines SET archived_at = 'x' WHERE id = ?").run(id);
  } })));
});

test('Archive names a copy it deletes whose changes were never listed: on a project run and on a workspace run', async () => {
  const proj = tmp('never'); writeFileSync(join(proj, 'mine.txt'), 'mine\n');
  const text = `Deleted the run's copy with changes that were never listed (archived) by ada@example.com; \`${proj}\` was not touched.`;
  const lines = (id) => getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ?').all(id).map((e) => e.text).filter((t) => /copy|changes/.test(t));
  await checkRows([
    { name: 'a project run', copy: true, want: [text] },
    { name: 'a project run whose copy is gone', copy: false, want: [] },
    { name: 'a workspace run', copy: true, workspace: true, want: [text] },
  ].map(({ name, copy, workspace, want }) => ({ name, run: async () => {
    const { id, key } = await seedPipeline(proj, { status: 'done' });
    const { root, copyDir } = folderRoot(id);
    if (!copy) rmSync(copyDir, { recursive: true, force: true });
    if (workspace) {
      getDb().prepare("UPDATE pipelines SET target = 'workspace', workspace_key = 'wks-never-0000aaaa', workspace_meta = ? WHERE id = ?").run(JSON.stringify({
        projects: [{ projectKey: key, projectDir: proj, workMode: 'folder' }], branches: { [key]: { copyDir, realDir: proj } } }), id);
    } else getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify({ workMode: 'folder', copyDir, realDir: proj }), id);
    assert.equal((await archivePipeline({ ...(workspace ? { workspaceKey: 'wks-never-0000aaaa' } : { key }), id, by: 'ada@example.com' })).archived, true);
    assert.deepEqual([existsSync(root), existsSync(join(proj, 'mine.txt')), lines(id)], [false, true, want]);
  } })));
});

test('POSIX: Archive does not say a copy is deleted when it could not all be', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const proj = tmp('stuck');
  const lines = (id) => getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ?').all(id).map((e) => e.text).filter((t) => /copy|changes/.test(t));
  await checkRows([
    { name: 'never listed', want: `Could not delete all of the run's copy with changes that were never listed (archived) by ada@example.com; \`${proj}\` was not touched.` },
    { name: 'pending', changes: { state: 'pending' }, want: `Discarded the run's changes (archived) by ada@example.com; \`${proj}\` was not touched. Its copy could not all be deleted.` },
  ].map(({ name, changes, want }) => ({ name, run: async () => {
    const { id, key } = await seedPipeline(proj, { status: 'done' });
    const { copyDir } = folderRoot(id);
    getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify({ workMode: 'folder', copyDir, realDir: proj, ...(changes ? { changes } : {}) }), id);
    const shut = join(copyDir, 'shut'); mkdirSync(shut); writeFileSync(join(shut, 'x.txt'), 'x\n'); chmodSync(shut, 0o500);
    try {
      const out = await archivePipeline({ key, id, by: 'ada@example.com' });
      assert.deepEqual([out.warnings.some((w) => w.startsWith('run-root: ')), existsSync(join(shut, 'x.txt')), lines(id)], [true, true, [want]]);
    } finally { chmodSync(shut, 0o700); }
  } })));
});

test('a disk that errors for a moment does not say that the only copy of some work is gone', async () => {
  const { copyDir } = folderRoot('aaaa0009');
  const { id, work } = await noProjectRun('beef0001');
  const row = (branch) => ({ project_key: 'site-00000001', branch: JSON.stringify(branch) });
  await checkRows([
    ['a folder run\'s copy', copyDir, () => folderApplyRetainFor(row({ workMode: 'folder', copyDir }))],
    ['a checkout whose commit failed', copyDir, () => retainedWorkFor(row({ worktreeDir: copyDir, commitFailed: { step: 'commit' } }))],
    ['a checkout of a person\'s', copyDir, () => checkoutRecordsFor(row({ worktreeDir: copyDir, checkout: { at: 'x' } }))],
    ['a checkout that was out of sight when its run was archived', copyDir, () => cameBackFor({ ...row({ worktreeDir: copyDir, unseenAtArchive: true }), archived_at: 'x' })],
    ['a checkout with files nobody committed', copyDir, async () => (await withUncommittedWork([copyDir]))[0]],
    ['what run.json says is kept', copyDir, () => liveRetainMembers({ members: [{ copyDir }] })[0]],
    ['the files of a run without a project', work, () => unharvestedWorkFor(findPipelineRowById(id))],
  ].map(([name, dir, kept]) => ({ name, run: async () => {
    assert.ok(await kept(), 'the disk answers');
    assert.ok(await withDiskError((p) => p === dir, async () => kept()));
  } })));
});

test('the DB fallback: a pending folder row with a live copy is retained; a settled one or a gone copy is not', async () => {
  const proj = tmp('proj');
  const { id } = await seedPipeline(proj, { status: 'done', branch: { workMode: 'folder', runRootMode: 'detached', copyDir: proj, changes: { state: 'pending', counts: { added: 1, modified: 0, deleted: 0 } } } });
  const row = () => getDb().prepare('SELECT * FROM pipelines WHERE id = ?').get(id);
  assert.deepEqual(folderApplyRetainFor(row()), { reason: 'folder-apply', members: [{ projectKey: row().project_key, copyDir: proj }] });
  assert.equal(runRootSweepLookups().retainOf(id)?.reason, 'folder-apply', 'the boot sweep\'s DB fallback is wired');
  const setBranch = (b) => getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify(b), id);
  setBranch({ workMode: 'folder', copyDir: join(proj, 'gone'), changes: { state: 'pending', counts: { added: 1, modified: 0, deleted: 0 } } });
  assert.equal(folderApplyRetainFor(row()), null, 'a copy removed by hand self-clears');
  setBranch({ workMode: 'folder', copyDir: proj, changes: { state: 'applied' } });
  assert.equal(folderApplyRetainFor(row()), null);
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
  assert.equal((await archivePipeline({ key, id, by: 'ada@example.com' })).archived, true);
  assert.equal(existsSync(root), false);
  assert.equal(JSON.parse(getDb().prepare('SELECT branch FROM pipelines WHERE id = ?').get(id).branch).changes.state, 'discarded');
  assert.ok(existsSync(join(proj, 'mine.txt')));
  const events = getDb().prepare('SELECT text, actor FROM pipeline_events WHERE pipeline_id = ?').all(id).map((e) => ({ ...e }));
  assert.deepEqual(events.filter((e) => e.text.startsWith('Discarded')),
    [{ text: `Discarded the run's changes (archived) by ada@example.com; \`${proj}\` was not touched.`, actor: 'ada@example.com' }]);
});

test('Archive of an applied folder run keeps its state applied', async () => {
  const proj = tmp('applied');
  const { id, key } = await seedPipeline(proj, { status: 'done', branch: { workMode: 'folder', runRootMode: 'detached', copyDir: join(proj, 'gone'), realDir: proj,
    changes: { state: 'applied', counts: { added: 1, modified: 0, deleted: 0 }, appliedAt: '2026-10-18T00:00:00.000Z' } } });
  assert.equal((await archivePipeline({ key, id })).archived, true);
  assert.equal(JSON.parse(getDb().prepare('SELECT branch FROM pipelines WHERE id = ?').get(id).branch).changes.state, 'applied');
});

test('files of a run without a project count as the only copy when run.json is gone or cannot be read, and when their folder cannot be listed', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  let n = 0;
  await checkRows([
    ['run.json is gone', ({ root }) => rmSync(join(root, 'run.json'))],
    ['run.json is no regular file', ({ root }) => { rmSync(join(root, 'run.json')); mkdirSync(join(root, 'run.json')); }],
    ['the folder cannot be listed', ({ work }) => chmodSync(work, 0o000)],
  ].map(([name, spoil]) => ({ name, run: async () => {
    const f = await noProjectRun(`cafe002${++n}`);
    spoil(f);
    try {
      const out = await pruneOldRuns({ days: 30 });
      assert.deepEqual(out.skipped.filter((x) => x.id === f.id), [{ id: f.id, reason: 'its files are only in the run\'s own folder' }]);
      assert.equal(out.archived.includes(f.id), false);
    } finally { chmodSync(f.work, 0o755); }
    assert.equal(existsSync(join(f.work, 'report.md')), true);
    getDb().prepare("UPDATE pipelines SET archived_at = 'x' WHERE id = ?").run(f.id);
  } })));
});

test('Delete of an archived run whose copy came back goes on the word of the person: the copy goes, and the record says that its changes were discarded', async () => {
  const { id, key } = await seedPipeline(tmp('back-del'), { status: 'done' });
  const { root, copyDir } = folderRoot(id);
  getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify({ workMode: 'folder', copyDir, realDir: '/theirs', changes: { state: 'pending' } }), id);
  await withRunsAway(() => archivePipeline({ key, id }));
  assert.equal(JSON.parse(findPipelineRowById(id).branch).changes.state, 'pending', 'precondition: out of sight, so not settled');
  const kept = await runDirForRow(findPipelineRowById(id));
  assert.equal(existsSync(kept), true, 'precondition: what Apply needs is kept for its return');
  const again = await archivePipeline({ key, id });
  assert.deepEqual([again.archived, again.warnings, existsSync(root), existsSync(kept)], [true, [], false, false], 'the copy goes, and the list of its changes with it');
  assert.equal(JSON.parse(findPipelineRowById(id).branch).changes.state, 'discarded');
  assert.ok(getDb().prepare('SELECT text FROM pipeline_events WHERE pipeline_id = ?').all(id).some((e) => /Discarded the run's changes/.test(e.text)));
});

test('Delete while the copy is still away keeps nothing for its return', async () => {
  const { id, key } = await seedPipeline(tmp('away-del'), { status: 'done' });
  const { copyDir } = folderRoot(id);
  getDb().prepare('UPDATE pipelines SET branch = ? WHERE id = ?').run(JSON.stringify({ workMode: 'folder', copyDir, realDir: '/theirs', changes: { state: 'pending' } }), id);
  await withRunsAway(async () => {
    await archivePipeline({ key, id });
    const kept = await runDirForRow(findPipelineRowById(id));
    assert.equal(existsSync(kept), true, 'Archive keeps the list of its changes');
    assert.equal((await purgePipeline({ key, id })).deleted, true);
    assert.equal(existsSync(kept), false);
  });
});
