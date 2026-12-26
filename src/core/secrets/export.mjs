import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLock } from '../metrics/lock.mjs';
import { UnreadableJsonError, readJsonToChange } from '../json-store.mjs';
import { McpStoreError, mcpSecretRefs, restoreMcpSecretRefs } from '../mcp/store.mjs';
import { installedPluginNames, pluginSecretRefs, restorePluginSecretRefs } from '../plugin-config.mjs';
import { worcaHome } from '../projects.mjs';
import { NT_HASH_FIELD, proxyLoginFile, restoreProxyLoginRef, storedLogin, storedRef } from '../proxy-credentials.mjs';
import { restoreSettingsSecretRefs, secretVaultSettingOn, setSecretVaultEnabled, settingsToChange } from '../settings.mjs';
import { processAlive, readUiInstance } from '../ui-instance.mjs';
import { PROXY_KEY_NAME, mcpKeyName, pluginKeyName, settingsKeyName } from '../../shared/secrets-notice.mjs';
import { crashPoint, setCrashStore } from './crash-point.mjs';
import { MIGRATE_LOCK_FILE } from './files.mjs';
import { ackNotice, readNotice } from './notice.mjs';
import { BACKEND_LABELS, storeTimeoutMs } from './os-store.mjs';
import { VaultError, isVaultRef, refId } from './refs.mjs';
import { settingsSecretSlots } from './settings-resolver.mjs';
import { ownsSettingsHome, primedVaultStore, vaultForHome } from './settings-vault.mjs';
import { createVault, deleteVault, entryDigest, inspectVault, vaultFile } from './vault.mjs';

export const EXPORT_LOCK_WAIT_MS = 5_000;

const zero = () => ({ settings: 0, mcp: 0, plugin: 0, proxy: 0 });
const labelOf = (store) => store?.label ?? BACKEND_LABELS[store?.kind] ?? BACKEND_LABELS.none;

function storeRefs(home, ownsSettings, held = () => false) {
  const out = [];
  for (const slot of settingsSecretSlots(settingsToChange())) {
    if (isVaultRef(slot.value) && (ownsSettings || held(slot.value, slot.field))) out.push({ store: 'settings', ref: slot.value, field: slot.field, name: settingsKeyName(slot), path: slot.path, modelId: slot.modelId });
  }
  for (const r of mcpSecretRefs({ strict: true })) out.push({ store: 'mcp', ref: r.ref, field: r.field, name: mcpKeyName(r) });
  for (const name of installedPluginNames()) {
    for (const r of pluginSecretRefs(name, { strict: true })) out.push({ store: 'plugin', ref: r.ref, field: r.field, name: pluginKeyName({ name, profile: r.profile, key: r.key }), plugin: name, profile: r.profile, key: r.key });
  }
  readJsonToChange(proxyLoginFile(home));
  const proxy = storedRef(home);
  if (proxy) out.push({ store: 'proxy', ref: proxy, field: NT_HASH_FIELD, name: PROXY_KEY_NAME });
  return out;
}

function serverRunning() {
  const inst = readUiInstance();
  return !!inst?.pid && processAlive(inst.pid);
}

async function finish(home) {
  if (existsSync(vaultFile(home))) throw new VaultError('changed');
  let setting = 'unchanged';
  if (secretVaultSettingOn()) { await setSecretVaultEnabled(false); setting = 'off'; }
  const n = readNotice({ home });
  if (n) await ackNotice({ home, id: n.id, held: true });
  return setting;
}

export async function exportSecrets({ home, env, store, confirm = async () => false, lockWaitMs = EXPORT_LOCK_WAIT_MS, log = () => {} } = {}) {
  const h = home ?? worcaHome();
  const e = env ?? process.env;
  const timeoutMs = storeTimeoutMs(e);
  const restored = zero();
  const files = [];
  const result = (outcome, extra = {}) => ({ outcome, restored: { ...restored }, files: [...files], keyRemoved: false, setting: 'unchanged', ...extra });
  const refused = (reason, extra = {}) => result('refused', { reason, ...extra });
  const say = (line) => { try { log(line); } catch {} };
  const owns = ownsSettingsHome(h);

  try {
    if (!existsSync(vaultFile(h))) return await noVault({ h, e, store, owns, timeoutMs, confirm, lockWaitMs, result, refused });

    const s = store ?? await primedVaultStore({ home: h, env: e });
    const first = await inspectVault({ home: h, store: s, timeoutMs });
    if (first.present && !first.readable) return refused(first.code ?? 'store-unavailable');
    storeRefs(h, owns);
    if (serverRunning()) return refused('server-running');
    if (!(await confirm())) return result('cancelled');

    return await withMigrateLock(h, lockWaitMs, refused, async () => {
      // Why: An app that started during the confirm can save a reference into the vault that is deleted here.
      if (serverRunning()) return refused('server-running');
      return underLock({ h, e, s, store, owns, timeoutMs, restored, files, result, refused, say });
    });
  } catch (err) {
    if (err instanceof VaultError) return refused(err.code);
    if (err instanceof UnreadableJsonError || (err instanceof McpStoreError && err.status === 409)) return refused('file-unreadable', { message: err.message });
    throw err;
  }
}

