import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { addProject, getProjectByName } from '../src/core/projects.mjs';
import { createWorkspace } from '../src/core/workspaces.mjs';
import { writeTeamPolicyPrefs } from '../src/core/config.mjs';
import { createSchedule, createTicket, listSchedules, listTickets } from '../src/core/scheduler.mjs';
import { removeProjectChecked } from '../src/core/project-remove.mjs';
import { writeProjectSettings } from '../src/core/settings-cascade.mjs';
import { getDb } from '../src/core/db.mjs';

useTempHome(after);

const add = async (name) => (await addProject({ name, path: tmpDir(`worca-cc-prm-${name}-`) })).find((p) => p.name === name);
const now = () => new Date().toISOString();

test('a paused saved run, of the project or of a workspace it is in, refuses the removal with PROJECT_BUSY naming the run; nothing is removed', async () => {
  const p = await add('rm-paused');
  seedPipelineRow({ id: 'prmpau01', projectKey: p.key, target: 'project', status: 'paused', title: 'Half done', startedAt: now() });
  await assert.rejects(() => removeProjectChecked('RM-PAUSED'), (err) => {
    assert.equal(err.code, 'PROJECT_BUSY');
    assert.equal(err.row.key, p.key);
    assert.deepEqual(err.busy, { id: 'prmpau01', title: 'Half done', status: 'paused' });
    return true;
  });
  assert.ok(getProjectByName('rm-paused'), 'still registered');

  const [first, second] = [await add('rm-member-a'), await add('rm-member-b')];
  seedPipelineRow({ id: 'prmpau02', projectKey: first.key, workspaceKey: 'wks-shop-0000aaaa', target: 'workspace', status: 'paused', title: 'Both', startedAt: now(),
    workspaceMeta: { projects: [first, second].map((m) => ({ projectKey: m.key, projectDir: m.path })) } });
  for (const { name } of [first, second]) {
    await assert.rejects(() => removeProjectChecked(name), (err) => err.code === 'PROJECT_BUSY' && err.busy.id === 'prmpau02', name);
    assert.ok(getProjectByName(name), `${name}: still registered`);
  }
});

test('a clean removal cancels the project\'s schedules and scheduled runs and stops sharing its notes, but keeps its other settings; an unknown name removes nothing', async () => {
  const p = await add('rm-sched');
  const request = { projectDir: p.path, prompt: 'x', workflowId: 'wf_default' };
  createTicket({ projectDir: p.path, title: 'later', runAtMs: Date.now() + 3_600_000, request });
  createSchedule({ projectDir: p.path, request, rule: { freq: 'daily', time: '06:00', tz: 'UTC', anchor: new Date().toISOString().slice(0, 10) } });
  writeProjectSettings({ projectKey: p.key }, { 'memory.team': true, 'memory.maxFilesPerScope': 9, askMaxTurns: 7 });
  await createWorkspace({ name: 'Shop', projectPaths: [p.path, (await add('rm-mate')).path] });
  writeTeamPolicyPrefs(p.key, { present: true, slug: 'acme/web' });
  const extra = () => JSON.parse(getDb().prepare('SELECT extra FROM project_config WHERE project_key = ?').get(p.key).extra);
  const was = extra();
  assert.equal(was.settings.memory.team, true);
  const out = await removeProjectChecked('rm-sched');
  const { team: _team, ...memory } = was.settings.memory;
  assert.deepEqual(extra(), { ...was, settings: { ...was.settings, memory } });
  assert.equal(out.row.key, p.key);
  assert.equal(out.folder, null);
  assert.equal(out.cancelled, 2);
  assert.equal(out.projects.some((x) => x.key === p.key), false);
  assert.deepEqual([listTickets({ projectDir: p.path }).length, listSchedules({ projectDir: p.path }).length], [0, 0]);
  const none = await removeProjectChecked('no-such-project');
  assert.deepEqual([none.row, none.folder, none.cancelled], [null, null, 0]);
});

