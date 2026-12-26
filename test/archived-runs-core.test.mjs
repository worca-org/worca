import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { listAllPipelines, readPipelineByKey } from '../src/core/artifacts.mjs';
import { archivePipeline, restorePipeline } from '../src/core/pipeline-delete.mjs';
import { predecessorState } from '../src/core/scheduler.mjs';
import { projectKey, NO_PROJECT_KEY } from '../src/core/store.mjs';
import { addProject, removeProject, runOnboarded } from '../src/core/projects.mjs';
import { createWorkspace, deleteWorkspace } from '../src/core/workspaces.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { RESPELLED, respelledTmpDir, tmpDir } from './helpers/tmp.mjs';

let home, prevHome, projectDir, key;

before(async () => {
  home = tmpDir('worca-cc-archived-core-');
  prevHome = process.env.WORCA_HOME; process.env.WORCA_HOME = home;
  _resetForTests();
  projectDir = tmpDir('worca-cc-archived-proj-');
  key = projectKey(projectDir);
  await addProject({ name: 'archived-proj', path: projectDir });
});
after(async () => {
  _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rm(home, { recursive: true, force: true });
  await rm(projectDir, { recursive: true, force: true });
});

test('listAllPipelines: the default lists active rows only, { archived: true } lists only archived ones', async () => {
  const kept = await seedPipeline(projectDir, { title: 'kept', status: 'done' });
  const gone = await seedPipeline(projectDir, { title: 'archived one', status: 'done' });
  await archivePipeline({ projectDir, id: gone.id });

  const active = await listAllPipelines();
  assert.ok(active.some((r) => r.id === kept.id), 'the active row is listed');
  assert.ok(!active.some((r) => r.id === gone.id), 'the archived row is not');

  const archived = await listAllPipelines({ archived: true, lite: true });
  assert.deepEqual(archived.map((r) => r.id), [gone.id], 'exactly the archived rows, newest first');
  assert.equal(archived[0].archived, true, 'archived rows are flagged for the Runs list');
  assert.ok(archived[0].archivedAt, 'the archive stamp rides along');
});

test('restorePipeline mirrors archivePipeline: null for unknown, idempotent alreadyActive, RUNNING guard', async () => {
  assert.equal(await restorePipeline({ projectDir, id: 'nope' }), null, 'unknown id -> null (the route 404s it)');

  const active = await seedPipeline(projectDir, { title: 'never archived', status: 'done' });
  assert.deepEqual(await restorePipeline({ projectDir, id: active.id }),
    { ok: true, id: active.id, alreadyActive: true, warnings: [] },
    'a finished, never-archived row is already active (idempotent shape)');

  const stamped = await seedPipeline(projectDir, { title: 'running stamp', status: 'running' });
  getDb().prepare('UPDATE pipelines SET archived_at = ? WHERE id = ?').run(new Date().toISOString(), stamped.id);
  await assert.rejects(
    () => restorePipeline({ projectDir, id: stamped.id }),
    (e) => e.code === 'RUNNING',
  );
});

test('restorePipeline: archive then restore clears archived_at; a second restore is alreadyActive', async () => {
  const { id } = await seedPipeline(projectDir, { title: 'round trip', status: 'done' });
  await archivePipeline({ projectDir, id });
  assert.ok(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get(id).archived_at,
    'the archive stamped the row first');

  const report = await restorePipeline({ projectDir, id });
  assert.deepEqual(report, { ok: true, id, restored: true, warnings: [] });
  assert.equal(getDb().prepare('SELECT archived_at FROM pipelines WHERE id = ?').get(id).archived_at, null,
    'the stamp is cleared: every archived_at IS NULL read sees the row again');

  assert.deepEqual(await restorePipeline({ projectDir, id }),
    { ok: true, id, alreadyActive: true, warnings: [] }, 'restoring an active row is a no-op');
});

