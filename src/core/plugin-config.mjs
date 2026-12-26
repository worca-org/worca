import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DIR_NAME_RE, pluginDataDir, pluginsRoot } from './plugins-lock.mjs';
import { writeJsonAtomic } from './json-atomic.mjs';
import { readJsonFileSync } from './json-file.mjs';
import { readJsonToChange } from './json-store.mjs';
import { isVaultRef, ownerField } from './secrets/refs.mjs';
import { noteUnresolved, resolveVaultRefSync } from './secrets/settings-resolver.mjs';
import { isObj } from '../shared/is.mjs';

export const DEFAULT_PROFILE = 'default';

export const PROFILE_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function isValidProfileId(id) {
  return PROFILE_ID_RE.test(String(id ?? ''));
}

function profileId(id) {
  const p = id == null || id === '' ? DEFAULT_PROFILE : String(id);
  if (!isValidProfileId(p)) throw new Error(`invalid profile id "${p}" (lowercase letters, digits and dashes)`);
  return p;
}

const ENVELOPE_FORMAT = 'profiles/1';
const TO_CHANGE = { toChange: true };

function readBuckets(file, { toChange = false } = {}) {
  const raw = toChange ? readJsonToChange(file) : readJsonFileSync(file, {}, { accept: 'record' });
  if (raw.$format === ENVELOPE_FORMAT && isObj(raw.profiles)) {
    return Object.fromEntries(
      Object.entries(raw.profiles).filter(([id, bag]) => isValidProfileId(id) && isObj(bag)),
    );
  }
  return Object.keys(raw).length ? { [DEFAULT_PROFILE]: raw } : {};
}

function readBucket(file, profile, opts) {
  const b = readBuckets(file, opts)[profile];
  return b && typeof b === 'object' && !Array.isArray(b) ? b : {};
}

function writeBucket(file, profile, bucket, opts) {
  const all = readBuckets(file, TO_CHANGE);
  all[profile] = bucket;
  writeJsonAtomic(file, { $format: ENVELOPE_FORMAT, profiles: all }, opts);
}

async function storeVault() {
  const { secretVaultEnabled, vaultInUse } = await import('./secrets/flag.mjs');
  // Why: A vault turned off can still hold old keys: without it here, a removed key would stay in it for good.
  if (!vaultInUse()) return null;
  const m = await import('./secrets/store-vault.mjs');
  return { ...m, sealing: secretVaultEnabled() };
}

const secretField = (name, profile, key) => ownerField([name, profile, key]);

const bucketRefs = (name, profile, bag) => Object.entries(bag)
  .filter(([, v]) => isVaultRef(v)).map(([k, v]) => ({ ref: v, field: secretField(name, profile, k), profile, key: k }));

const isEnvRef = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && typeof v.$env === 'string';
const isSetMarker = (v) => !!v && typeof v === 'object' && v.set === true && Object.keys(v).length === 1;

function files(name) {
  const dir = pluginDataDir(name);
  return {
    config: join(dir, 'config.json'),
    secrets: join(dir, 'secrets.json'),
    state: join(dir, 'state.json'),
    profiles: join(dir, 'profiles.json'),
    ticketUpdates: join(dir, 'ticket-updates.json'),
  };
}

export function configStamp(name) {
  const f = files(name);
  return [f.profiles, f.config, f.secrets].map((p) => { try { const s = statSync(p); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; } }).join('|');
}

export function listProfiles(name, { toChange = false } = {}) {
  const file = files(name).profiles;
  const raw = toChange ? readJsonToChange(file, { holds: (v) => Array.isArray(v.profiles ?? []) })
    : readJsonFileSync(file, {}, { accept: 'record' });
  const list = Array.isArray(raw.profiles) ? raw.profiles : [];
  return list
    .filter((p) => p && isValidProfileId(p.id))
    .map((p) => ({ id: String(p.id), label: String(p.label || p.id) }));
}

export function listProfileIds(name) {
  return listProfiles(name).map((p) => p.id);
}

export function createProfile(name, id, label) {
  const pid = profileId(id);
  if (pid === DEFAULT_PROFILE) throw new Error(`profile id "${DEFAULT_PROFILE}" is reserved`);
  const list = listProfiles(name, TO_CHANGE);
  const at = list.findIndex((p) => p.id === pid);
  const entry = { id: pid, label: String(label || (at >= 0 ? list[at].label : pid)) };
  if (at >= 0) list[at] = entry;
  else list.push(entry);
  writeJsonAtomic(files(name).profiles, { profiles: list });
  return entry;
}

