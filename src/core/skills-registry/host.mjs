import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, posix, win32 } from 'node:path';
import { readJsonFileSync } from '../json-file.mjs';

export const SIDELOAD_REFUSAL_RE = /--plugin-dir\b|disableSideloadFlags/i;

export function managedSettingsPath(platform = process.platform, env = process.env) {
  const override = env?.WORCA_CLAUDE_MANAGED_SETTINGS;
  if (typeof override === 'string' && override.trim()) return override;
  if (platform === 'darwin') return posix.join('/Library/Application Support/ClaudeCode', 'managed-settings.json');
  if (platform === 'win32') return win32.join('C:\\Program Files\\ClaudeCode', 'managed-settings.json');
  return posix.join('/etc/claude-code', 'managed-settings.json');
}

export function managedSettingsFiles(platform = process.platform, env = process.env) {
  const file = managedSettingsPath(platform, env);
  let names = [];
  try { names = readdirSync(join(dirname(file), 'managed-settings.d')).filter((n) => n.endsWith('.json') && !n.startsWith('.')).sort(); } catch { names = []; }
  return [file, ...names.map((n) => join(dirname(file), 'managed-settings.d', n))];
}

const readObject = (file) => readJsonFileSync(file, null, { accept: 'record' });

function sideloadDisabledAt(file) {
  let value = readObject(file)?.disableSideloadFlags;
  const dropIns = join(dirname(file), 'managed-settings.d');
  let names = [];
  try { names = readdirSync(dropIns).filter((n) => n.endsWith('.json') && !n.startsWith('.')).sort(); } catch { names = []; }
  for (const n of names) {
    const doc = readObject(join(dropIns, n));
    if (doc && Object.hasOwn(doc, 'disableSideloadFlags')) value = doc.disableSideloadFlags;
  }
  return value === true;
}

function installedPluginNamesAt(configDir) {
  const names = new Set();
  const add = (n) => { if (typeof n === 'string' && n.trim()) names.add(n.trim().toLowerCase()); };
  const enabled = readObject(join(configDir, 'settings.json'))?.enabledPlugins;
  if (enabled && typeof enabled === 'object' && !Array.isArray(enabled)) {
    for (const key of Object.keys(enabled)) add(key.split('@')[0]);
  }
  let entries = [];
  try { entries = readdirSync(join(configDir, 'skills'), { withFileTypes: true }); } catch { entries = []; }
  for (const d of entries) {
    if (!d.isDirectory() && !d.isSymbolicLink()) continue;
    const manifest = join(configDir, 'skills', d.name, '.claude-plugin', 'plugin.json');
    if (!existsSync(manifest)) continue;
    add(d.name);
    add(readObject(manifest)?.name);
  }
  return [...names].sort();
}

export function skillHostFacts({ env = process.env, platform = process.platform, home = homedir() } = {}) {
  const configDir = typeof env?.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR.trim()
    ? env.CLAUDE_CONFIG_DIR : join(home, '.claude');
  return {
    installedPluginNames: installedPluginNamesAt(configDir),
    sideloadDisabled: sideloadDisabledAt(managedSettingsPath(platform, env)),
  };
}