async function withMigrateLock(h, lockWaitMs, refused, fn) {
  let release;
  try {
    release = await acquireLock(join(h, MIGRATE_LOCK_FILE), { timeoutMs: lockWaitMs, mode: 0o600 });
  } catch (err) {
    if (err?.code === 'LOCK_TIMEOUT') return refused('lock-busy');
    throw err;
  }
  try {
    setCrashStore('export');
    return await fn();
  } finally {
    setCrashStore(null);
    await release();
  }
}

async function noVault({ h, e, store, owns, timeoutMs, confirm, lockWaitMs, result, refused }) {
  const unresolvedOf = () => {
    const left = storeRefs(h, owns);
    return left.length ? refused('unresolved', { unresolved: [...new Set(left.map((r) => r.name))] }) : null;
  };
  const first = unresolvedOf();
  if (first) return first;
  if (!secretVaultSettingOn()) return result('nothing');
  if (serverRunning()) return refused('server-running');
  if (!(await confirm({ nothingVaulted: true }))) return result('cancelled');
  return withMigrateLock(h, lockWaitMs, refused, async () => {
    if (serverRunning()) return refused('server-running');
    if (existsSync(vaultFile(h))) return refused('changed');
    const again = unresolvedOf();
    if (again) return again;
    let s = null;
    let r;
    try {
      s = store ?? await primedVaultStore({ home: h, env: e });
      r = await deleteVault({ home: h, store: s, snapshot: new Map(), storeTimeoutMs: timeoutMs });
    } catch (err) {
      if (!(err instanceof VaultError) || err.code === 'lock-busy') throw err;
      r = { keyRemoved: false, keyError: err.code };
    }
    const noStore = !s || s.kind === 'none';
    return result('key-removed', {
      keyRemoved: !!r.keyRemoved, ...(r.keyError && !noStore ? { keyError: r.keyError } : {}),
      setting: await finish(h), ...(noStore ? {} : { label: labelOf(s) }),
    });
  });
}

async function underLock({ h, e, s, store, owns, timeoutMs, restored, files, result, refused, say }) {
  const vault = store ? createVault({ home: h, store, storeTimeoutMs: timeoutMs }) : await vaultForHome({ home: h, env: e });
  if (!vault) return refused('store-unavailable');

  const { snapshot, values } = await vault.transaction(async (tx) => {
    const snap = new Map();
    const byRef = new Map();
    for (const entry of await tx.list()) {
      const value = await tx.resolve(entry.ref, entry);
      snap.set(refId(entry.ref), entryDigest({ ...entry, value }));
      byRef.set(entry.ref, { store: entry.store, field: entry.field, value });
    }
    return { snapshot: snap, values: byRef };
  });
  // Why: A reference pasted into another setting must not hand out the secret it was made for.
  const own = (r) => { const v = values.get(r.ref); return v && v.store === r.store && v.field === r.field ? v.value : null; };
  const held = (ref, field) => own({ store: 'settings', ref, field }) !== null;
  const refs = storeRefs(h, owns, held);
  const unresolved = refs.filter((r) => own(r) === null);
  if (unresolved.length) return refused('unresolved', { unresolved: [...new Set(unresolved.map((r) => r.name))] });

  const settings = refs.filter((r) => r.store === 'settings');
  if (settings.length) {
    restored.settings = (await restoreSettingsSecretRefs(settings.map((r) => ({ path: r.path, modelId: r.modelId, ref: r.ref, value: own(r) })))).restored;
    if (restored.settings) files.push('settings');
  }
  if (refs.some((r) => r.store === 'mcp')) {
    const m = await restoreMcpSecretRefs(async (items) => items.map((it) => own({ store: 'mcp', ...it })));
    restored.mcp = m.restored;
    if (m.restored) files.push('mcp');
  }
  for (const name of new Set(refs.filter((r) => r.store === 'plugin').map((r) => r.plugin))) {
    const swaps = refs.filter((r) => r.store === 'plugin' && r.plugin === name).map((r) => ({ profile: r.profile, key: r.key, ref: r.ref, value: own(r) }));
    const n = restorePluginSecretRefs(name, swaps).restored;
    restored.plugin += n;
    if (n) files.push(`plugin:${name}`);
  }
  const proxy = refs.find((r) => r.store === 'proxy');
  if (proxy) {
    const login = storedLogin({ home: h });
    if (login && login.ntHash === proxy.ref && restoreProxyLoginRef({ home: h, id: login.id, ref: proxy.ref, value: own(proxy) })) {
      restored.proxy = 1;
      files.push('proxy');
    }
  }
  crashPoint('after-restore');

  // Why: A slot can still hold its reference (a login file open to others is
  // not restored): its secret would go with the vault.
  const after = storeRefs(h, owns, held);
  if (after.length) return refused('changed');
  const total = Object.values(restored).reduce((a, b) => a + b, 0);
  say(`[worca] vault: ${total} saved secrets written back to the config file`);

  const del = await deleteVault({ home: h, store: s, snapshot, storeTimeoutMs: timeoutMs });
  if (del.keyError) return result('exported', { keyRemoved: false, keyError: del.keyError, label: labelOf(s) });
  return result('exported', { keyRemoved: del.keyRemoved, setting: await finish(h), label: labelOf(s) });
}
