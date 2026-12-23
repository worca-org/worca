// src/core/plugin-storage.mjs — what Worca keeps on disk for plugins and marketplaces, and a safe cleanup of what is
// not needed. scanPluginStorage() only reads; cleanPluginStorage() decides on a fresh scan taken under the exclusive
// plugin lock (plugin-activity.mjs) and never touches anything outside the real plugins folder.
// A cache folder name spells the source URL, credentials included: it never leaves this module. Rows carry a short
// hash id and a redacted URL, and error text goes through safeErrorText.
import { readdir, readFile, lstat, realpath, rename, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, basename, sep } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { DIR_NAME_RE, pluginsRoot, readPluginsLockStrict } from './plugins-lock.mjs';
import { repoCacheDir, repoSnapshotRoot } from './plugin-repo.mjs';
import { dirBytes } from './dir-bytes.mjs';
import { worcaHome } from './projects.mjs';
import { withPluginStorageExclusive } from './plugin-activity.mjs';
import { vaultOwners, vaultOwnerNames, countLeftoverSecrets, releaseLeftoverSecrets } from './secrets/plugin-leftovers.mjs';
import {
  marketplaceDisplayName, normalizeMarketplaceUrl, readMarketplacesStrict, redactUserinfo, safeErrorText,
} from './marketplaces.mjs';

const CACHE_NAME_RE = /^.+\.(?:git|tree)(?:\.trash-[0-9a-f]+)?$/;
const TRASH_RE = /\.trash-[0-9a-f]+$/;

const err = (code, message) => Object.assign(new Error(message), { code });
const hashId = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);
const normKey = (u) => normalizeMarketplaceUrl(u) ?? String(u);

async function listDir(dir) {
  try { return await readdir(dir, { withFileTypes: true }); } catch { return []; }
}

async function jsonOrNull(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; }
}

/** `[remote "origin"] url = …` from a bare cache's config file; no git needed. */
async function originUrl(cacheDir) {
  let text;
  try { text = await readFile(join(cacheDir, 'config'), 'utf8'); } catch { return null; }
  let inOrigin = false;
  for (const line of text.split('\n')) {
    const sec = /^\s*\[(.+)\]\s*$/.exec(line);
    if (sec) { inOrigin = /^remote\s+"origin"$/.test(sec[1].trim()); continue; }
    const m = inOrigin ? /^\s*url\s*=\s*(.*?)\s*$/.exec(line) : null;
    if (m) return m[1];
  }
  return null;
}

/** Which registered marketplaces and lock entries use which repo: normalized url → { url, usedBy[] }, and the cache
 *  folder names those urls spell. */
function knownRepos(lock, marketplaces) {
  const byKey = new Map();
  const names = new Map();
  const add = (url, usedBy) => {
    if (typeof url !== 'string' || !url) return;
    const key = normKey(url);
    const row = byKey.get(key) ?? { url: key, usedBy: [] };
    if (!row.usedBy.includes(usedBy)) row.usedBy.push(usedBy);
    byKey.set(key, row);
    for (const u of new Set([url, key])) {
      names.set(basename(repoCacheDir(u)), key);
      names.set(basename(repoSnapshotRoot(u)), key);
    }
  };
  for (const e of Object.values(marketplaces)) if (e && typeof e === 'object') add(e.url, `marketplace ${e.name && e.name !== e.id ? e.name : (marketplaceDisplayName(e.url) || e.id)}`);
  for (const [name, e] of Object.entries(lock)) if (e && typeof e === 'object') add(e.repo, `plugin ${name}`);
  return { byKey, names };
}

/** null when `target` may be deleted: not a link, and its parent really is inside the real plugins folder. */
async function unsafeReason(target) {
  let st;
  try { st = await lstat(target); } catch { return 'it cannot be read'; }
  if (st.isSymbolicLink()) return 'it is a link, not a folder Worca made';
  try {
    const root = await realpath(pluginsRoot());
    const parent = await realpath(join(target, '..'));
    if (parent !== root && !parent.startsWith(root + sep)) return 'it is linked outside the plugins folder';
  } catch { return 'it cannot be read'; }
  return null;
}

async function runMcpTexts() {
  const runs = join(worcaHome(), 'runs');
  const texts = [];
  let unreadable = false;
  for (const d of await listDir(runs)) {
    const file = join(runs, d.name, 'mcp.json');
    if (!existsSync(file)) continue;
    try { texts.push(await readFile(file, 'utf8')); } catch { unreadable = true; }
  }
  return { texts, unreadable };
}

