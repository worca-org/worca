import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { isAbsolute, join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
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
