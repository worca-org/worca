import { join, resolve, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { worcaHome } from './projects.mjs';
import { scanMetaLayer, pluginLayers, loadAgentRegistry } from './agent-registry.mjs';
import { normalizeScriptMeta, resolvePlatformValue } from '../shared/graph/script-meta.mjs';

export const DEFAULT_SCRIPTS_DIR = fileURLToPath(new URL('../../scripts/', import.meta.url));

export function userScriptsDir() {
  try { return join(worcaHome(), 'scripts'); } catch { return null; }
}

export function pluginScriptLayers() { return pluginLayers('scripts'); }

export function normalizeScript(raw, { warn = console.warn } = {}) {
  const key = typeof raw?.key === 'string' && raw.key.trim() ? raw.key.trim() : '<unkeyed>';
  const { meta, errors } = normalizeScriptMeta(raw, { warn });
  if (errors.length) {
    warn(`[script-registry] sidecar "${key}" is invalid; skipped: ${errors.join('; ')}`);
    return null;
  }
  return meta;
}

function stampPaths(dir, origin, platform, onDrop) {
  return ({ meta, file }) => {
    const rel = resolvePlatformValue(meta.file, platform);
    if (meta.file && !rel) {
      console.warn(`[script-registry] ${origin}/${file}: file has no entry for ${platform}; skipped`);
      if (onDrop) onDrop({ origin, file, reason: `no file for ${platform}` });
      return null;
    }
    if (rel && (isAbsolute(rel) || !resolve(dir, rel).startsWith(resolve(dir) + sep))) {
      console.warn(`[script-registry] ${origin}/${file}: file "${rel}" resolves outside the scripts dir; ignored`);
      if (onDrop) onDrop({ origin, file, reason: `file "${rel}" resolves outside the scripts dir` });
      return null;
    }
    meta.scriptPath = rel ? join(dir, rel) : null;
    meta.commandResolved = resolvePlatformValue(meta.command, platform);
    meta.scriptsDir = dir;
    return meta;
  };
}

export function loadScriptRegistry(opts = {}) {
  const platform = opts.platform || process.platform;
  const onDrop = typeof opts.onDrop === 'function' ? opts.onDrop : null;
  const scriptsDir = opts.scriptsDir || DEFAULT_SCRIPTS_DIR;
  const scan = (dir, origin, extra = {}) => scanMetaLayer(dir, origin, { normalize: normalizeScript, tag: 'script-registry', onDrop, ...extra })
    .map(stampPaths(dir, origin, platform, onDrop)).filter(Boolean);

  const builtins = scan(scriptsDir, 'builtin');
  const taken = new Set(builtins.map((m) => m.key));
  const userDir = opts.userScriptsDir === undefined ? userScriptsDir() : opts.userScriptsDir;
  const users = [];
  if (userDir) {
    for (const m of scan(userDir, 'user')) {
      if (taken.has(m.key)) {
        console.warn(`[script-registry] user script "${m.key}" shadows a built-in and was skipped (built-ins are immutable)`);
        if (onDrop) onDrop({ origin: 'user', file: `${m.key}.meta.json`, reason: 'shadows a built-in script' });
        continue;
      }
      taken.add(m.key);
      users.push(m);
    }
  }
  const plugins = [];
  if (opts.includePlugins !== false) {
    for (const { plugin, dir, builtFor } of pluginScriptLayers()) {
      for (const m of scan(dir, `plugin:${plugin}`, { builtFor })) {
        if (taken.has(m.key)) {
          console.warn(`[script-registry] plugin script "${m.key}" (plugin "${plugin}") collides with an existing script and was skipped`);
          if (onDrop) onDrop({ origin: `plugin:${plugin}`, file: `${m.key}.meta.json`, reason: 'collides with an existing script' });
          continue;
        }
        taken.add(m.key);
        plugins.push(m);
      }
    }
  }
  const agentKeys = opts.agentKeys === null ? new Set()
    : opts.agentKeys instanceof Set ? opts.agentKeys
      : Array.isArray(opts.agentKeys) ? new Set(opts.agentKeys)
        : new Set(Object.keys(loadAgentRegistry()));
  const registry = {};
  for (const m of [...builtins, ...users, ...plugins].sort((a, b) => a.order - b.order)) {
    if (agentKeys.has(m.key)) {
      console.warn(`[script-registry] "${m.key}" collides with an agent key; skipped`);
      if (onDrop) onDrop({ origin: m.origin, file: `${m.key}.meta.json`, reason: 'collides with an agent key' });
      continue;
    }
    registry[m.key] = m;
  }
  return registry;
}