export async function deleteProfile(name, id) {
  const pid = profileId(id);
  if (pid === DEFAULT_PROFILE) throw new Error(`profile id "${DEFAULT_PROFILE}" is reserved; its bucket backs every profile-less read`);
  const vault = await storeVault();
  const f = files(name);
  // Why: Read every file before the first write: one that cannot be read would stop this
  // half-way and leave the keys of a profile that no list shows any more.
  const roster = listProfiles(name, TO_CHANGE);
  const bags = [[f.config, undefined], [f.secrets, { mode: 0o600 }], [f.state, undefined], [f.ticketUpdates, undefined]]
    .map(([file, opts]) => ({ file, opts, all: readBuckets(file, TO_CHANGE) }));
  const dropped = vault ? bucketRefs(name, pid, readBucket(f.secrets, pid)) : [];
  writeJsonAtomic(f.profiles, { profiles: roster.filter((p) => p.id !== pid) });
  for (const { file, opts, all } of bags) {
    if (!(pid in all)) continue;
    delete all[pid];
    writeJsonAtomic(file, { $format: ENVELOPE_FORMAT, profiles: all }, opts);
  }
  if (dropped.length) {
    await vault.releaseStoreRefs('plugin', dropped, { stillReferenced: (ref) => heldRef(name, ref), graceMs: vault.LOCKLESS_GRACE_MS,
      scope: (field) => field.startsWith(`${name}/`) });
  }
  return { ok: true };
}

export function pluginSecretRefs(name, { strict = false } = {}) {
  return Object.entries(readBuckets(files(name).secrets, { toChange: strict })).flatMap(([pid, bag]) => bucketRefs(name, pid, bag));
}

export function storedSecretKeys(name, profile) {
  const bag = readBucket(files(name).secrets, profileId(profile));
  return Object.keys(bag).filter((k) => isVaultRef(bag[k]));
}

export function pluginSecretLiterals(name) {
  return Object.entries(readBuckets(files(name).secrets)).flatMap(([profile, bag]) => Object.entries(bag)
    .filter(([, v]) => typeof v === 'string' && v && !isVaultRef(v))
    .map(([key, value]) => ({ profile, key, field: secretField(name, profile, key), value })));
}

export function swapPluginSecretLiterals(name, swaps, { beforeWrite = () => {} } = {}) {
  const file = files(name).secrets;
  const raw = rawText(file);
  const all = readBuckets(file);
  const adopted = [];
  for (const sw of swaps) {
    const bag = Object.hasOwn(all, sw.profile) ? all[sw.profile] : null;
    if (!bag || !Object.hasOwn(bag, sw.key) || bag[sw.key] !== sw.value) continue;
    bag[sw.key] = sw.ref;
    adopted.push(sw);
  }
  if (!adopted.length) return { adopted };
  beforeWrite();
  return writeUnlessStale(file, all, raw) ? { adopted } : { adopted: [] };
}

export function restorePluginSecretRefs(name, swaps) {
  const file = files(name).secrets;
  const raw = rawText(file);
  const all = readBuckets(file);
  let restored = 0;
  for (const sw of swaps) {
    const bag = Object.hasOwn(all, sw.profile) ? all[sw.profile] : null;
    if (!bag || !Object.hasOwn(bag, sw.key) || bag[sw.key] !== sw.ref) continue;
    bag[sw.key] = sw.value;
    restored++;
  }
  if (!restored) return { restored: 0 };
  return { restored: writeUnlessStale(file, all, raw) ? restored : 0 };
}

const STALE = Symbol('stale plugin secrets');
const rawText = (file) => { try { return readFileSync(file, 'utf8'); } catch { return null; } };

// Why: Check at the rename, not before the write: a save that lands while the temp file is written would be lost.
function writeUnlessStale(file, all, raw) {
  try {
    writeJsonAtomic(file, { $format: ENVELOPE_FORMAT, profiles: all }, { mode: 0o600, beforeRename: () => { if (rawText(file) !== raw) throw STALE; } });
  } catch (err) {
    if (err === STALE) return false;
    throw err;
  }
  return true;
}

