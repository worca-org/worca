import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnActionProcess, stopProcess, actionBaseEnv } from '../src/core/actions/spawn.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'process groups are POSIX' : false };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('the environment of an action holds no worca variable and no code host credential', () => {
  const dropped = ['WORCA_HOME', 'WORCA_HOST_PID', 'WORCA_RUN_ROOT', 'GH_TOKEN', 'GITHUB_TOKEN',
    'WORCA_ADO_TOKEN', 'WORCA_ADO_READ_TOKEN', 'WORCA_ADO_WRITE_TOKEN', 'AZURE_DEVOPS_EXT_PAT', 'WORCA_ADO_GIT_TOKEN', 'WORCA_ADO_BOARDS_TOKEN',
    'WORCA_BB_TOKEN', 'WORCA_BB_READ_TOKEN', 'WORCA_BB_WRITE_TOKEN', 'WORCA_BB_EMAIL', 'WORCA_BB_GIT_TOKEN', 'WORCA_BB_GIT_USER'];
  assert.deepEqual(actionBaseEnv({ ...Object.fromEntries(dropped.map((k) => [k, 'x'])), PATH: '/b' }), { PATH: '/b' });
});

test('stop kills the whole process group (grandchild included)', POSIX, async () => {
  const dir = tmpDir('act-spawn-');
  const pidFile = join(dir, 'gpid');
  const script = join(dir, 'tree.mjs');
  writeFileSync(script, `
    import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs';
    const g = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    writeFileSync(${JSON.stringify(pidFile)}, String(g.pid)); setInterval(() => {}, 1000);`);
  const child = spawnActionProcess({ command: `"${process.execPath}" "${script}"`, cwd: dir, env: process.env });
  for (let i = 0; i < 100 && !existsSync(pidFile); i++) await sleep(20);
  const gpid = Number(readFileSync(pidFile, 'utf8'));
  await stopProcess(child, { graceMs: 200 });
  let dead = false;
  for (let i = 0; i < 40 && !dead; i++) { try { process.kill(gpid, 0); await sleep(50); } catch { dead = true; } }
  assert.ok(dead, 'grandchild survived stop');
});

