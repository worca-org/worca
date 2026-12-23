// src/core/plugin-activity.mjs — who is working on the plugin folder right now (cross-process).
// Installs, updates and syncs may run side by side (shared); a storage cleanup needs the folder to itself (exclusive).
// Built on metrics/lock.mjs: `.busy/gate.lock` is held just long enough to register a marker in `.busy/ops/`
// (shared), or throughout a cleanup (exclusive, which also checks every marker). A marker's heartbeat and dead-pid
// detection come from the lock itself, so a crashed process never blocks a cleanup for long.
import { AsyncLocalStorage } from 'node:async_hooks';
import { readdir, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { acquireLock } from './metrics/lock.mjs';
import { pluginsRoot } from './plugins-lock.mjs';

const GATE_WAIT_MS = 10_000;
const EXCLUSIVE_GATE_WAIT_MS = 3_000;
const als = new AsyncLocalStorage();

const busyDir = () => join(pluginsRoot(), '.busy');
const gateFile = () => join(busyDir(), 'gate.lock');
const opsDir = () => join(busyDir(), 'ops');

const WORK = {
  install: 'a plugin install', update: 'a plugin update', remove: 'a plugin removal', link: 'a plugin link',
  sync: 'a marketplace sync', read: 'a plugin read',
};

export function busyError(message) {
  return Object.assign(new Error(message), { code: 'PLUGINS_BUSY' });
}

/** Run `fn` as shared plugin work (`kind`: install | update | remove | link | sync | read). Nested calls in the same
 *  async context reuse the outer marker and never touch the gate. Throws PLUGINS_BUSY while a cleanup holds the gate. */
export async function withPluginActivity(kind, fn) {
  const outer = als.getStore();
  if (outer?.active) return fn();
  await mkdir(opsDir(), { recursive: true, mode: 0o700 });
  let gate;
  try {
    gate = await acquireLock(gateFile(), { timeoutMs: GATE_WAIT_MS, mode: 0o600 });
  } catch (err) {
    if (err?.code === 'LOCK_TIMEOUT') throw busyError('Worca is cleaning up plugin storage; try again in a moment');
    throw err;
  }
  let release;
  try {
    release = await acquireLock(join(opsDir(), `${kind}-${randomBytes(6).toString('hex')}.lock`), { timeoutMs: GATE_WAIT_MS, mode: 0o600 });
  } finally { await gate(); }
  const ctx = { active: true };
  try { return await als.run(ctx, fn); }
  finally { ctx.active = false; await release(); }
}

/** Run `fn` with the plugin folder to itself: the gate is held throughout, and every live marker refuses. */
export async function withPluginStorageExclusive(fn) {
  await mkdir(opsDir(), { recursive: true, mode: 0o700 });
  let gate;
  try {
    gate = await acquireLock(gateFile(), { timeoutMs: EXCLUSIVE_GATE_WAIT_MS, mode: 0o600 });
  } catch (err) {
    if (err?.code === 'LOCK_TIMEOUT') throw busyError('another plugin operation is starting; try again when it finishes');
    throw err;
  }
  try {
    let names = [];
    try { names = (await readdir(opsDir())).filter((n) => n.endsWith('.lock')); } catch { /* no ops folder yet */ }
    for (const n of names) {
      let probe;
      try {
        probe = await acquireLock(join(opsDir(), n), { timeoutMs: 1, pollMs: 1, mode: 0o600 });   // a dead holder's marker is broken here
      } catch (err) {
        if (err?.code !== 'LOCK_TIMEOUT') throw err;
        const kind = n.split('-')[0];
        throw busyError(`${WORK[kind] || 'plugin work'} is in progress; try again when it finishes`);
      }
      await probe();
    }
    return await fn();
  } finally { await gate(); }
}
