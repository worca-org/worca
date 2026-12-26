import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { addProject } from '../src/core/projects.mjs';
import { projectKey } from '../src/core/store.mjs';
import { getDb } from '../src/core/db.mjs';
import { ResumeError, projectDirForKey, resumeTargetDirs } from '../src/core/run-resume.mjs';

useTempHome(after);

const NOT_ONBOARDED = 'project for this pipeline is not onboarded on this machine';
const WS_NOT_ONBOARDED = 'workspace for this pipeline (or one of its members) is not onboarded on this machine';

function wsSaved(id, wsKey, dirs) {
  const projects = dirs.map((d) => ({ projectKey: projectKey(d), projectDir: d, projectName: 'm' }));
  return { row: { id, target: 'workspace', project_key: projectKey(dirs[0]), workspace_key: wsKey,
    workspace_meta: JSON.stringify({ workspaceId: wsKey, workspaceName: 'Pair', workspaceDescription: 'two parts', projects }) } };
}

test('the server resumes by the same rule as the CLI', async () => {
  const server = await import('../ui/server.mjs');
  assert.equal(server._testing.resumeTargetDirs, resumeTargetDirs);
});

test('a workspace run whose workspace is gone is refused with a ResumeError 400, from the CLI too', async () => {
  const a = tmpDir('worca-cc-resume-a-'); const b = tmpDir('worca-cc-resume-b-');
  const saved = wsSaved('wsgone01', 'wks-gone-0000abcd', [a, b]);
  for (const opts of [undefined, { cwdFallback: true, cwd: a }]) {
    await assert.rejects(() => resumeTargetDirs(saved, opts), (err) => err instanceof ResumeError
      && err.status === 400 && err.message === WS_NOT_ONBOARDED && err.body.error === WS_NOT_ONBOARDED);
  }
});

test('a workspace run resumes in its first member, with the workspace it ran with; empty metadata is refused', async () => {
  const a = tmpDir('worca-cc-resume-a-'); const b = tmpDir('worca-cc-resume-b-');
  const now = new Date().toISOString();
  getDb().prepare("INSERT INTO workspaces (id, name, description, created_at, updated_at) VALUES ('wks-pair-0000beef', 'Pair', '', ?, ?)").run(now, now);
  const m = getDb().prepare('INSERT INTO workspace_projects (workspace_id, project_key, ordinal) VALUES (?, ?, ?)');
  m.run('wks-pair-0000beef', a, 0); m.run('wks-pair-0000beef', b, 1);
  const saved = wsSaved('wspair01', 'wks-pair-0000beef', [a, b]);
  const got = await resumeTargetDirs(saved, { cwdFallback: true, cwd: b });
  assert.deepEqual(got, { projectDir: a, workspace: { id: 'wks-pair-0000beef', key: 'wks-pair-0000beef', name: 'Pair',
    description: 'two parts', projects: JSON.parse(saved.row.workspace_meta).projects } });
  const empty = { row: { ...saved.row, workspace_meta: JSON.stringify({ workspaceId: 'wks-pair-0000beef', projects: [] }) } };
  await assert.rejects(() => resumeTargetDirs(empty), { status: 400, body: { error: 'workspace metadata incomplete' } });
});

test('a project run maps its key back through the registry; an unregistered one resumes only where the CLI stands in its folder', async () => {
  const reg = tmpDir('worca-cc-resume-reg-');
  const p = (await addProject({ name: 'Resume Reg', path: reg })).find((x) => x.name === 'Resume Reg');
  assert.deepEqual(await resumeTargetDirs({ row: { id: 'prjreg01', target: 'project', project_key: p.key } }), { projectDir: p.path, workspace: undefined });
  assert.equal(await projectDirForKey(p.key), p.path);

  const loose = tmpDir('worca-cc-resume-loose-'); const elsewhere = tmpDir('worca-cc-resume-else-');
  const saved = { row: { id: 'prjlse01', target: 'project', project_key: projectKey(loose) } };
  assert.equal(await projectDirForKey(projectKey(loose)), null);
  for (const opts of [undefined, { cwd: loose }, { cwdFallback: true, cwd: elsewhere }]) {
    await assert.rejects(() => resumeTargetDirs(saved, opts), (err) => err instanceof ResumeError && err.status === 400 && err.body.error === NOT_ONBOARDED);
  }
  assert.deepEqual(await resumeTargetDirs(saved, { cwdFallback: true, cwd: loose }), { projectDir: loose, workspace: undefined });
});

test('a run resumes in the project that stored its key, also when the path of an older project gives that key now', async () => {
  const [older, owner] = [tmpDir('worca-cc-resume-older-'), tmpDir('worca-cc-resume-owner-')];
  const add = getDb().prepare('INSERT INTO projects (key, name, path, created_at) VALUES (?, ?, ?, ?)');
  add.run('older-00000001', 'Older', older, '2020-01-01T00:00:00.000Z');
  add.run(projectKey(older), 'Owner', owner, '2020-01-02T00:00:00.000Z');
  assert.equal(await projectDirForKey(projectKey(older)), owner);
});
