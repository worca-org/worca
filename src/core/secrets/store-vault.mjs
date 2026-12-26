import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { VaultError } from './refs.mjs';
import { settingsSecretRefs } from './settings-resolver.mjs';
import { SettingsVaultError, sealOwnerSecrets, vaultForHome } from './settings-vault.mjs';
import { vaultFile } from './vault.mjs';

export { refsDropped } from './settings-resolver.mjs';

const FALLBACK_CODES = Object.freeze(['store-unavailable', 'store-locked', 'item-missing']);
const NO_RECHECK = () => {};

// Why: Settings, plugin and proxy files have no cross-process lock: a stale writer can
// put a dropped reference back, so its entry must stay a while.
export const LOCKLESS_GRACE_MS = 10 * 60 * 1000;

export async function sealStoreSecrets(store, items, { home, env, nothingVaulted = () => true, subject = 'The secret' } = {}) {
  const h = home ?? worcaHome();
  const none = () => !existsSync(vaultFile(h)) && nothingVaulted();
  let r;
  try {
    r = await sealOwnerSecrets(store, items.map((it) => ({ ...it, vaulted: true, allowRef: false })), {
      home: h, env, nothingVaulted: none, fallbackCodes: FALLBACK_CODES, subject,
    });
  } catch (err) {
    if (err instanceof SettingsVaultError) throw err;
    throw new SettingsVaultError('io', { subject });
  }
  await retryPendingSettle(h, env);
  if (!r.plainFallback) return { values: r.values, recheck: NO_RECHECK };
  return { values: r.values, recheck: () => { if (!none()) throw new SettingsVaultError(r.reason, { subject }); } };
}

export async function copyStoreRefs(store, items, { home, env, subject = 'The secret' } = {}) {
  try {
    const vault = await vaultForHome({ home, env });
    if (!vault) throw new VaultError('store-unavailable');
    return await vault.transaction(async (tx) => {
      const out = [];
      for (const { ref, field } of items) {
        let value;
        try { value = await tx.resolve(ref, { store, field }); } catch (err) {
          if (err instanceof VaultError && ['unknown-ref', 'cross-owner', 'bad-ref'].includes(err.code)) { out.push(null); continue; }
          throw err;
        }
        out.push(await tx.put({ store, field, value }));
      }
      return out;
    });
  } catch (err) {
    throw new SettingsVaultError(err instanceof VaultError ? err.code : 'io', { subject });
  }
}

// Why: `stillReferenced` must know every field `scope` accepts: a marked entry
// it denies is removed though a file still names it.
export async function releaseStoreRefs(store, dropped, opts = {}) {
  const out = await releaseOwn(store, dropped, opts);
  await retryPendingSettle(opts.home ?? worcaHome(), opts.env);
  return out;
}

async function releaseOwn(store, dropped, { home, env, stillReferenced = () => false, sweep = false,
  graceMs = 0, scope = () => false, now = Date.now, log = (line) => console.warn(line) } = {}) {
  if (!dropped.length && !sweep) return graceMs ? { removed: 0, kept: 0, marked: 0 } : { removed: 0, kept: 0 };
  if (graceMs) return releaseAfterGrace(store, dropped, { home, env, stillReferenced, graceMs, scope, now, log });
  try {
    const vault = await vaultForHome({ home, env });
    if (!vault) throw new VaultError('store-unavailable');
    return await vault.transaction(async (tx) => {
      let removed = 0;
      let kept = 0;
      for (const { ref, field } of dropped) {
        if (stillReferenced(ref)) { kept++; continue; }
        try {
          if (await tx.remove(ref, { store, field })) removed++;
        } catch (err) {
          if (err instanceof VaultError && err.code === 'cross-owner') { kept++; continue; }
          throw err;
        }
      }
      if (sweep) {
        for (const e of await tx.list()) {
          if (e.store !== store || stillReferenced(e.ref)) continue;
          if (await tx.remove(e.ref, { store: e.store, field: e.field })) removed++;
        }
      }
      return { removed, kept };
    });
  } catch (err) {
    return releaseFailed(err, log);
  }
}

function releaseFailed(err, log) {
  const error = err instanceof VaultError ? err.code : 'io';
  log(`[worca] vault cleanup skipped (${error})`);
  return { removed: 0, kept: 0, error };
}