test('readPipelineByKey: archivedAt rides the detail state; resumable dies with the run dir', async () => {
  const { id } = await seedPipeline(projectDir, {
    title: 'paused then archived', status: 'paused', resumePoint: { pauseReason: 'cost_pipeline' },
  });
  await archivePipeline({ projectDir, id });

  const st = (await readPipelineByKey(key, id)).state;
  assert.ok(st.archivedAt, 'the archive stamp reaches the detail payload');
  assert.equal(st.resumable, false, 'an archived run has no run dir to resume from');

  assert.deepEqual(await restorePipeline({ projectDir, id }),
    { ok: true, id, restored: true, wasPaused: true, warnings: [] }, 'the report says it came back unparked');
  const restored = (await readPipelineByKey(key, id)).state;
  assert.equal(restored.archivedAt, null, 'restored: the stamp is cleared');
  assert.equal(restored.resumable, false, 'the run dir was reclaimed: a restored run is not resumable');
  const row = getDb().prepare('SELECT status, resume_point FROM pipelines WHERE id = ?').get(id);
  assert.equal(row.status, 'interrupted', 'a paused row is unparked');
  assert.equal(row.resume_point, null, 'the dead resume point is dropped');

  const intact = await seedPipeline(projectDir, { title: 'intact', status: 'paused', resumePoint: {} });
  const live = (await readPipelineByKey(key, intact.id)).state;
  assert.equal(live.resumable, true);
  assert.equal(live.archivedAt, null);
  await rm(intact.dir, { recursive: true, force: true });
  const vanished = (await readPipelineByKey(key, intact.id)).state;
  assert.equal(vanished.resumable, false, 'no run dir, no resume — archive or not');
});

test('the chain gate: an archived predecessor is gone ("was archived"), a restored one is ok again', async () => {
  const { id } = await seedPipeline(projectDir, { title: 'chain predecessor', status: 'done' });
  assert.equal(predecessorState({ kind: 'pipeline', id }, { now: Date.now() }).state, 'ok',
    'a plain done row opens the gate');

  await archivePipeline({ projectDir, id });
  const gone = predecessorState({ kind: 'pipeline', id }, { now: Date.now() });
  assert.equal(gone.state, 'gone', 'archive strands its dependents (spec D9)');
  assert.equal(gone.reason, 'was archived');

  await restorePipeline({ projectDir, id });
  assert.equal(predecessorState({ kind: 'pipeline', id }, { now: Date.now() }).state, 'ok',
    'restore un-strands them: the gate is open again');
});

test('an interrupted run whose project was removed is not resumable, in History and in the detail', async () => {
  const gone = tmpDir('worca-cc-gone-proj-');
  try {
    await addProject({ name: 'calculator', path: gone });
    const { id } = await seedPipeline(gone, { title: 'stuck', status: 'interrupted', resumePoint: { version: 2 } });
    const listed = async () => (await listAllPipelines()).find((r) => r.id === id).resumable;
    assert.equal(await listed(), true, 'project onboarded: resumable');
    assert.equal((await readPipelineByKey(projectKey(gone), id)).state.resumable, true);
    await removeProject('calculator', { pruneWaitMs: 0 });
    assert.equal(await listed(), false, 'project gone: Archive / Delete take it');
    assert.equal((await readPipelineByKey(projectKey(gone), id)).state.resumable, false, 'the detail hides Resume');
  } finally { await rm(gone, { recursive: true, force: true }); }
});

test('runOnboarded: a run without a project always is; a workspace run needs its workspace and every member still in it', async () => {
  assert.equal(runOnboarded({ id: 'x', project_key: NO_PROJECT_KEY }), true, 'its own work folder, never misclassified');
  assert.equal(runOnboarded({ id: 'x', project_key: key }), true);
  assert.equal(runOnboarded({ id: 'x', project_key: 'calculator-00000000' }), false);
  const other = tmpDir('worca-cc-ws-member-');
  const dropped = tmpDir('worca-cc-ws-dropped-');
  try {
    await addProject({ name: 'ws-other', path: other });
    const ws = await createWorkspace({ name: 'WS onboarded', projectPaths: [projectDir, other] });
    await removeProject('ws-other', { pruneWaitMs: 0 });
    const meta = (dirs) => JSON.stringify({ projects: dirs.map((d) => ({ projectKey: projectKey(d), projectDir: d })) });
    const row = (wk, dirs, id = 'w') => ({ id, project_key: key, target: 'workspace', workspace_key: wk, workspace_meta: meta(dirs) });
    assert.equal(runOnboarded(row(ws.id, [projectDir, other])), true, 'the workspace and every member it ran with');
    assert.equal(runOnboarded(row(ws.id, [projectDir, dropped])), false, 'a member no longer in the workspace');
    assert.equal(runOnboarded(row('wks-gone-00000000', [projectDir])), false, 'the workspace itself is gone');
    assert.equal(runOnboarded({ ...row(ws.id, []), workspace_meta: null }), false, 'no members to resume');
    const scan = await seedPipeline(projectDir, { title: 'first scan', status: 'interrupted', resumePoint: { version: 2, workflowId: 'wf_workspace_scan' } });
    assert.equal(runOnboarded(row('wks-new-00000000', [projectDir, dropped], scan.id)), true);
    await rm(dropped, { recursive: true, force: true });
    assert.equal(runOnboarded(row('wks-new-00000000', [projectDir, dropped], scan.id)), false, 'a member folder is gone');
  } finally {
    await rm(other, { recursive: true, force: true });
    await rm(dropped, { recursive: true, force: true });
  }
});

