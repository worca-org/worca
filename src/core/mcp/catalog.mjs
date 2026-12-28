import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeManifest } from '../plugin-manifest.mjs';
import { readPluginsLock, pluginCurrentDir } from '../plugins-lock.mjs';
import { readMcpStore, assignBases } from './store.mjs';
import { assignBaseNames } from './identity.mjs';
import { cachedPolicyHomes, unreadablePolicyHomes } from '../policy/cache.mjs';
import { mcpListComplete } from '../policy/registry.mjs';
import { validateMcpDefinition } from './definitions.mjs';

function pluginEntries() {
  const lock = readPluginsLock();
  const out = [];
  for (const plugin of Object.keys(lock)) {
    const e = lock[plugin] || {};
    let dir = null;
    let manifest = null;
    try {
      dir = realpathSync(pluginCurrentDir(plugin));
      const res = normalizeManifest(JSON.parse(readFileSync(join(dir, 'worca-cc-plugin.json'), 'utf8')), { dir });
      manifest = res.ok ? res.manifest : null;
    } catch {}
    if (!manifest) continue;
    const code = e.linked === true ? 'linked' : typeof e.pinnedSha === 'string' ? e.pinnedSha.slice(0, 7) : null;
    for (const [name, def] of Object.entries(manifest.mcpServers)) {
      out.push({ id: `plugin:${plugin}/${name}`, source: 'plugin', plugin, name, def, dir, code, pluginEnabled: e.enabled !== false });
    }
  }
  return out;
}

export async function loadCatalog(snapshot) {
  const snap = snapshot ?? await readMcpStore();
  if (snap.newer) return [];
  const entries = pluginEntries();
  for (const name of Object.keys(snap.manual)) {
    const { def } = validateMcpDefinition(snap.manual[name], { name, source: 'manual' });
    if (def) entries.push({ id: `manual:${name}`, source: 'manual', name, def, dir: null, code: null, pluginEnabled: true });
  }
  for (const key of Object.keys(snap.policy)) {
    const i = key.lastIndexOf('/');
    if (i < 1) continue;
    const { def } = validateMcpDefinition(snap.policy[key]?.def, { name: key.slice(i + 1), source: 'policy' });
    if (def) entries.push({ id: `policy:${key}`, source: 'policy', home: key.slice(0, i), name: key.slice(i + 1), def, dir: null, code: null, pluginEnabled: true });
  }
  const provisional = assignBaseNames(snap.bases, entries.map((e) => e.id));
  for (const e of entries) {
    e.provisional = !Object.hasOwn(snap.bases, e.id);
    e.base = e.provisional ? provisional[e.id] : snap.bases[e.id];
  }
  const homes = cachedPolicyHomes();
  const unsure = new Set([...homes.filter((h) => !mcpListComplete(h.warnings)).map((h) => h.slug), ...unreadablePolicyHomes()]);
  const required = new Set(homes.flatMap((h) => (h.doc.fields?.['mcp.required']?.value || []).filter((e) => !e.plugin).map((e) => `policy:${h.slug}/${e.name}`)));
  for (const e of entries) if (e.source === 'policy' && !required.has(e.id) && !unsure.has(e.home)) e.retired = true;
  return entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export async function reconcileMcpStore() {
  const missing = (await loadCatalog()).filter((e) => e.provisional).map((e) => e.id);
  const homes = cachedPolicyHomes().filter((h) => h.doc.fields?.['mcp.required']?.value?.length || h.doc.fields?.['skills.required']?.value?.length).map((h) => h.slug);
  if (missing.length || homes.length) await assignBases(missing, { homes });
}