export function installedPluginNames() {
  try {
    return readdirSync(pluginsRoot(), { withFileTypes: true }).filter((d) => d.isDirectory() && DIR_NAME_RE.test(d.name)).map((d) => d.name);
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
}

// Why: Without strict, a secrets.json that cannot be read counts as naming
// no key, and the vault may delete a key in use.
const heldRef = (name, ref) => pluginSecretRefs(name, { strict: true }).some((r) => r.ref === ref);

export function readPluginConfig(name, configSchema = [], profile) {
  const pid = profileId(profile);
  const f = files(name);
  const raw = { ...readBucket(f.config, pid), ...readBucket(f.secrets, pid) };
  const out = {};
  for (const field of configSchema) {
    let v = raw[field.key];
    if (v === undefined || v === null || v === '') v = field.default ?? null;
    if (isEnvRef(v)) v = process.env[v.$env] ?? null;
    else if (field.secret && typeof v === 'string' && isVaultRef(v.trim())) {
      const owner = secretField(name, pid, field.key);
      const r = resolveVaultRefSync(v.trim(), { store: 'plugin', field: owner });
      if (r.code) noteUnresolved(owner, r.code);
      v = r.code ? null : r.value;
    }
    out[field.key] = v;
  }
  return out;
}

export async function writePluginConfig(name, configSchema = [], values = {}, profile) {
  const pid = profileId(profile);
  const f = files(name);
  const secretKeys = new Set(configSchema.filter((x) => x && x.secret).map((x) => x.key));
  const input = Object.entries(values && typeof values === 'object' ? values : {});
  const vault = await storeVault();
  const sealed = new Map();
  let recheck = () => {};
  if (vault?.sealing) {
    const typed = input.filter(([k, v]) => secretKeys.has(k) && typeof v === 'string' && v);
    readBucket(f.config, pid, TO_CHANGE);
    const current = readBucket(f.secrets, pid, TO_CHANGE);
    const r = await vault.sealStoreSecrets('plugin', typed.map(([k, v]) => ({ field: secretField(name, pid, k), value: v, current: current[k] })),
      { nothingVaulted: () => pluginSecretRefs(name).length === 0, subject: 'The secret' });
    typed.forEach(([k], i) => sealed.set(k, r.values[i]));
    recheck = r.recheck;
  }
  // Why: An await between here and the last write would undo what another save writes meanwhile.
  recheck();
  const config = readBucket(f.config, pid, TO_CHANGE);
  const secrets = readBucket(f.secrets, pid, TO_CHANGE);
  const before = vault ? bucketRefs(name, pid, secrets) : [];
  for (const [k, v] of input) {
    if (v === undefined || isSetMarker(v)) continue;
    const bucket = secretKeys.has(k) ? secrets : config;
    const other = secretKeys.has(k) ? config : secrets;
    // Why: A field that turns secret would leave its old value in config.json; the other way, the old secret would win.
    delete other[k];
    if (v === null) delete bucket[k];
    else bucket[k] = sealed.has(k) ? sealed.get(k) : v;
  }
  writeBucket(f.config, pid, config);
  writeBucket(f.secrets, pid, secrets, { mode: 0o600 });
  if (vault) {
    const dropped = vault.refsDropped(before, bucketRefs(name, pid, secrets));
    if (dropped.length) {
      await vault.releaseStoreRefs('plugin', dropped, { stillReferenced: (ref) => heldRef(name, ref), graceMs: vault.LOCKLESS_GRACE_MS,
      scope: (field) => field.startsWith(`${name}/`) });
    }
  }
  return { ok: true };
}

export function redactedConfig(name, configSchema = [], profile) {
  const pid = profileId(profile);
  const f = files(name);
  const config = readBucket(f.config, pid);
  const secrets = readBucket(f.secrets, pid);
  const out = {};
  for (const field of configSchema) {
    if (field.secret) out[field.key] = { set: secrets[field.key] !== undefined };
    else out[field.key] = config[field.key] ?? field.default ?? null;
  }
  return out;
}

export function readPluginState(name, profile) {
  return readBucket(files(name).state, profileId(profile));
}

export function writePluginState(name, patch = {}, profile) {
  const pid = profileId(profile);
  const f = files(name);
  const next = { ...readBucket(f.state, pid, TO_CHANGE), ...(patch && typeof patch === 'object' ? patch : {}) };
  writeBucket(f.state, pid, next);
  return next;
}

export function readTicketUpdates(name, profile, sourceId) {
  const bucket = readBucket(files(name).ticketUpdates, profileId(profile));
  const sid = String(sourceId ?? '');
  const rec = Object.hasOwn(bucket, sid) ? bucket[sid] : null;
  return isObj(rec) ? rec : null;
}

export function writeTicketUpdates(name, profile, sourceId, record) {
  const pid = profileId(profile);
  const sid = String(sourceId ?? '');
  if (!sid) throw new Error('a task source id is required');
  if (!isObj(record)) throw new Error('a ticket updates record must be an object');
  const file = files(name).ticketUpdates;
  writeBucket(file, pid, { ...readBucket(file, pid, TO_CHANGE), [sid]: record });
  return { ok: true };
}
