import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { realpathSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { _resetForTests } from '../src/core/db.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const ENV_KEYS = ['WORCA_HOME', 'HOME', 'USERPROFILE', 'WORCA_TERMINAL_PTY', 'SHELL', 'WORCA_FLAGS'];
const prev = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const created = [];
let homeDir, repo, key, srv, base;

function freshRepo(prefix) {
  const dir = realpathSync(templateRepo('apiterm', { branch: 'main', user: true, prefix }));
  created.push(dir);
  return dir;
}
const getJson = async (p) => (await fetch(`${base}${p}`)).json();
const closeSession = async (id) => (await fetch(`${base}/api/terminal/sessions/${id}`, { method: 'DELETE' })).json();

before(async () => {
  homeDir = tmpDir('worca-cc-apiterm-home-');
  Object.assign(process.env, { WORCA_HOME: homeDir, HOME: homeDir, USERPROFILE: homeDir, WORCA_TERMINAL_PTY: '0', SHELL: '/bin/bash', WORCA_FLAGS: 'toolPanel' });
  _resetForTests();
  const { addProject } = await import('../src/core/projects.mjs');
  const { projectKey } = await import('../src/core/store.mjs');
  repo = await freshRepo('worca-cc-apiterm-');
  mkdirSync(join(repo, 'src')); writeFileSync(join(repo, 'src', 'a.js'), 'export const a = 1;\n');
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.'], { cwd: repo });
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'src'], { cwd: repo });
  await addProject({ name: basename(repo), path: repo });
  key = projectKey(repo);
  const mod = await import('../ui/server.mjs');
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  const { sessions } = await getJson('/api/terminal');
  for (const s of sessions.filter((x) => x.status === 'running')) await closeSession(s.id);
  await new Promise((r) => srv.close(r));
  _resetForTests();
  for (const k of ENV_KEYS) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k]; }
  for (const d of created) await rm(d, { recursive: true, force: true });
  await rm(homeDir, { recursive: true, force: true });
});

test('chat scope: another signed-in person\'s chat is 404 SCOPE_GONE (the tool routes sit outside the thread owner guard)', async () => {
  const askStore = await import('../src/core/ask/store.mjs');
  const theirs = askStore.createThread({ title: 'theirs', createdBy: 'alice@x.test' }).id;
  askStore.updateThread(theirs, { context: { pinned: true, projectKey: key } });
  process.env.WORCA_IDENTITY_HEADER = 'x-test-user';
  process.env.WORCA_IDENTITY_TRUSTED_PROXIES = '127.0.0.1,::1';
  try {
    const scope = `scope=chat&threadId=${theirs}`;
    const rawFile = `raw/${encodeURIComponent(scope)}/src/a.js`;
    for (const p of [`files?${scope}`, rawFile]) {
      const own = await fetch(`${base}/api/tools/${p}`, { headers: { 'x-test-user': 'alice@x.test' } });
      assert.equal(own.status, 200, p);
      await own.text();
    }
    for (const p of [`files?${scope}`, `file?path=src/a.js&${scope}`, `changes?${scope}`, rawFile]) {
      const other = await fetch(`${base}/api/tools/${p}`, { headers: { 'x-test-user': 'bob@x.test' } });
      assert.equal(other.status, 404, p);
      assert.equal((await other.json()).code, 'SCOPE_GONE', p);
    }
  } finally { delete process.env.WORCA_IDENTITY_HEADER; delete process.env.WORCA_IDENTITY_TRUSTED_PROXIES; }
});

