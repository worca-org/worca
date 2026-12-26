import { statSync } from 'node:fs';
import { isVaultRef, refId } from './refs.mjs';

const PROVIDER_FIELDS = new Set([
  'providers.openai.apiKey', 'providers.anthropic.apiKey', 'providers.copilot.githubToken', 'providers.openrouter.apiKey',
  'providers.speech.stt.apiKey', 'providers.speech.tts.apiKey', 'providers.images.apiKey', 'providers.sound.apiKey',
]);
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function settingsSecretField(kind, ...parts) {
  const field = [kind, ...parts].join('.');
  if (kind === 'providers' && PROVIDER_FIELDS.has(field)) return field;
  if (kind === 'models' && parts.length === 2) {
    if (parts[0] === 'upstream' && parts[1] === 'apiKey') return field;
    if (parts[0] === 'env' && ENV_KEY_RE.test(parts[1])) return field;
  }
  throw new Error(`unknown settings secret field ${JSON.stringify(field)}`);
}

let reader = null;
let watched = null;
let seen;
let cache = null;
let staleHook = null;
let decrypts = 0;

function signature(file) {
  try {
    const s = statSync(file, { bigint: true });
    return `${s.ino}:${s.size}:${s.mtimeNs}`;
  } catch {
    return 'none';
  }
}

export function installSettingsVaultReader({ file, read }) {
  reader = { file, read };
  watched = file;
  cache = null;
}

export function clearSettingsVaultReader({ file } = {}) {
  reader = null;
  cache = null;
  if (file) watched = file;
  seen = watched ? signature(watched) : undefined;
}

export function watchSettingsVaultFile(file, hook) {
  if (reader) return;
  watched = file;
  // Why: The current signature here would hide a vault made since the caller looked: its keys would read as empty.
  seen = 'none';
  staleHook = hook;
}

export function onSettingsVaultStale(fn) {
  staleHook = fn;
}

export function resolveVaultRefSync(ref, { store, field } = {}) {
  if (!isVaultRef(ref)) return { code: 'bad-ref' };
  if (!reader) {
    if (watched && staleHook) {
      const sig = signature(watched);
      // Why: Without this check every read of a locked secret asks the OS key store: endless unlock prompts.
      if (sig !== seen) {
        seen = sig;
        try { staleHook(); } catch {}
      }
    }
    return { code: 'locked' };
  }
  const sig = signature(reader.file);
  if (!cache || cache.sig !== sig) {
    cache = null;
    let r;
    try { r = reader.read(); } catch (err) { return { code: err?.code ?? 'tampered' }; }
    if (r) decrypts++;
    cache = { sig, entries: r ? r.entries : {} };
  }
  const id = refId(ref);
  const e = Object.hasOwn(cache.entries, id) ? cache.entries[id] : null;
  if (!e) return { code: 'unknown-ref' };
  if (e.store !== store || e.field !== field) return { code: 'cross-owner' };
  return { value: e.value };
}

export function resolveSettingsRef(ref, field) {
  return resolveVaultRefSync(ref, { store: 'settings', field });
}

export function resolveSettingsSecretSync(value, field) {
  if (!isVaultRef(value)) return value;
  const r = resolveSettingsRef(value, field);
  return r.value ?? '';
}

export function settingsVaultState() {
  const file = reader?.file ?? watched;
  return { loaded: !!reader, generation: file ? signature(file) : 'none' };
}

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

export function settingsSecretSlots(settings) {
  const out = [];
  const p = obj(settings?.providers);
  const provider = (path, value) => out.push({ value, field: path.join('.'), path });
  for (const name of ['openai', 'anthropic', 'openrouter', 'images', 'sound']) provider(['providers', name, 'apiKey'], obj(p[name]).apiKey);
  provider(['providers', 'copilot', 'githubToken'], obj(p.copilot).githubToken);
  provider(['providers', 'speech', 'stt', 'apiKey'], obj(obj(p.speech).stt).apiKey);
  provider(['providers', 'speech', 'tts', 'apiKey'], obj(obj(p.speech).tts).apiKey);
  (Array.isArray(settings?.models) ? settings.models : []).forEach((m, i) => {
    const modelId = obj(m).id;
    out.push({ value: obj(obj(m).upstream).apiKey, field: 'models.upstream.apiKey', path: ['models', i, 'upstream', 'apiKey'], modelId });
    for (const [k, v] of Object.entries(obj(obj(m).env))) {
      if (ENV_KEY_RE.test(k)) out.push({ value: v, field: `models.env.${k}`, path: ['models', i, 'env', k], modelId });
    }
  });
  return out;
}

export function settingsSecretRefs(settings) {
  return settingsSecretSlots(settings).filter((s) => isVaultRef(s.value)).map((s) => ({ ref: s.value, field: s.field }));
}

export function refsDropped(before, after) {
  const kept = new Set(after.map((r) => r.ref));
  return before.filter((r) => !kept.has(r.ref));
}

const noted = new Set();

export function noteUnresolved(field, code, log = (line) => console.warn(line)) {
  const key = `${field}\n${code}`;
  if (noted.has(key)) return;
  noted.add(key);
  log(`[worca] vault: the saved secret ${field} cannot be read (${code})`);
}

export function settingsResolverStats() {
  return { decrypts };
}
