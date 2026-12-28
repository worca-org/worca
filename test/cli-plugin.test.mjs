import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, readFile, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(__dirname, '..', 'src', 'cli', 'worca-cc.mjs');

useTempHome(after);

const created = [];
const scratchCwd = tmpDir('worca-cc-cli-plugin-cwd-');
created.push(scratchCwd);
async function freshDir(prefix) {
  const dir = tmpDir(prefix);
  created.push(dir);
  return dir;
}
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));

function run(args, { home, cwd, extraEnv } = {}) {
  return new Promise((res) => {
    // Why: Without mock and scratch cwd, a `plugin` call read as a prompt starts a real run in this repo.
    const env = { ...process.env, WORCA_MOCK: '1' };
    if (home) env.WORCA_HOME = home;
    if (extraEnv) Object.assign(env, extraEnv);
    const child = spawn(process.execPath, [CLI, ...args], {
      env,
      cwd: cwd || scratchCwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b) => (stdout += b.toString()));
    child.stderr.on('data', (b) => (stderr += b.toString()));
    child.on('exit', (code) => res({ code: code ?? 0, stdout, stderr }));
  });
}

async function updRepo() {
  const repoDir = await freshDir('worca-cc-plugin-upd-');
  const g = (args) => spawnSync('git', args, { cwd: repoDir, encoding: 'utf8' });
  const manifest = (extra) => writeFile(join(repoDir, 'worca-cc-plugin.json'), JSON.stringify({ name: 'upd-plugin', engines: { 'worca-cc-api': '>=4 <5' }, ...extra }));
  const commit = (msg) => { g(['add', '-A']); g(['commit', '-qm', msg]); return g(['rev-parse', 'HEAD']).stdout.trim(); };
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 'cli@test']); g(['config', 'user.name', 'cli-test']);
  return { repoDir, manifest, commit };
}

test('plugin update applies only the commit it showed: a tip that moves while the prompt is open is STALE_PREVIEW', async () => {
  const home = await freshDir('worca-cc-cli-plugin-');
  const { repoDir, manifest, commit } = await updRepo();
  await manifest({ version: '0.1.0' });
  const v1 = commit('v1');
  assert.equal((await run(['plugin', 'install', 'upd-plugin', '--repo', repoDir, '--yes'], { home })).code, 0);
  await manifest({ version: '0.2.0' });
  const v2 = commit('v2');
  const child = spawn(process.execPath, [CLI, 'plugin', 'update', 'upd-plugin'], {
    env: { ...process.env, WORCA_MOCK: '1', WORCA_HOME: home }, cwd: scratchCwd, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let v3 = null;
  child.stderr.on('data', (b) => (stderr += b.toString()));
  child.stdout.on('data', async (b) => {
    stdout += b.toString();
    if (v3 || !stdout.includes('Update? [y/N]')) return;
    await manifest({ version: '0.3.0' });
    v3 = commit('v3');
    child.stdin.end('y\n');
  });
  const code = await new Promise((res) => child.on('close', (c) => res(c ?? 0)));
  assert.ok(stdout.includes(v2.slice(0, 7)), 'the prompt showed v2');
  assert.equal(code, 1, stdout + stderr);
  const lock = JSON.parse(await readFile(join(home, '.worca-cc', 'plugins', 'plugins.lock.json'), 'utf8'));
  assert.equal(lock['upd-plugin'].pinnedSha, v1, 'nothing applied');
});

