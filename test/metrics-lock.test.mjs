import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, existsSync, utimesSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLock } from '../src/core/metrics/lock.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { gateRename, patchFs, watchOpens } from './helpers/fs-gate.mjs';

const CHILD = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/team-metrics/lock-child.mjs');
const dir = tmpDir('worca-lock-');
after(() => rmSync(dir, { recursive: true, force: true }));

async function readLock(file) {
  for (let i = 0; ; i++) {
    try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) {
      if (i >= 20) throw e;
      await new Promise((r) => setTimeout(r, 5));
    }
  }
}

function runChild(lock, log, tag) {
  return new Promise((res, rej) => {
    const c = spawn(process.execPath, [CHILD, lock, log, tag], { stdio: ['ignore', 'ignore', 'inherit'] });
    c.on('exit', (code) => (code === 0 ? res() : rej(new Error(`child ${tag} exited ${code}`))));
  });
}

test('lock file serializes critical sections across two processes', async () => {
  const lock = join(dir, '.lock');
  const log = join(dir, 'log.txt');
  writeFileSync(log, '');
  await Promise.all([runChild(lock, log, 'A'), runChild(lock, log, 'B')]);
  const lines = readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(lines.length, 8);
  for (let i = 0; i < lines.length; i += 2) {
    const [e, tagE] = lines[i].split(' ');
    const [x, tagX] = lines[i + 1].split(' ');
    assert.equal(e, 'enter'); assert.equal(x, 'exit'); assert.equal(tagE, tagX, `interleaved: ${lines.join(' | ')}`);
  }
});

test('a full disk while the lock is written: the error comes out, no open file and no empty lock stay, and the next caller gets it', async () => {
  const lock = join(dir, 'full.lock');
  const files = watchOpens((file) => file === lock, (fh) => {
    fh.writeFile = async () => { throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); };
  });
  try {
    await assert.rejects(acquireLock(lock, { timeoutMs: 0 }), { code: 'ENOSPC' });
    assert.deepEqual([files.opened, files.leftOpen, existsSync(lock)], [1, 0, false]);
  } finally { await files.stop(); }
  await (await acquireLock(lock, { timeoutMs: 0 }))();
});

test('a lock left by a dead pid is taken over', async () => {
  const lock = join(dir, 'stale.lock');
  writeFileSync(lock, JSON.stringify({ pid: 999999, at: new Date().toISOString() }));
  const release = await acquireLock(lock, { timeoutMs: 2000 });
  await release();
});

test('a lock that stopped beating is taken over although a program with its pid runs: the pid can be another one\'s by now', async () => {
  const lock = join(dir, 'reused-pid.lock');
  writeFileSync(lock, JSON.stringify({ pid: process.ppid, token: 'x', at: new Date(Date.now() - 60_000).toISOString() }));
  await (await acquireLock(lock, { staleMs: 30_000, timeoutMs: 0, pollMs: 1 }))();
  assert.equal(existsSync(lock), false);
});

test('an empty or half-written lock belongs to its creator while it is new, and is taken over once it is old', async () => {
  const lock = join(dir, 'half.lock');
  const old = new Date(Date.now() - 60_000);
  for (const text of ['', '{"pid":12']) {
    writeFileSync(lock, text);
    await assert.rejects(acquireLock(lock, { staleMs: 30_000, timeoutMs: 0, pollMs: 1 }), { code: 'LOCK_TIMEOUT' });
    assert.equal(readFileSync(lock, 'utf8'), text);
    utimesSync(lock, old, old);
    await (await acquireLock(lock, { staleMs: 30_000, timeoutMs: 0, pollMs: 1 }))();
  }
});

test('two waiters that see the same dead lock never both get it: one clears it away, the other waits', async (t) => {
  const lock = join(dir, 'two-waiters.lock');
  writeFileSync(lock, JSON.stringify({ pid: 999999, at: new Date().toISOString() }));
  let clearing, goOn;
  const atClear = new Promise((r) => { clearing = r; });
  const gate = new Promise((r) => { goOn = r; });
  t.after(patchFs('rm', (orig) => async (file, ...rest) => {
    if (file === lock && clearing) { clearing(); clearing = null; await gate; }
    return orig(file, ...rest);
  }));
  const first = acquireLock(lock, { pollMs: 1 });
  await atClear;
  try { await assert.rejects(acquireLock(lock, { timeoutMs: 0, pollMs: 1 }), { code: 'LOCK_TIMEOUT' }); } finally { goOn(); }
  await (await first)();
});

test('a live foreign lock times out with LOCK_TIMEOUT', async () => {
  const lock = join(dir, 'busy.lock');
  writeFileSync(lock, JSON.stringify({ pid: process.ppid, token: 'x', at: new Date().toISOString() }));
  await assert.rejects(acquireLock(lock, { timeoutMs: 150 }), { code: 'LOCK_TIMEOUT' });
});

test('the holder heartbeats, so a long critical section is not judged stale', async () => {
  const lock = join(dir, 'beat.lock');
  const release = await acquireLock(lock, { heartbeatMs: 20 });
  const first = (await readLock(lock)).at;
  await new Promise((r) => setTimeout(r, 120));
  assert.notEqual((await readLock(lock)).at, first);
  // Why: Keep this several heartbeats wide: under load one late beat makes the lock look stale.
  await assert.rejects(acquireLock(lock, { staleMs: 250, timeoutMs: 150 }), { code: 'LOCK_TIMEOUT' });
  await release();
});

test('release never deletes a lock that now belongs to someone else', async () => {
  const lock = join(dir, 'owned.lock');
  const release = await acquireLock(lock);
  writeFileSync(lock, JSON.stringify({ pid: process.ppid, token: 'other', at: new Date().toISOString() }));
  await release();
  assert.equal(JSON.parse(readFileSync(lock, 'utf8')).token, 'other');
});

test('a heartbeat in flight during release never resurrects the lock', async () => {
  for (let i = 0; i < 200; i++) {
    const lock = join(dir, `race-${i}.lock`);
    const release = await acquireLock(lock, { heartbeatMs: 1 });
    await new Promise((r) => setTimeout(r, i % 3));
    await release();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(existsSync(lock), false, `lock ${i} came back after release`);
  }
});

test('a heartbeat slower than the time to the next one is over before release is: the lock stays gone', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const lock = join(dir, 'slow-beat.lock');
  const write = gateRename((file) => file === lock);
  t.after(write.restore);
  const diskTurns = async (n) => { for (let i = 0; i < n; i += 1) await stat(dir); };
  const release = await acquireLock(lock, { heartbeatMs: 20 });
  t.mock.timers.tick(20);
  await write.atGate;
  t.mock.timers.tick(20);
  const released = release();
  await Promise.race([released, diskTurns(200)]);
  write.release();
  await released;
  await diskTurns(50);
  assert.equal(existsSync(lock), false);
});
