import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { _resetPtyForTests, pidAlive, winReapable } from '../src/core/terminal/pty.mjs';
import { waitFor } from './helpers/wait.mjs';

afterEach(() => _resetPtyForTests());
const psRuns = process.platform !== 'win32' && spawnSync('ps', ['-A', '-o', 'pid=,ppid=']).status === 0;

test('a Worca that exits without closing its terminals leaves no shell and no command running', { skip: psRuns ? false : 'ps cannot run here' }, async () => {
  const host = `import { spawnTerminal } from ${JSON.stringify(new URL('../src/core/terminal/pty.mjs', import.meta.url).href)};
    const args = ['-c', 'set -m 2>/dev/null; sleep 30 & echo $$ $!; wait; kill -STOP $$'];
    spawnTerminal({ file: '/bin/sh', args, cwd: '/', env: { PATH: process.env.PATH }, pty: null }).onData((pids) => { console.log(pids); process.exit(0); });`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', host], { encoding: 'utf8' });
  const pids = r.stdout.trim().split(' ').map(Number);
  assert.ok(pids.length === 2 && pids.every((p) => p > 1), r.stdout + r.stderr);
  try { await waitFor(() => !pids.some(pidAlive)); } finally { for (const p of pids) try { process.kill(p, 'SIGKILL'); } catch {} }
});

test('winReapable (boot reap): only the recorded shell, started before the pid file was last written', () => {
  const sinceMs = Date.UTC(2026, 9, 30, 12, 0, 0);
  const ft = (ms) => (ms + 11644473600000) * 10000;
  const cim = (createdMs, name = 'bash.exe') => (file, args) => {
    assert.equal(file, 'powershell.exe');
    assert.match(args.at(-1), /ProcessId=10 OR ParentProcessId=10/);
    return { status: 0, stdout: `10 1 ${ft(createdMs)} ${name}\r\n11 10 ${ft(createdMs + 5)} bash.exe\r\n` };
  };
  const shell = 'C:\\Program Files\\Git\\bin\\bash.exe';
  assert.equal(winReapable(10, { shell, sinceMs, run: cim(sinceMs - 60000) }), true);
  assert.equal(winReapable(10, { shell, sinceMs, run: cim(sinceMs - 60000, 'BASH.EXE') }), true, 'image names compare case-insensitively');
  assert.equal(winReapable(10, { shell, sinceMs, run: cim(sinceMs + 60000) }), false, 'started after the file was written: a recycled pid');
  assert.equal(winReapable(10, { shell, sinceMs, run: cim(sinceMs - 60000, 'notepad.exe') }), false, 'another program has the pid');
  assert.equal(winReapable(10, { shell, sinceMs, run: () => ({ status: 1, stdout: '' }) }), false, 'CIM failed: unknown, never killed');
  assert.equal(winReapable(10, { shell, sinceMs, run: () => ({ status: 0, stdout: '10 1 0 bash.exe\r\n' }) }), false, 'listed without a creation time: unknown, never killed');
  assert.equal(winReapable(10, { shell: null, sinceMs, run: () => { throw new Error('never'); } }), false, 'an old row without a shell');
  assert.equal(winReapable('10; x', { shell, sinceMs, run: () => { throw new Error('never'); } }), false);
});
