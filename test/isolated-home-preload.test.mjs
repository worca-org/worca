import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { isAbsolute, join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpDir } from './helpers/tmp.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PRELOAD = join(ROOT, 'tools', 'isolated-home-preload.mjs');
const PROBE = 'console.log(JSON.stringify({H:process.env.HOME,U:process.env.USERPROFILE,W:process.env.WORCA_HOME}))';

function probe(cwd, env) {
  const e = { ...process.env, ...env };
  if (!env.WORCA_HOME) delete e.WORCA_HOME;
  const r = spawnSync(process.execPath, ['--import', PRELOAD, '-e', PROBE], { cwd, env: e, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('the preload points HOME, USERPROFILE and WORCA_HOME at one absolute folder', () => {
  const cwd = tmpDir('worca-preload-cwd-');
  const rel = probe(cwd, { WORCA_HOME: 'rel-home' });
  assert.equal(rel.W, resolve(realpathSync(cwd), 'rel-home'));
  assert.deepEqual([rel.H, rel.U], [rel.W, rel.W]);
  const fresh = probe(cwd, {});
  assert.ok(isAbsolute(fresh.W));
  assert.deepEqual([fresh.H, fresh.U], [fresh.W, fresh.W]);
});

test('the plugin smoke started with plain node links its plugin into a throwaway home, never into yours', async () => {
  const dir = tmpDir('worca-smoke-');
  const [home, tmp] = ['home', 'tmp'].map((n) => join(dir, n));
  for (const d of [home, tmp]) mkdirSync(d);
  const { WORCA_HOME: _home, WORCA_SETTINGS_FILE: _settings, ...env } = process.env;
  const child = spawn(process.execPath, [join(ROOT, 'tools', 'smoke-plugin.mjs')],
    { env: { ...env, HOME: home, USERPROFILE: home, TMPDIR: tmp, TEMP: tmp, TMP: tmp, WORCA_MOCK: '1', WORCA_TEST_ALLOW_HOME_FALLBACK: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = once(child, 'exit');
  let said = '';
  for await (const chunk of child.stdout) { said += chunk; if (said.includes('link:')) break; }
  child.kill('SIGKILL');
  await exited;
  assert.match(said, /link: mock-source linked/);
  assert.deepEqual(readdirSync(home), []);
});
