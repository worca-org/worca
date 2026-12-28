import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, realpath } from 'node:fs/promises';
import { existsSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { useTempHome } from './helpers/temp-home.mjs';
import { seedPipelineRow } from './helpers/db-seed.mjs';
import { addProject } from '../src/core/projects.mjs';
import { createProject } from '../src/core/project-create.mjs';
import { worcaProjectsFolder } from '../src/core/settings.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(__dirname, '..', 'src', 'cli', 'worca-cc.mjs');

useTempHome(after);

const created = [];
async function freshProj() {
  const dir = tmpDir('worca-cc-proj-');
  created.push(dir);
  return realpath(dir);
}
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));

function run(args, { home, cwd, extraEnv } = {}) {
  return new Promise((res) => {
    const env = { ...process.env };
    if (home) env.WORCA_HOME = home;
    if (extraEnv) Object.assign(env, extraEnv);
    const child = spawn(process.execPath, [CLI, ...args], {
      env,
      cwd: cwd || process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b) => (stdout += b.toString()));
    child.stderr.on('data', (b) => (stderr += b.toString()));
    child.on('exit', (code) => res({ code: code ?? 0, stdout, stderr }));
  });
}

test('remove refuses a project with a paused run, and one whose folder Worca made: exit 1, the project and its files stay', async () => {
  const [busy] = (await addProject({ name: 'busy', path: await freshProj() })).filter((p) => p.name === 'busy');
  seedPipelineRow({ id: 'cc000001', projectKey: busy.key, status: 'paused', title: 'Half done', startedAt: new Date().toISOString() });
  const held = await run(['remove', 'busy']);
  assert.equal(held.code, 1, held.stderr);

  const { project } = await createProject({ name: 'own' }, { projectsRoot: worcaProjectsFolder() });
  const notes = join(project.path, 'notes.txt');
  writeFileSync(notes, 'mine');
  const own = await run(['remove', 'own']);
  assert.equal(own.code, 1, own.stderr);
  assert.ok(existsSync(notes), 'the folder and its files stay');

  const list = await run(['list']);
  for (const name of ['busy', 'own']) assert.match(list.stdout, new RegExp(`^${name}\\t`, 'm'), `${name} is still registered`);
});

