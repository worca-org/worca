import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pluginsRoot, readPluginsLockStrict, stateUnreadable } from './plugins-lock.mjs';

export function checkMarketplacesFile() {
  let raw;
  try { raw = readFileSync(join(pluginsRoot(), 'marketplaces.json'), 'utf8'); }
  catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw stateUnreadable('marketplaces.json');
  }
  let v;
  try { v = JSON.parse(raw); } catch { throw stateUnreadable('marketplaces.json'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw stateUnreadable('marketplaces.json');
  return v;
}

export function marketplaceStateOf(name, lockEntry, marketplaces) {
  const lock = lockEntry && typeof lockEntry === 'object' ? lockEntry : {};
  if (lock.linked === true || !marketplaces || typeof marketplaces !== 'object') return null;
  const id = lock.marketplace;
  if (typeof id !== 'string' || !id) return null;
  if (!Object.hasOwn(marketplaces, id)) return { state: 'marketplace-removed', marketplace: id, marketplaceName: null };
  const entry = marketplaces[id];
  if (!entry || typeof entry.lastSync?.sha !== 'string' || !entry.lastSync.sha || !Array.isArray(entry.plugins)) return null;
  if (entry.plugins.some((p) => p && p.name === name)) return null;
  const mName = typeof entry.name === 'string' && entry.name && entry.name !== id ? entry.name : id;
  return { state: 'unlisted', marketplace: id, marketplaceName: mName };
}

export function marketplaceStateText(s) {
  if (!s) return '';
  return s.state === 'unlisted'
    ? `no longer listed by marketplace ${s.marketplaceName ?? s.marketplace}`
    : `its marketplace was removed (${s.marketplace})`;
}

export function flaggedPlugins({ includeOrphans = false } = {}) {
  const lock = readPluginsLockStrict();
  const reg = checkMarketplacesFile();
  const m = reg?.marketplaces;
  const marketplaces = m && typeof m === 'object' && !Array.isArray(m) ? m : {};
  const out = [];
  for (const name of Object.keys(lock).sort()) {
    const s = marketplaceStateOf(name, lock[name], marketplaces);
    if (!s || (s.state === 'marketplace-removed' && !includeOrphans)) continue;
    out.push({ name, version: lock[name]?.version ?? null, state: s });
  }
  return out;
}
