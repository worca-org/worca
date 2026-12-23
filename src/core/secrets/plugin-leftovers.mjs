// src/core/secrets/plugin-leftovers.mjs — the secret side of plugin storage cleanup: who owns the plugin entries of the
// vault, how many secrets a removed plugin left (its secrets file plus stray vault entries), and releasing them when
// that plugin's data is deleted. plugin-storage.mjs only handles the counts and names this returns.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DIR_NAME_RE } from '../plugins-lock.mjs';

/**
 * The plugin entries of the vault: `{ state: 'none'|'ok'|'unavailable', code, entries: [{ ref, field, store }] }`.
 * `unavailable` (locked or unreadable vault) means nothing can be counted or released.
 */
export async function vaultOwners() {
  const { vaultFilePresent } = await import('./flag.mjs');
  if (!vaultFilePresent()) return { state: 'none', code: null, entries: [] };
  try {
    const { vaultForHome } = await import('./settings-vault.mjs');
    const vault = await vaultForHome();
    if (!vault) return { state: 'unavailable', code: 'store-unavailable', entries: [] };
    const all = await vault.list();
    return { state: 'ok', code: null, entries: all.filter((e) => e.store === 'plugin' && typeof e.field === 'string') };
  } catch (e) {
    return { state: 'unavailable', code: typeof e?.code === 'string' ? e.code : 'io', entries: [] };
  }
}

/** The plugin names that own an entry of the vault (the part of `field` before the first `/`). */
export const vaultOwnerNames = (vault) => vault.entries.map((e) => e.field.split('/')[0]).filter((o) => DIR_NAME_RE.test(o));

const countKeys = (v) => {
  if (!v || typeof v !== 'object') return 0;
  const bags = v.$format === 'profiles/1' && v.profiles && typeof v.profiles === 'object' ? Object.values(v.profiles) : [v];
  return bags.reduce((n, b) => n + (b && typeof b === 'object' && !Array.isArray(b) ? Object.keys(b).length : 0), 0);
};

/** How many secrets a plugin left: keys of its data/ secrets file plus vault entries no file references. */
export async function countLeftoverSecrets(plugin, dataDir, vault) {
  let file = null;
  try { file = JSON.parse(await readFile(join(dataDir, 'secrets.json'), 'utf8')); } catch { file = null; }
  const fileRefs = new Set();
  const bags = file?.$format === 'profiles/1' && file.profiles ? Object.values(file.profiles) : (file ? [file] : []);
  for (const b of bags) for (const v of Object.values(b && typeof b === 'object' ? b : {})) if (typeof v === 'string') fileRefs.add(v);
  const stray = vault.entries.filter((e) => e.field.startsWith(`${plugin}/`) && !fileRefs.has(e.ref)).length;
  return countKeys(file) + stray;
}

/** Release every vault entry of `plugin` (call after its folder is gone). Throws VAULT_RELEASE when some stay. */
export async function releaseLeftoverSecrets(plugin, vault) {
  if (vault.state !== 'ok') return;
  const refs = vault.entries.filter((e) => e.field.startsWith(`${plugin}/`)).map((e) => ({ ref: e.ref, field: e.field }));
  const { releaseStoreRefs } = await import('./store-vault.mjs');
  const out = await releaseStoreRefs('plugin', refs, { stillReferenced: () => false, sweep: (field) => typeof field === 'string' && field.startsWith(`${plugin}/`) });
  if (out?.error) {
    throw Object.assign(new Error(`the vault entries could not be released (${out.error}); they are found again by the next scan`), { code: 'VAULT_RELEASE' });
  }
}
