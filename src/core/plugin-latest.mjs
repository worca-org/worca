import { semverAtLeast } from './policy/registry.mjs';
import { inventoryAccessChanges } from '../shared/plugin-access.mjs';

const VERSION_RE = /^\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const isPrerelease = (v) => /^[^+-]*-/.test(v);

export function isNewerVersion(candidate, installed) {
  if (typeof candidate !== 'string' || typeof installed !== 'string' || !VERSION_RE.test(candidate) || !VERSION_RE.test(installed)) return false;
  if (!semverAtLeast(installed, candidate)) return true;
  return semverAtLeast(candidate, installed) && isPrerelease(installed) && !isPrerelease(candidate);
}

export function pluginLatest(name, lockEntry, installedInventory, marketplaces) {
  const lock = lockEntry && typeof lockEntry === 'object' ? lockEntry : {};
  if (lock.linked === true || !marketplaces || typeof marketplaces !== 'object') return null;
  const id = lock.marketplace;
  if (typeof id !== 'string' || !Object.hasOwn(marketplaces, id)) return null;
  const entry = marketplaces[id];
  const sha = entry?.lastSync?.sha;
  if (typeof sha !== 'string' || !sha) return null;
  const snap = (Array.isArray(entry.plugins) ? entry.plugins : []).find((p) => p && p.name === name);
  if (!snap) return null;
  if ((lock.ref ?? null) !== (entry.ref ?? null)) return null;
  if (typeof lock.pinnedSha === 'string' && lock.version === lock.pinnedSha.slice(0, 7)) return null;
  if (!isNewerVersion(snap.version, lock.version)) return null;
  return {
    version: snap.version,
    sha,
    marketplace: id,
    access: installedInventory ? inventoryAccessChanges(installedInventory, snap.inventory) : [],
  };
}
