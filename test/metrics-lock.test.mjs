import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLock } from '../src/core/metrics/lock.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { patchFs } from './helpers/fs-gate.mjs';

const dir = tmpDir('worca-lock-');
after(() => rmSync(dir, { recursive: true, force: true }));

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