async function scanCaches(lock, marketplaces) {
  const dir = join(pluginsRoot(), '.cache');
  const known = knownRepos(lock, marketplaces);
  const rows = [];
  for (const d of await listDir(dir)) {
    if (!CACHE_NAME_RE.test(d.name)) continue;
    const path = join(dir, d.name);
    const trash = TRASH_RE.test(d.name);
    const kind = /\.tree(?:\.trash-[0-9a-f]+)?$/.test(d.name) ? 'tree' : 'git';
    let key = trash ? null : known.names.get(d.name) ?? null;
    if (!key && !trash) {
      const origin = await originUrl(path);
      if (origin && known.byKey.has(normKey(origin))) key = normKey(origin);
    }
    const repo = key ? known.byKey.get(key) : null;
    const origin = repo ? repo.url : (trash ? null : await originUrl(path));
    const id = hashId(d.name);
    const unsafe = await unsafeReason(path);
    const inUse = !!repo;
    rows.push({
      id,
      label: origin ? marketplaceDisplayName(origin) || `unknown repository (${id})` : `unknown repository (${id})`,
      url: origin ? redactUserinfo(origin) : null,
      kind,
      bytes: await dirBytes(path),
      inUse,
      usedBy: repo ? repo.usedBy : [],
      deletable: !inUse && !unsafe,
      reason: inUse ? `in use by ${repo.usedBy.join(', ')}` : (unsafe ? unsafe : null),
      path,
    });
  }
  return rows.sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

async function scanVersions(lock) {
  const rows = [];
  const mcp = await runMcpTexts();
  for (const [plugin, e] of Object.entries(lock)) {
    if (!DIR_NAME_RE.test(plugin) || !e || typeof e !== 'object' || e.linked === true) continue;
    const base = join(pluginsRoot(), plugin);
    const vdir = join(base, 'versions');
    const entries = (await listDir(vdir)).filter((d) => d.isDirectory() || d.isSymbolicLink());
    if (!entries.length) continue;
    let current = null;
    try { current = await realpath(join(base, 'current')); } catch { current = null; }
    const pinStem = typeof e.pinnedSha === 'string' ? e.pinnedSha.slice(0, 7) : null;
    const pinMissing = !pinStem || !existsSync(join(vdir, pinStem));
    for (const d of entries) {
      const path = join(vdir, d.name);
      let real = null;
      try { real = await realpath(path); } catch { real = null; }
      let reason = null;
      if (current && real === current) continue;   // the version in use is not a candidate at all
      if (!current && pinMissing) reason = 'the current version cannot be found';
      else if (d.name === pinStem) reason = 'the pinned version';
      else if (mcp.unreadable) reason = 'a run file could not be read';
      else if (mcp.texts.some((t) => [path, real].filter(Boolean).some((p) => t.includes(p) || t.includes(JSON.stringify(p).slice(1, -1))))) reason = 'in use by a run';
      reason ??= await unsafeReason(path);
      rows.push({ id: `${plugin}/${d.name}`, plugin, rev: d.name, bytes: await dirBytes(path), deletable: !reason, reason, path });
    }
  }
  return rows.sort((a, b) => a.id.localeCompare(b.id));
}

async function scanLeftovers(lock, vault) {
  const root = pluginsRoot();
  const names = new Set();
  for (const d of await listDir(root)) {
    if (d.isDirectory() && DIR_NAME_RE.test(d.name) && !Object.hasOwn(lock, d.name)) names.add(d.name);
  }
  for (const o of vaultOwnerNames(vault)) if (!Object.hasOwn(lock, o)) names.add(o);
  const rows = [];
  for (const plugin of [...names].sort()) {
    const dir = join(root, plugin);
    const hasFolder = existsSync(dir);
    const data = join(dir, 'data');
    const profiles = await jsonOrNull(join(data, 'profiles.json'));
    const unsafe = hasFolder ? await unsafeReason(dir) : null;
    rows.push({
      id: plugin, plugin,
      bytes: hasFolder ? await dirBytes(dir) : 0,
      hasFolder,
      secrets: await countLeftoverSecrets(plugin, data, vault),
      profiles: Array.isArray(profiles) ? profiles.length : (profiles && typeof profiles === 'object' ? Object.keys(profiles.profiles ?? profiles).length : 0),
      hasConfig: existsSync(join(data, 'config.json')),
      deletable: !unsafe,
      reason: unsafe,
    });
  }
  return rows;
}

const sum = (rows) => rows.reduce((n, r) => n + (typeof r.bytes === 'number' ? r.bytes : 0), 0);
const stripPath = ({ path, ...rest }) => rest;

async function scanInternal() {
  const lock = readPluginsLockStrict();
  const marketplaces = readMarketplacesStrict().marketplaces;
  const caches = await scanCaches(lock, marketplaces);
  const versions = await scanVersions(lock);
  const vault = await vaultOwners();
  const leftovers = await scanLeftovers(lock, vault);
  return { caches, versions, leftovers, vault };
}

function toReport({ caches, versions, leftovers, vault }) {
  const cleanable = [...caches.filter((c) => c.deletable), ...versions.filter((v) => v.deletable)];
  return {
    caches: caches.map(stripPath),
    versions: versions.map(stripPath),
    leftovers,
    vault: { state: vault.state, code: vault.code },
    totals: { bytes: sum(caches) + sum(versions) + sum(leftovers), cleanableBytes: sum(cleanable), leftoverBytes: sum(leftovers) },
  };
}

/** The storage report. Throws STATE_UNREADABLE when the lock or the registry cannot be read. */
export async function scanPluginStorage() {
  return toReport(await scanInternal());
}

function checkItems(items, scan) {
  if (!Array.isArray(items)) throw err('BAD_REQUEST', 'items must be a list');
  const picked = [];
  for (const it of items) {
    if (!it || typeof it !== 'object' || typeof it.id !== 'string' || (it.kind !== 'cache' && it.kind !== 'leftover')) {
      throw err('BAD_REQUEST', 'each item needs a kind (cache or leftover) and an id');
    }
    const row = (it.kind === 'cache' ? scan.caches : scan.leftovers).find((r) => r.id === it.id);
    if (!row) throw err('NOT_FOUND', `no ${it.kind} "${it.id}" in plugin storage`);
    if (it.kind === 'cache' && row.inUse) throw err('IN_USE', `that download is in use by ${row.usedBy.join(', ')}`);
    if (!row.deletable) throw err('BAD_REQUEST', `it cannot be deleted: ${row.reason}`);
    picked.push({ kind: it.kind, row });
  }
  return picked;
}

async function removeCache(row) {
  const bad = await unsafeReason(row.path);
  if (bad) throw err('BAD_REQUEST', bad);
  let target = row.path;
  if (!TRASH_RE.test(row.path)) {
    target = `${row.path}.trash-${randomBytes(4).toString('hex')}`;
    await rename(row.path, target);   // an interrupted deletion never looks like a usable cache
  }
  await rm(target, { recursive: true, force: true });
}

async function removeVersion(row) {
  const bad = await unsafeReason(row.path);
  if (bad) throw err('BAD_REQUEST', bad);
  await rm(row.path, { recursive: true, force: true });
}

async function removeLeftover(row, scan) {
  if (scan.vault.state === 'unavailable') throw err('VAULT_UNAVAILABLE', 'saved secrets could not be counted: the vault is locked');
  const dir = join(pluginsRoot(), row.plugin);
  if (row.hasFolder) {
    const bad = await unsafeReason(dir);
    if (bad) throw err('BAD_REQUEST', bad);
    await rm(dir, { recursive: true, force: true });   // inner links are unlinked, never followed
  }
  await releaseLeftoverSecrets(row.plugin, scan.vault);
}

/**
 * Delete what is not needed. `caches` / `versions` / `leftovers`: all of that kind that is deletable. `items`:
 * specific `{ kind: 'cache'|'leftover', id }`, all checked before the first deletion (a refusal deletes nothing).
 * A real run takes the exclusive plugin lock and decides on a fresh scan; `dryRun` only reports what would go.
 * @returns {Promise<{ deleted: Array<{kind, id, bytes}>, failed: Array<{kind, id, error}>, freedBytes: number }>}
 */
export async function cleanPluginStorage({ caches = false, versions = false, leftovers = false, items = null, dryRun = false } = {}) {
  const run = async () => {
    const scan = await scanInternal();
    const picks = [];
    if (items) picks.push(...checkItems(items, scan));
    if (caches) picks.push(...scan.caches.filter((c) => c.deletable).map((row) => ({ kind: 'cache', row })));
    if (versions) picks.push(...scan.versions.filter((v) => v.deletable).map((row) => ({ kind: 'version', row })));
    if (leftovers) picks.push(...scan.leftovers.filter((l) => l.deletable).map((row) => ({ kind: 'leftover', row })));
    const seen = new Set();
    const todo = picks.filter((p) => { const k = `${p.kind}:${p.row.id}`; if (seen.has(k)) return false; seen.add(k); return true; });
    const deleted = [];
    const failed = [];
    let freedBytes = 0;
    for (const { kind, row } of todo) {
      if (dryRun) { deleted.push({ kind, id: row.id, bytes: row.bytes }); freedBytes += row.bytes || 0; continue; }
      try {
        if (kind === 'cache') await removeCache(row);
        else if (kind === 'version') await removeVersion(row);
        else await removeLeftover(row, scan);
        deleted.push({ kind, id: row.id, bytes: row.bytes });
        freedBytes += row.bytes || 0;
      } catch (e) {
        failed.push({ kind, id: row.id, error: safeErrorText(e?.message || String(e)) });
      }
    }
    return { deleted, failed, freedBytes };
  };
  return dryRun ? run() : withPluginStorageExclusive(run);
}
