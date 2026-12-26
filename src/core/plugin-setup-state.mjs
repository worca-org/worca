import { readPluginConfig, listProfileIds, storedSecretKeys } from './plugin-config.mjs';
import { brokerEnabled } from './broker-client.mjs';

const empty = (v) => v === undefined || v === null || v === '';
function missingKeys(name, schema, profile) {
  const values = readPluginConfig(name, schema, profile);
  const saved = new Set(storedSecretKeys(name, profile));
  return schema.filter((f) => f.required && empty(values[f.key]) && !saved.has(f.key)).map((f) => f.key);
}

export function pluginSetupState(name, manifest, { broker = brokerEnabled() } = {}) {
  const missing = [];
  const noProfiles = [];
  for (const s of manifest?.taskSources || []) {
    const schema = s.configSchema || [];
    if (!s.multiProfile) {
      const keys = missingKeys(name, schema);
      if (keys.length) missing.push({ kind: 'taskSource', id: s.id, keys });
      continue;
    }
    const profiles = listProfileIds(name);
    if (!profiles.length) { noProfiles.push(s.id); continue; }
    for (const profile of profiles) {
      const keys = missingKeys(name, schema, profile);
      if (keys.length) missing.push({ kind: 'taskSource', id: s.id, profile, keys });
    }
  }
  for (const c of manifest?.chatChannels || []) {
    const keys = missingKeys(name, c.configSchema || []);
    if (keys.length) missing.push({ kind: 'chatChannel', id: c.id, keys });
  }
  if (!broker && (manifest?.modelSecrets || []).length) {
    const keys = missingKeys(name, manifest.modelSecrets.map((f) => ({ key: f.key, secret: true, required: true })));
    if (keys.length) missing.push({ kind: 'modelSecrets', id: 'modelSecrets', keys });
  }
  return { ok: !missing.length && !noProfiles.length, missing, noProfiles };
}

export function pluginHasSettings(manifest, { broker = brokerEnabled() } = {}) {
  const fields = (x) => Array.isArray(x?.configSchema) && x.configSchema.length > 0;
  if ((manifest?.taskSources || []).some(fields)) return true;
  if ((manifest?.chatChannels || []).some(fields)) return true;
  return !broker && (manifest?.modelSecrets || []).length > 0;
}
