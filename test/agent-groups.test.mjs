import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { reapAgentGroups, agentGroupsDir } from '../src/core/agent-groups.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const canAskPs = spawnSync('ps', ['-o', 'pgid=', '-p', String(process.pid)]).status === 0;
const fresh = () => tmpDir('agent-groups-');

test('reapAgentGroups never kills a group recorded before the last reboot (its pids may belong to anyone now)', async () => {
  const dir = fresh();
  writeFileSync(join(dir, '4242.json'), JSON.stringify([{ pgid: 111, ownerPid: 4242, bootId: 'boot-old' }]));
  const killed = [];
  const r = await reapAgentGroups({
    dir, bootId: 'boot-new', ownerPid: 1,
    isAlive: () => true, isGroupLeader: async () => true, kill: (pid) => killed.push(pid),
  });
  assert.deepEqual(killed, []);
  assert.deepEqual(r, { reaped: 0, files: 1 });
  assert.equal(existsSync(join(dir, '4242.json')), false);
});

test('a SIGKILLed host\'s agent group is reaped at the next boot', { skip: process.platform === 'win32' && 'POSIX process groups' }, async () => {
  const home = fresh();
  const host = join(home, 'host.mjs');
  const spawnMod = fileURLToPath(new URL('../src/core/engines/spawn.mjs', import.meta.url));
  writeFileSync(host, `
    const { superviseSpawn } = await import(${JSON.stringify(spawnMod)});
    superviseSpawn({ file: 'sleep', args: ['300'], displayBin: 'fake-agent', cwd: ${JSON.stringify(home)}, env: undefined, stdin: null,
      cleanup: () => {}, onEvent: () => {}, onStdoutLine: () => {}, stdoutErrorDetail: () => '', classify: () => null,
      spawnError: (e) => e, onDone: () => ({}) }).catch(() => {});
    setInterval(() => {}, 1000);`);
  const child = spawn(process.execPath, [host], { env: { ...process.env, WORCA_HOME: home }, stdio: 'ignore' });
  const exited = new Promise((r) => child.once('exit', r));
  const dir = agentGroupsDir(join(home, '.worca-cc'));
  const file = join(dir, `${child.pid}.json`);
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  let pgid = null;
  try {
    const deadline = Date.now() + 10_000;
    while (!existsSync(file) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.ok(existsSync(file), 'the host recorded its agent group');
    [{ pgid }] = JSON.parse(readFileSync(file, 'utf8'));
    child.kill('SIGKILL');
    await exited;
    assert.ok(alive(pgid), 'the agent outlived its SIGKILLed host');
    const r = await reapAgentGroups({ dir, ...(canAskPs ? {} : { isGroupLeader: async () => true }) });
    assert.equal(r.reaped, 1);
    const gone = Date.now() + 5_000;
    while (alive(pgid) && Date.now() < gone) await new Promise((res) => setTimeout(res, 50));
    assert.equal(alive(pgid), false, 'the orphaned agent group was killed');
    assert.equal(existsSync(file), false);
  } finally {
    try { child.kill('SIGKILL'); } catch {}
    if (pgid) { try { process.kill(-pgid, 'SIGKILL'); } catch {} }
  }
});
