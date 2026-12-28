import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readJsonFileSync } from './json-file.mjs';
import { readJsonToChange, rewriteJson } from './json-store.mjs';
import { worcaHome } from './projects.mjs';

export const DIR_NAME_RE = /^[a-z][a-z0-9-]{0,63}$/;
function safeName(name) {
  const n = String(name ?? '');
  if (!DIR_NAME_RE.test(n)) throw new Error(`invalid plugin name "${n}"`);
  return n;
}

export function pluginsRoot() { return join(worcaHome(), 'plugins'); }
export function pluginDir(name) { return join(pluginsRoot(), safeName(name)); }
export function pluginCurrentDir(name) { return join(pluginDir(name), 'current'); }
export function pluginDataDir(name) { return join(pluginDir(name), 'data'); }
const VERSION_STEM_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export function pluginVersionDir(name, rev) {
  const stem = String(rev ?? '').slice(0, 7);
  if (!VERSION_STEM_RE.test(stem)) throw Object.assign(new Error(`invalid revision "${rev}"`), { code: 'BAD_REQUEST' });
  return join(pluginDir(name), 'versions', stem);
}
export function pluginsLockFile() { return join(pluginsRoot(), 'plugins.lock.json'); }

export function readPluginsLock() {
  return readJsonFileSync(pluginsLockFile(), {}, { accept: 'record' });
}

export function pluginsLockToChange() {
  return readJsonToChange(pluginsLockFile());
}

export function enabledPlugins({ blank = false } = {}) {
  const lock = readPluginsLock();
  return Object.keys(lock).sort().filter((name) => (lock[name] ? lock[name].enabled !== false : blank));
}

export function stateUnreadable(file) {
  return Object.assign(new Error(`${file} cannot be read; nothing was removed`), { code: 'STATE_UNREADABLE' });
}

export function readPluginsLockStrict() {
  const file = pluginsLockFile();
  let raw;
  try { raw = readFileSync(file, 'utf8'); }
  catch (err) {
    if (err?.code !== 'ENOENT') throw stateUnreadable('plugins.lock.json');
    let installed = false;
    try {
      installed = readdirSync(pluginsRoot(), { withFileTypes: true })
        .some((d) => d.isDirectory() && DIR_NAME_RE.test(d.name) && existsSync(join(pluginsRoot(), d.name, 'current')));
    } catch {}
    if (installed) throw stateUnreadable('plugins.lock.json');
    return {};
  }
  let v;
  try { v = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw); } catch { throw stateUnreadable('plugins.lock.json'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw stateUnreadable('plugins.lock.json');
  return v;
}

export function writePluginsLock(lock) {
  rewriteJson(pluginsLockFile(), lock ?? {});
  return lock ?? {};
}
