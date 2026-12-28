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
    try { names = (await readdir(opsDir())).filter((n) => n.endsWith('.lock')); } catch {}
    for (const n of names) {
      let probe;
      try {
        probe = await acquireLock(join(opsDir(), n), { timeoutMs: 1, pollMs: 1, mode: 0o600 });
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
