import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { shellArgv, spawnActionProcess, stopProcess, actionBaseEnv } from '../src/core/actions/spawn.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'process groups are POSIX' : false };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const dies = (pid) => waitFor(() => !alive(pid));
const killAfter = (t, pid) => t.after(() => { if (alive(pid)) process.kill(pid, 'SIGKILL'); });

async function startGrandchild(t, command) {
  let child;
  const pid = Number(await new Promise((resolve) => {
    child = spawnActionProcess({ command, cwd: '/', env: process.env, onLine: (_stream, text) => resolve(text) });
  }));
  killAfter(t, pid);
  return { child, pid };
}

test('shellArgv per platform', () => {
  assert.deepEqual(shellArgv('npm start', 'linux'), { file: '/bin/sh', args: ['-c', 'npm start'], verbatim: false });
  const w = shellArgv('npm start', 'win32', { ComSpec: 'C:\\Windows\\system32\\cmd.exe' });
  assert.deepEqual(w, { file: 'C:\\Windows\\system32\\cmd.exe', args: ['/d', '/s', '/c', '"npm start"'], verbatim: true });
});

test('base env strips worca internals and GitHub credentials', () => {
  const env = actionBaseEnv({ PATH: '/bin', WORCA_HOME: '/h', WORCA_HOST_PID: '1', WORCA_RUN_ROOT: 'x', GH_TOKEN: 's', GITHUB_TOKEN: 's' });
  assert.deepEqual(Object.keys(env).sort(), ['PATH']);
});

test('base env strips every Azure DevOps and Bitbucket credential', () => {
  const ADO_KEYS = ['WORCA_ADO_TOKEN', 'WORCA_ADO_READ_TOKEN', 'WORCA_ADO_WRITE_TOKEN', 'AZURE_DEVOPS_EXT_PAT', 'WORCA_ADO_GIT_TOKEN', 'WORCA_ADO_BOARDS_TOKEN',
    'WORCA_BB_TOKEN', 'WORCA_BB_READ_TOKEN', 'WORCA_BB_WRITE_TOKEN', 'WORCA_BB_EMAIL', 'WORCA_BB_GIT_TOKEN', 'WORCA_BB_GIT_USER'];
  const env = actionBaseEnv({ ...Object.fromEntries(ADO_KEYS.map((k) => [k, 'x'])), PATH: '/b' });
  assert.deepEqual(env, { PATH: '/b' });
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

test('stop kills what an action left running when the action itself has already ended', POSIX, async (t) => {
  const { child, pid } = await startGrandchild(t, 'sleep 30 & echo $!');
  if (child.exitCode === null) await once(child, 'exit');
  assert.equal(alive(pid), true);
  await stopProcess(child);
  await dies(pid);
});

test('stop kills a grandchild that ignores SIGTERM after its parent ended on it', POSIX, async (t) => {
  const { child, pid } = await startGrandchild(t, `sh -c 'trap "" TERM; echo $$; exec sleep 30 >/dev/null 2>&1' & wait`);
  await stopProcess(child);
  await dies(pid);
});

test('a server that calls process.exit takes its running actions with it', POSIX, async (t) => {
  const server = `import { writeSync } from 'node:fs';
    import { spawnActionProcess } from ${JSON.stringify(new URL('../src/core/actions/spawn.mjs', import.meta.url).href)};
    writeSync(1, String(spawnActionProcess({ command: 'sleep 30', cwd: '/', env: process.env }).pid));
    process.exit(0);`;
  const { stdout, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', server], { encoding: 'utf8' });
  const pid = Number(stdout);
  assert.ok(pid > 0, stderr);
  killAfter(t, pid);
  await dies(pid);
});

test('streams stdout lines and the exit code', async () => {
  const dir = tmpDir('act-spawn-');
  const f = join(dir, 'p.mjs');
  writeFileSync(f, 'console.log("one"); console.error("two"); process.exit(3);');
  const lines = [];
  const child = spawnActionProcess({ command: `"${process.execPath}" "${f}"`, cwd: dir, env: process.env,
    onLine: (stream, text) => lines.push(`${stream}:${text}`) });
  const code = await new Promise((r) => child.once('close', r));
  assert.equal(code, 3);
  assert.deepEqual(lines.sort(), ['err:two', 'out:one']);
});
