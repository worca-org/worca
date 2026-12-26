import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { realOnDisk } from '../fs-scope.mjs';
import { isWsl } from '../system-proxy.mjs';
import { WRAPPED_KEY_FILE } from './files.mjs';
import { keyringOsStore, loadKeyring } from './keyring-backend.mjs';
import { VaultError } from './refs.mjs';
import { dpapiOsStore, findPowershell, runWithInput } from './wsl-dpapi.mjs';

export const TEST_OS_STORE_ENV = 'WORCA_TEST_OS_STORE';
export const TEST_STORE_TIMEOUT_ENV = 'WORCA_TEST_STORE_TIMEOUT_MS';

export const STORE_TIMEOUT_MS = 10_000;

export const BACKEND_LABELS = Object.freeze({
  keychain: 'macOS Keychain',
  'credential-manager': 'Windows Credential Manager',
  'secret-service': 'Secret Service',
  'wsl-dpapi': 'Windows DPAPI (WSL2)',
  none: 'No OS key store',
  fake: 'test store',
});

const SERVICE = 'worca-cc';

const FAKE_URL = new URL('../../../test/helpers/os-store-fake.mjs', import.meta.url);

export function unavailableOsStore() {
  const fail = async () => { throw Object.assign(new Error('no OS key store'), { code: 'unavailable' }); };
  return { kind: 'none', label: BACKEND_LABELS.none, getKey: fail, setKey: fail, probe: fail, deleteKey: fail };
}

export const canonicalHomePath = (p) => realOnDisk(p);

function homeHash(home, platform) {
  let canonical = canonicalHomePath(home);
  if (platform === 'win32') canonical = canonical.toLowerCase();
  // Why: Any other input or hash here names another key item: every existing vault becomes unreadable.
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export function osItemName(home, { platform = process.platform } = {}) {
  return { service: SERVICE, account: 'vault-key-' + homeHash(home, platform) };
}

export function osProbeItemName(home, { platform = process.platform } = {}) {
  return { service: SERVICE, account: 'vault-probe-' + homeHash(home, platform) };
}

export function storeTimeoutMs(env = process.env) {
  if (!env.NODE_TEST_CONTEXT) return STORE_TIMEOUT_MS;
  const n = Number(env[TEST_STORE_TIMEOUT_ENV]);
  if (!env[TEST_STORE_TIMEOUT_ENV] || !Number.isFinite(n)) return STORE_TIMEOUT_MS;
  return Math.min(STORE_TIMEOUT_MS, Math.max(50, Math.round(n)));
}

function productionDeps(env) {
  return {
    platform: process.platform,
    isWsl: () => isWsl(env, readFile),
    loadKeyring: () => loadKeyring(),
    findPowershell: () => findPowershell(),
    run: runWithInput,
    existsWrapped: (home) => {
      try { lstatSync(join(home, WRAPPED_KEY_FILE)); return true; } catch { return false; }
    },
  };
}

async function probeSecretService(store, timeoutMs) {
  try {
    store.prime(await callStore(store, 'getKey', [], { timeoutMs }));
    return true;
  } catch (err) {
    return err?.code === 'store-locked';
  }
}

const labelled = (store) => Object.assign(store, { label: BACKEND_LABELS[store.kind] });

const keyringStores = new WeakMap();
function sharedKeyringStore(keyring, item, kind, probeItem) {
  let byItem = keyringStores.get(keyring);
  if (!byItem) keyringStores.set(keyring, (byItem = new Map()));
  const id = `${kind}\0${item.service}\0${item.account}`;
  let store = byItem.get(id);
  if (!store) byItem.set(id, (store = labelled(keyringOsStore({ keyring, item, kind, probeItem }))));
  return store;
}

async function realSelect(d, home, env) {
  const item = osItemName(home, { platform: d.platform });
  const probeItem = osProbeItemName(home, { platform: d.platform });
  const timeoutMs = storeTimeoutMs(env);
  const dpapi = () => {
    const powershell = d.findPowershell();
    return powershell ? labelled(dpapiOsStore({ home, powershell, run: d.run })) : unavailableOsStore();
  };
  if (d.platform === 'darwin' || d.platform === 'win32') {
    const keyring = d.loadKeyring();
    if (!keyring) return unavailableOsStore();
    return sharedKeyringStore(keyring, item, d.platform === 'darwin' ? 'keychain' : 'credential-manager', probeItem);
  }
  if (d.platform !== 'linux') return unavailableOsStore();
  const wsl = await d.isWsl();
  if (wsl && d.existsWrapped(home)) return dpapi();
  const keyring = d.loadKeyring();
  if (keyring) {
    const store = sharedKeyringStore(keyring, item, 'secret-service', probeItem);
    if (await probeSecretService(store, timeoutMs)) return store;
  }
  return wsl ? dpapi() : unavailableOsStore();
}

export async function selectOsStore({ env = process.env, home, deps } = {}) {
  const statePath = env[TEST_OS_STORE_ENV];
  if (statePath && isAbsolute(statePath) && env.NODE_TEST_CONTEXT) {
    let mod;
    try {
      mod = await import(FAKE_URL.href);
    } catch (err) {
      if (err?.code === 'ERR_MODULE_NOT_FOUND' && err.url === FAKE_URL.href) return unavailableOsStore();
      throw err;
    }
    const h = home ?? worcaHome();
    return mod.fileFakeOsStore(statePath, { item: osItemName(h), probeItem: osProbeItemName(h) });
  }
  if (env.NODE_TEST_CONTEXT && !deps) return unavailableOsStore();
  return realSelect({ ...productionDeps(env), ...deps }, home ?? worcaHome(), env);
}

const TIMEOUT = Symbol('timeout');

const PROBE_CODES = new Set(['probe-mismatch', 'probe-missing', 'probe-delete']);

function mapStoreError(err, op) {
  if (err?.code === 'exists') return new VaultError('store-locked', { reason: 'exists' });
  if (PROBE_CODES.has(err?.code)) return new VaultError('store-unavailable', { reason: err.code });
  const locked = err?.code === 'locked';
  if (op === 'probe') return new VaultError(locked ? 'store-locked' : 'store-unavailable', { reason: locked ? 'locked' : 'unavailable' });
  return new VaultError(locked ? 'store-locked' : 'store-unavailable');
}

export async function callStore(store, op, args = [], { timeoutMs = STORE_TIMEOUT_MS, fresh = false } = {}) {
  const ac = new AbortController();
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(TIMEOUT), timeoutMs); });
  let result;
  try {
    result = await Promise.race([Promise.resolve().then(() => store[op](...args, fresh ? { signal: ac.signal, fresh: true } : { signal: ac.signal })), timeout]);
  } catch (err) {
    throw mapStoreError(err, op);
  } finally {
    clearTimeout(timer);
  }
  if (result === TIMEOUT) {
    ac.abort();
    throw new VaultError('store-locked', { reason: 'timeout' });
  }
  if (op === 'getKey' && result !== null && !(Buffer.isBuffer(result) && result.length === 32)) throw new VaultError('store-unavailable');
  return result;
}
