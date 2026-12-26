import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { RESPELLED, respelledTmpDir, tmpDir } from './helpers/tmp.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { addProject, getProjectByName } from '../src/core/projects.mjs';
import { createProject } from '../src/core/project-create.mjs';
import { worcaProjectsFolder } from '../src/core/settings.mjs';
import { createSchedule, createTicket, listSchedules, listTickets } from '../src/core/scheduler.mjs';
import { getDb } from '../src/core/db.mjs';
import { projectHolder, removeProjectChecked } from '../src/core/project-remove.mjs';

useTempHome(after);

const add = async (name) => (await addProject({ name, path: tmpDir(`worca-cc-prm-${name}-`) })).find((p) => p.name === name);
const now = () => new Date().toISOString();
const statusOf = (id) => getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get(id).status;

test('a paused saved run refuses the removal with PROJECT_BUSY naming the run; nothing is removed', async () => {
  const p = await add('rm-paused');
  seedPipelineRow({ id: 'prmpau01', projectKey: p.key, target: 'project', status: 'paused', title: 'Half done', startedAt: now() });
  await assert.rejects(() => removeProjectChecked('RM-PAUSED'), (err) => {
    assert.equal(err.code, 'PROJECT_BUSY');
    assert.equal(err.row.key, p.key);
    assert.deepEqual(err.busy, { id: 'prmpau01', title: 'Half done', status: 'paused' });
    assert.equal(err.message, '"rm-paused" has a run that is paused (“Half done”). Stop it first, then remove the project.');
    return true;
  });
  assert.ok(getProjectByName('rm-paused'), 'still registered');
});

test('a paused run filed under the key the project is stored with holds it, also when its folder has another key today', () => {
  seedPipelineRow({ id: 'prmkey01', projectKey: 'stored-0000000b', status: 'paused', startedAt: now() });
  const project = { name: 'moved', key: 'stored-0000000b', path: tmpDir('worca-cc-prm-key-') };
  assert.equal(projectHolder(project)?.id, 'prmkey01');
  assert.equal(projectHolder({ ...project, key: 'other-0000000c' }), null);
});

test('a clean removal cancels the project\'s schedules and scheduled runs; an unknown name removes nothing', async () => {
  const p = await add('rm-sched');
  const request = { projectDir: p.path, prompt: 'x', workflowId: 'wf_default' };
  createTicket({ projectDir: p.path, title: 'later', runAtMs: Date.now() + 3_600_000, request });
  createSchedule({ projectDir: p.path, request, rule: { freq: 'daily', time: '06:00', tz: 'UTC', anchor: new Date().toISOString().slice(0, 10) } });
  const out = await removeProjectChecked('rm-sched');
  assert.equal(out.row.key, p.key);
  assert.equal(out.folder, null);
  assert.equal(out.cancelled, 2);
  assert.equal(out.projects.some((x) => x.key === p.key), false);
  assert.deepEqual([listTickets({ projectDir: p.path }).length, listSchedules({ projectDir: p.path }).length], [0, 0]);
  const none = await removeProjectChecked('no-such-project');
  assert.deepEqual([none.row, none.folder, none.cancelled], [null, null, 0]);
});

test('a running row whose owner died never holds (reconciled first); the caller\'s live ids and live check do', async () => {
  const p = await add('rm-stale');
  seedPipelineRow({ id: 'prmstl01', projectKey: p.key, status: 'running', startedAt: now(), ownerPid: 999999, ownerHost: hostname(), heartbeatAt: now() });
  assert.deepEqual(projectHolder(p, { liveIds: ['prmstl01'] }), { id: 'prmstl01', title: null, status: 'running' }, 'the server says it is its own run');
  assert.equal(statusOf('prmstl01'), 'running');
  assert.equal(projectHolder(p), null, 'no live process owns it: interrupted, which never holds');
  assert.equal(statusOf('prmstl01'), 'interrupted');
  const live = { id: 'liverun1', title: 'Now', status: 'running' };
  assert.deepEqual(projectHolder(p, { liveHolder: (proj) => (proj.key === p.key ? live : null) }), live);
  await assert.rejects(() => removeProjectChecked('rm-stale', { liveHolder: () => live }), { code: 'PROJECT_BUSY', busy: live });
  assert.ok(getProjectByName('rm-stale'));
});

test('a folder Worca made goes only with deleteFolder: DELETE_FOLDER_REQUIRED first, then the project and its folder', async () => {
  const { project } = await createProject({ name: 'rm-own' }, { projectsRoot: worcaProjectsFolder() });
  writeFileSync(join(project.path, 'notes.txt'), 'x');
  await assert.rejects(() => removeProjectChecked('rm-own'), (err) => err.code === 'DELETE_FOLDER_REQUIRED' && err.row.key === project.key);
  assert.ok(getProjectByName('rm-own') && existsSync(project.path), 'nothing removed');
  const out = await removeProjectChecked('rm-own', { deleteFolder: true });
  assert.deepEqual(out.folder, { path: project.path, deleted: true });
  assert.equal(existsSync(project.path), false);
  assert.equal(getProjectByName('rm-own'), null);
});

test('a paused workspace run holds its member project, however the run and the project have its path', RESPELLED, async () => {
  const { disk, typed } = respelledTmpDir('worca-cc-prm-typed-');
  for (const [i, { how, path }] of typed.entries()) {
    const id = `prmtyp0${i}`;
    seedPipelineRow({ id, projectKey: 'ws-rm-0000000a', target: 'workspace', status: 'paused', title: 'Both', startedAt: now(), workspaceMeta: { projects: [{ projectDir: path }] } });
    assert.equal(projectHolder({ name: 'typed', key: null, path: disk })?.id, id, how);
    assert.equal(projectHolder({ name: 'beside', key: null, path: `${disk} 2` }), null, how);
    getDb().prepare("UPDATE pipelines SET status = 'stopped' WHERE id = ?").run(id);
  }
});
