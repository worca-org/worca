import { enabledPlugins } from './plugins-lock.mjs';
import { pluginManifest } from './plugin-manifest-read.mjs';
import { readPluginConfig, redactedConfig } from './plugin-config.mjs';

export function allPluginModels() {
  const out = [];
  for (const name of enabledPlugins()) {
    const { manifest } = pluginManifest(name);
    if (!manifest) continue;
    for (const m of manifest.models) {
      const secrets = Object.values(m.env ?? {})
        .filter((v) => v && typeof v === 'object')
        .map((v) => v.secret);
      if (m.upstream && m.upstream.apiKeySecret) secrets.push(m.upstream.apiKeySecret);
      out.push({
        plugin: name, id: m.id, label: m.label, efforts: [...m.efforts],
        ...(m.engine ? { engine: m.engine } : {}),
        ...(m.env ? { env: m.env } : {}),
        ...(m.cost ? { cost: m.cost } : {}),
        ...(m.upstream ? { upstream: m.upstream } : {}),
        secrets: [...new Set(secrets)],
      });
    }
  }
  return out;
}

export function listPluginModels() {
  const out = [];
  const seen = new Map();
  for (const m of allPluginModels()) {
    const lc = m.id.toLowerCase();
    const winner = seen.get(lc);
    if (winner) {
      console.warn(`[worca] plugin "${m.plugin}": model id ${JSON.stringify(m.id)} already provided by plugin "${winner}"; dropped`);
      continue;
    }
    seen.set(lc, m.plugin);
    out.push(m);
  }
  return out;
}

export function modelSecretsSchema(name) {
  const { manifest } = pluginManifest(name);
  return (manifest?.modelSecrets ?? []).map((f) => ({
    key: f.key, type: 'text', label: f.label,
    secret: true, required: false, default: null, help: null, options: [],
  }));
}

export function pluginModelSecretStatus(name) {
  const schema = modelSecretsSchema(name);
  if (!schema.length) return [];
  try {
    const red = redactedConfig(name, schema);
    return schema.map((f) => ({ key: f.key, label: f.label, set: red[f.key]?.set === true }));
  } catch {
    return schema.map((f) => ({ key: f.key, label: f.label, set: false }));
  }
}

export function pluginUpstream(model, { withSecrets = true } = {}) {
  const us = model?.upstream;
  if (!us || !us.apiKeySecret) return us;
  const { apiKeySecret, ...rest } = us;
  if (!withSecrets) return rest;
  let secrets = {};
  try { secrets = readPluginConfig(model.plugin, modelSecretsSchema(model.plugin)); } catch { secrets = {}; }
  const value = secrets[apiKeySecret];
  return typeof value === 'string' && value ? { ...rest, apiKey: value } : rest;
}

export function flattenPluginModelEnv(model, { withSecrets = true } = {}) {
  const env = {};
  const droppedSecrets = [];
  const entries = Object.entries(model?.env ?? {});
  if (!entries.length) return { env, droppedSecrets };
  if (!withSecrets) {
    for (const [k, v] of entries) if (typeof v === 'string') env[k] = v;
    return { env, droppedSecrets };
  }
  let secrets = {};
  const schema = modelSecretsSchema(model.plugin);
  if (schema.length) {
    try { secrets = readPluginConfig(model.plugin, schema); } catch { secrets = {}; }
  }
  for (const [k, v] of entries) {
    if (typeof v === 'string') {
      env[k] = v;
    } else {
      const resolved = secrets[v.secret];
      if (typeof resolved === 'string' && resolved) env[k] = resolved;
      else droppedSecrets.push(`${k} (secret "${v.secret}")`);
    }
  }
  return { env, droppedSecrets };
}