test('runOnboarded: a member that was added again with its path typed in another spelling is still the run\'s member', RESPELLED, async (t) => {
  const { disk, typed } = respelledTmpDir('worca-cc-ws-typed-');
  mkdirSync(join(disk, 'Shop')); mkdirSync(join(disk, 'Shop 2'));
  await addProject({ name: 'ws-typed', path: join(disk, 'Shop') });
  for (const { how, path } of typed) await addProject({ name: `ws-typed ${how}`, path: join(path, 'Shop') });
  for (const { how, path } of typed) for (const [ran, now] of [[disk, path], [path, disk]]) {
    const ws = await createWorkspace({ name: `Typed ${how} ${now === disk}`, projectPaths: [projectDir, join(now, 'Shop')] });
    const row = (name) => ({ id: 'w', project_key: key, target: 'workspace', workspace_key: ws.id, workspace_meta: JSON.stringify({ projects: [{ projectDir }, { projectDir: join(ran, name) }] }) });
    const asked = t.mock.method(realpathSync, 'native', realpathSync.native);
    assert.deepEqual([runOnboarded(row('Shop')), runOnboarded(row('Shop 2'))], [true, false], how);
    asked.mock.restore();
    assert.deepEqual(asked.mock.calls.map((c) => c.arguments[0]).filter((p) => p === projectDir || p.endsWith('Shop 2')), [], 'the disk is asked about none that is spelled the same, or has another name: it can be one that does not answer');
    await deleteWorkspace(ws.id);
  }
  for (const name of ['ws-typed', ...typed.map(({ how }) => `ws-typed ${how}`)]) await removeProject(name, { pruneWaitMs: 0 });
});

test('E2/2.3: open issues and End-not-reached survive the row: rowToState and the History list both carry them', async () => {
  const open = [{ nodeId: 'n_review', wireId: 'w', executionId: 'x', count: 2, critical: 1, major: 1, titles: ['a', 'b'] },
    { nodeId: 'n_refine', wireId: 'w2', executionId: 'y', count: 1, critical: 0, major: 1, titles: ['c'] }];
  const scope = [{ nodeId: 'n_impl', executionId: 'x:n_impl:1', count: 1, expectedCount: 3, cross: true, notable: [{ path: '/tmp/claude-501/s/o/a', tool: 'Read', cross: true }] }];
  const forced = await seedPipeline(projectDir, { title: 'forced', status: 'done', engine: 2, endReached: true, openIssues: open, scopeNotices: scope });
  const quiet = await seedPipeline(projectDir, { title: 'quiet', status: 'done', engine: 2, endReached: false });
  const clean = await seedPipeline(projectDir, { title: 'clean', status: 'done', engine: 2, endReached: true });
  const { state: st } = await readPipelineByKey(key, forced.id);
  assert.deepEqual(st.openIssues, open);
  assert.deepEqual(st.scopeNotices, scope, 'E9: the scope notices survive the row');
  assert.deepEqual((await readPipelineByKey(key, quiet.id)).state.scopeNotices, [], 'none recorded: an empty list');
  const list = await listAllPipelines({ lite: true });
  const by = (id) => list.find((r) => r.id === id);
  assert.equal(by(forced.id).openIssueCount, 3);
  assert.equal(by(forced.id).endReached, true);
  assert.equal(by(quiet.id).endReached, false);
  assert.equal(by(quiet.id).openIssueCount, undefined);
  assert.equal(by(clean.id).openIssueCount, undefined);
});

test('a stopped run archived and restored stays stopped, with no resume point', async () => {
  const { id } = await seedPipeline(projectDir, { title: 'Stopped one', status: 'stopped' });
  await archivePipeline({ projectDir, id });
  await restorePipeline({ projectDir, id });
  const row = getDb().prepare('SELECT status, archived_at, resume_point FROM pipelines WHERE id = ?').get(id);
  assert.deepEqual({ ...row }, { status: 'stopped', archived_at: null, resume_point: null });
});
