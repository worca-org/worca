import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { modelEnvRef } from '../model-env.mjs';
import { worcaHome } from '../projects.mjs';
import { defaultRoot, getWorcaRoot, readSettings } from '../settings.mjs';
import { BACKEND_LABELS, callStore, canonicalHomePath, selectOsStore, storeTimeoutMs, unavailableOsStore } from './os-store.mjs';
import { VAULT_MESSAGES, VaultError, isVaultRef, refId, vaultActionLine } from './refs.mjs';
import { clearSettingsVaultReader, installSettingsVaultReader, onSettingsVaultStale, settingsSecretRefs } from './settings-resolver.mjs';
import { createVault, readVaultEntriesSync, vaultFile } from './vault.mjs';

export class SettingsVaultError extends Error {
  constructor(reason, { code = 'VAULT_UNREACHABLE', subject = 'The key' } = {}) {
    const text = VAULT_MESSAGES[reason] ?? 'the Worca vault refused the operation';
    const action = code !== 'VAULT_UNREACHABLE' ? '' : vaultActionLine(reason);
    super(`${subject} was not saved: ${text}.${action}`);
    this.name = 'SettingsVaultError';
    this.code = code;
    this.reason = reason;
  }
}

function primedStore(real, onDelete = () => {}) {
  let held = null;
  return {
    kind: real.kind,
    label: real.label,
    real,
    holds: () => !!held,
    same: (key) => !!held && Buffer.isBuffer(key) && held.equals(key),
    async getKey(...args) {
      if (args.at(-1)?.fresh && held) { held.fill(0); held = null; }
      if (held) return Buffer.from(held);
      const key = await real.getKey(...args);
      if (Buffer.isBuffer(key) && key.length === 32) held = Buffer.from(key);
      return key;
    },
    setKey: (...args) => real.setKey(...args),
    async deleteKey(...args) {
      const r = await real.deleteKey(...args);
      if (held) held.fill(0);
      held = null;
      onDelete();
      return r;
    },
  };
}

const homes = new Map();
let current = null;
let reprimeQueued = false;

export function _resetSettingsVaultForTests() { homes.clear(); current = null; }

function stateFor({ home, env } = {}) {
  const h = resolve(home ?? worcaHome());
  let s = homes.get(h);
  if (!s) {
    const e = env ?? process.env;
    s = { home: h, env: e, timeoutMs: storeTimeoutMs(e), store: null, vault: null, last: null, inflight: null, share: false };
    homes.set(h, s);
  }
  return s;
}

function scheduleReprime() {
  if (reprimeQueued || !current) return;
  reprimeQueued = true;
  const s = current;
  setImmediate(() => { reprimeQueued = false; primeSettingsVault({ home: s.home, env: s.env }); });
}

async function runPrime(s) {
  const file = vaultFile(s.home);
  onSettingsVaultStale(scheduleReprime);
  try {
    if (!s.store) {
      s.store = primedStore(await selectOsStore({ env: s.env, home: s.home }), () => {
        s.last = null;
        s.vault = null;
        s.store = null;
        s.share = false;
        clearSettingsVaultReader({ file });
      });
      s.vault = createVault({ home: s.home, store: s.store, storeTimeoutMs: s.timeoutMs });
    }
    let key;
    try {
      key = await callStore(s.store, 'getKey', [], { timeoutMs: s.timeoutMs });
    } catch (err) {
      clearSettingsVaultReader({ file });
      return { state: err?.code === 'store-locked' ? 'locked' : 'unavailable' };
    }
    if (!key) {
      clearSettingsVaultReader({ file });
      return { state: 'no-key' };
    }
    const own = Buffer.from(key);
    key.fill(0);
    installSettingsVaultReader({ file, read: () => readVaultEntriesSync(file, own) });
    s.share = true;
    return { state: 'ready' };
  } catch {
    clearSettingsVaultReader({ file });
    return { state: 'unavailable' };
  }
}

export function primeSettingsVault(opts = {}) {
  const s = stateFor(opts);
  current = s;
  if (s.last?.state === 'ready') return Promise.resolve(s.last);
  if (!s.inflight) s.inflight = runPrime(s).then((r) => { s.last = r; s.inflight = null; return r; });
  return s.inflight;
}

export async function settingsVaultStore(opts = {}) {
  const s = stateFor(opts);
  await primeSettingsVault({ home: s.home, env: s.env });
  if (!s.store) return unavailableOsStore();
  const primed = s.store;
  return {
    kind: primed.kind,
    label: primed.label,
    getKey(...args) {
      if (s.share && primed.holds()) { s.share = false; return primed.getKey(...args); }
      return primed.real.getKey(...args);
    },
    setKey: (...args) => primed.setKey(...args),
  };
}

export function settingsVaultBackend(opts = {}) {
  const st = stateFor(opts).store;
  return st ? { kind: st.kind, label: st.label ?? BACKEND_LABELS[st.kind] ?? BACKEND_LABELS.none } : { kind: 'none', label: BACKEND_LABELS.none };
}

export async function primedVaultStore(opts = {}) {
  const s = stateFor(opts);
  await primeSettingsVault({ home: s.home, env: s.env });
  return s.store ?? unavailableOsStore();
}

export async function probeSettingsVaultStore(opts = {}) {
  const s = stateFor(opts);
  await s.inflight;
  if (!s.store) throw new VaultError('store-unavailable', { reason: 'unavailable' });
  await callStore(s.store.real, 'probe', [], { timeoutMs: s.timeoutMs });
}