// Why: Never settle a marked entry out of scope: another plugin's file may still use it, and it would be lost.
async function releaseAfterGrace(store, dropped, { home, env, stillReferenced, graceMs, scope, now, log }) {
  try {
    const vault = await vaultForHome({ home, env });
    if (!vault) throw new VaultError('store-unavailable');
    return await vault.transaction(async (tx) => {
      const at = now();
      const fields = new Set(dropped.map((d) => d.field));
      const rows = new Map((await tx.list()).filter((e) => e.store === store && (fields.has(e.field) || scope(e.field)))
        .map((e) => [e.ref, e]));
      const out = { removed: 0, kept: 0, marked: 0 };
      for (const { ref, field } of dropped) {
        if (rows.has(ref)) continue;
        try { await tx.resolve(ref, { store, field }); } catch (err) {
          if (err instanceof VaultError && err.code === 'cross-owner') { out.kept++; continue; }
          if (!(err instanceof VaultError) || err.code !== 'unknown-ref') throw err;
        }
      }
      const isDropped = new Set(dropped.map((d) => d.ref));
      for (const e of rows.values()) {
        const owner = { store, field: e.field };
        const marked = e.droppedAt !== undefined;
        if (!isDropped.has(e.ref) && !marked) continue;
        if (stillReferenced(e.ref)) {
          out.kept++;
          if (marked) await tx.mark(e.ref, owner, null);
        } else if (!marked) {
          await tx.mark(e.ref, owner, at);
          out.marked++;
        } else if (at - e.droppedAt >= graceMs) {
          if (await tx.remove(e.ref, owner)) out.removed++;
        }
      }
      return out;
    });
  } catch (err) {
    return releaseFailed(err, log);
  }
}

const LOCKLESS_STORES = Object.freeze(['settings', 'plugin', 'proxy']);

export async function settleDroppedRefs(held, { home, env, graceMs = LOCKLESS_GRACE_MS, now = Date.now,
  log = (line) => console.warn(line) } = {}) {
  try {
    const vault = await vaultForHome({ home, env });
    if (!vault) throw new VaultError('store-unavailable');
    return await vault.transaction(async (tx) => {
      const at = now();
      const out = { removed: 0, kept: 0 };
      const refs = new Map();
      for (const e of await tx.list()) {
        if (e.droppedAt === undefined || !LOCKLESS_STORES.includes(e.store)) continue;
        if (!refs.has(e.store)) {
          let own = null;
          try { own = held(e.store); } catch {}
          refs.set(e.store, own);
        }
        const own = refs.get(e.store);
        if (!own) continue;
        const owner = { store: e.store, field: e.field };
        if (own.has(e.ref)) { out.kept++; await tx.mark(e.ref, owner, null); }
        else if (at - e.droppedAt >= graceMs && await tx.remove(e.ref, owner)) out.removed++;
      }
      return out;
    });
  } catch (err) {
    return releaseFailed(err, log);
  }
}

const primeSettle = new Map();

export async function settleDroppedOnPrime({ home, env, now } = {}) {
  const h = home ?? worcaHome();
  const key = resolve(h);
  const st = primeSettle.get(key);
  if (st === 'done' || st === 'running' || !existsSync(vaultFile(h))) return null;
  primeSettle.set(key, 'running');
  const result = await settleOnce(h, env, now);
  primeSettle.set(key, result.error ? { pending: env } : 'done');
  return result;
}

async function settleOnce(h, env, now) {
  try {
    const { settingsToChange } = await import('../settings.mjs');
    const { proxyLoginFile, storedRef } = await import('../proxy-credentials.mjs');
    const { readJsonToChange } = await import('../json-store.mjs');
    const { pluginSecretRefs } = await import('../plugin-config.mjs');
    const { pluginsRoot } = await import('../plugins-lock.mjs');
    const readOr = (read, missing) => { try { return read(); } catch (err) { if (err?.code === 'ENOENT') return missing; throw err; } };
    const held = (store) => {
      if (store === 'settings') {
        return new Set(settingsSecretRefs(settingsToChange()).map((r) => r.ref));
      }
      if (store === 'proxy') {
        readJsonToChange(proxyLoginFile(h));
        return new Set([storedRef(h)].filter(Boolean));
      }
      const names = readOr(() => readdirSync(pluginsRoot(), { withFileTypes: true }), []).filter((d) => d.isDirectory());
      return new Set(names.flatMap((d) => pluginSecretRefs(d.name, { strict: true }).map((r) => r.ref)));
    };
    return await settleDroppedRefs(held, { home: h, env, ...(now ? { now } : {}) });
  } catch (err) {
    return releaseFailed(err, (line) => console.warn(line));
  }
}

async function retryPendingSettle(home, env) {
  const st = primeSettle.get(resolve(home));
  if (!st?.pending) return;
  await settleDroppedOnPrime({ home, env: env ?? st.pending });
}
