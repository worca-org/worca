// src/core/plugins-lock.mjs
// Plugin on-disk layout roots + plugins.lock.json (plugin spec §5). The lock is
// a diffable FILE, deliberately NOT a worca-cc.db table: the shared-DB
// cross-branch user_version stamping is a recorded hazard (db.mjs
// reconcileSchema), and the plugin layer is machine-global like ~/.worca-cc/agents.
// Lock shape: { [name]: { repo, subdir, pinnedSha, version, enabled,
// installedAt, linked?: true, ...unknown keys preserved verbatim } }.
// Sync IO mirrors settings.mjs: reads never throw; the write is atomic, and refuses a lock that cannot be read.

import { join } from 'node:path';
import { readJsonFileSync } from './json-file.mjs';
import { readJsonToChange, rewriteJson } from './json-store.mjs';
import { worcaHome } from './projects.mjs';

/** Anti-traversal guard: a plugin name is a bare kebab dir stem, never a path. */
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
/** `versions/<rev7>` of a plugin. The 7-char stem of a pin (a commit id, an
 *  abbreviated one or a tag) names the dir: it must be one plain segment that
 *  cannot climb out of versions/ (`..`, `/`) nor read as a git option (`-`). */
const VERSION_STEM_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export function pluginVersionDir(name, rev) {
  const stem = String(rev ?? '').slice(0, 7);
  if (!VERSION_STEM_RE.test(stem)) throw Object.assign(new Error(`invalid revision "${rev}"`), { code: 'BAD_REQUEST' });
  return join(pluginDir(name), 'versions', stem);
}
export function pluginsLockFile() { return join(pluginsRoot(), 'plugins.lock.json'); }

/** Read the lock; missing/corrupt/non-object -> {}. Entries are NOT normalized:
 *  unknown keys written by newer worca-cc versions survive read-modify-write cycles. */
export function readPluginsLock() {
  return readJsonFileSync(pluginsLockFile(), {}, { accept: 'record' });
}

/** The lock for an operation that changes it, or that deletes what it does not name: one that cannot be read throws
 *  (json-store.mjs) before anything is done, where readPluginsLock would say that no plugin is installed. */
export function pluginsLockToChange() {
  return readJsonToChange(pluginsLockFile());
}

/**
 * The names of the plugins that are not switched off, sorted: the order that decides which of two plugins wins a name.
 * The list is the caller's own. An entry that holds nothing (`null`) says neither on nor off: most readers leave it out,
 * `blank` keeps it.
 * @param {{blank?: boolean}} [opts]
 * @returns {string[]}
 */
export function enabledPlugins({ blank = false } = {}) {
  const lock = readPluginsLock();
  return Object.keys(lock).sort().filter((name) => (lock[name] ? lock[name].enabled !== false : blank));
}

/** Atomic write. Creates the plugins root on first use. */
export function writePluginsLock(lock) {
  rewriteJson(pluginsLockFile(), lock ?? {});
  return lock ?? {};
}