export async function readBackSettingsVaultKey(opts = {}) {
  const s = stateFor(opts);
  await primeSettingsVault({ home: s.home, env: s.env });
  if (!s.store) throw new VaultError('store-unavailable');
  const fresh = await callStore(s.store.real, 'getKey', [], { timeoutMs: s.timeoutMs });
  try {
    return s.store.same(fresh);
  } finally {
    fresh?.fill(0);
  }
}

export function ownsSettingsHome(home) {
  return canonicalHomePath(home) === settingsHomeUnder(getWorcaRoot());
}

const settingsHomeUnder = (root) => canonicalHomePath(join(resolve(root || defaultRoot()), '.worca-cc'));

export function movesSettingsHome(from, to) {
  return settingsHomeUnder(from) !== settingsHomeUnder(to);
}

export async function rootChangeCheck(from, to, { env = process.env } = {}) {
  const home = join(resolve(from || defaultRoot()), '.worca-cc');
  const file = vaultFile(home);
  const moves = movesSettingsHome(from, to);
  let key = null;
  if (moves && existsSync(file) && settingsSecretRefs(readSettings()).length) {
    try {
      key = await callStore(await selectOsStore({ env, home }), 'getKey', [], { timeoutMs: storeTimeoutMs(env) });
    } catch { key = null; }
  }
  const strands = (settings) => {
    const refs = settingsSecretRefs(settings);
    if (!moves || !refs.length || !existsSync(file)) return null;
    let entries;
    try { entries = readVaultEntriesSync(file, key)?.entries ?? {}; } catch { return 'unknown'; }
    const holds = ({ ref, field }) => { const e = entries[refId(ref)]; return e?.store === 'settings' && e.field === field; };
    return refs.some(holds) ? 'held' : null;
  };
  return { strands, done: () => { key?.fill(0); } };
}

export function nothingVaulted(home, settings) {
  return !existsSync(vaultFile(home)) && settingsSecretRefs(settings).length === 0;
}

// Why: Another process may have made a vault while the key store was awaited:
// this key would land in the config file as plain text.
export function assertNothingVaulted(settings, reason = 'store-unavailable', { home } = {}) {
  if (!nothingVaulted(stateFor({ home }).home, settings)) throw new SettingsVaultError(reason);
}

const REFERENCE_KEEPING = new Set(['unknown-ref', 'cross-owner']);

export async function vaultForHome({ home, env } = {}) {
  const s = stateFor({ home, env });
  await primeSettingsVault({ home: s.home, env: s.env });
  return s.vault;
}

export async function sealOwnerSecrets(store, items, { nothingVaulted: none, fallbackCodes = null, subject,
  envRefs = false, inFile = false, home, env } = {}) {
  const trimmed = (v) => (typeof v === 'string' ? v.trim() : v);
  const refused = (reason) => new SettingsVaultError(reason, { code: 'VAULT_REF_REFUSED', subject });
  for (const it of items) {
    const v = trimmed(it.value);
    if (!isVaultRef(v) || v === it.current) continue;
    if (!(it.allowRef && it.vaulted)) throw refused('cross-owner');
  }
  // Why: A padded copy of the own reference would not count as a reference: the write would release its entry.
  const echo = (it) => isVaultRef(trimmed(it.value)) && trimmed(it.value) === it.current;
  const values = items.map((it) => (echo(it) ? it.current : it.value));
  const work = [];
  items.forEach((it, i) => {
    const v = trimmed(it.value);
    if (!it.vaulted || typeof v !== 'string' || !v || (envRefs && modelEnvRef(v) !== null) || v === it.current) return;
    work.push(i);
  });
  if (!work.length) return { values, plainFallback: false };
  if (inFile) {
    if (work.some((i) => isVaultRef(trimmed(items[i].value)))) throw refused('cross-owner');
    return { values, plainFallback: false };
  }
  const s = stateFor({ home, env });
  await primeSettingsVault({ home: s.home, env: s.env });
  try {
    if (!s.vault) throw new VaultError('store-unavailable');
    await s.vault.transaction(async (tx) => {
      for (const i of work) {
        const it = items[i];
        const owner = { store, field: it.field };
        let value = trimmed(it.value);
        if (isVaultRef(value)) {
          try { value = await tx.resolve(value, owner); } catch (err) {
            if (err instanceof VaultError && (REFERENCE_KEEPING.has(err.code) || err.code === 'bad-ref')) throw refused('cross-owner');
            throw err;
          }
        }
        values[i] = await tx.put({ ...owner, value });
      }
    });
  } catch (err) {
    if (!(err instanceof VaultError)) throw err;
    if ((!fallbackCodes || fallbackCodes.includes(err.code)) && none()) {
      return { values: items.map((it) => it.value), plainFallback: true, reason: err.code };
    }
    throw new SettingsVaultError(err.code, { subject });
  }
  if (s.last?.state !== 'ready') await primeSettingsVault({ home: s.home, env: s.env });
  return { values, plainFallback: false, sealed: true };
}

export async function sealSettingsSecrets(items, opts = {}) {
  const s = stateFor(opts);
  const r = await sealOwnerSecrets('settings', items, {
    home: s.home, env: s.env, envRefs: true, inFile: !ownsSettingsHome(s.home), nothingVaulted: () => nothingVaulted(s.home, readSettings()),
  });
  return { ...r, home: s.home };
}

export function assertSealedHomeOwnsSettings(home) {
  if (!ownsSettingsHome(home)) throw new SettingsVaultError('root-changed');
}

export function settleSettingsVaultPrime(opts = {}) {
  const s = stateFor(opts);
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ state: 'locked' }), s.timeoutMs + 250);
    timer.unref?.();
  });
  const prime = primeSettingsVault({ home: s.home, env: s.env }).catch(() => ({ state: 'unavailable' }));
  return Promise.race([prime, late]).finally(() => clearTimeout(timer));
}
