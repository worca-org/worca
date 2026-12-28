import { withPluginActivity } from './plugin-activity.mjs';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonFileSync } from './json-file.mjs';
import { readJsonToChange, rewriteJson } from './json-store.mjs';
import { pluginsLockToChange, pluginsRoot, writePluginsLock } from './plugins-lock.mjs';
import { checkMarketplacesFile } from './plugin-listing.mjs';
import { addPluginRepo, repoCacheDir, repoSlug, removeSnapshotRoot } from './plugin-repo.mjs';
import { inventoryFromCache } from './plugin-inventory.mjs';
import { gitAvailable, gitMissingError } from './git-available.mjs';
import { githubRepoOf } from './git-free/github.mjs';
import { gitReasonLine, gitReasonLines } from '../shared/error-text.mjs';
import { relTime } from '../shared/format.mjs';
import { isObj } from '../shared/is.mjs';

export function marketplacesFile() { return join(pluginsRoot(), 'marketplaces.json'); }

export function marketplaceNeedsGit(url) { return !gitAvailable() && !githubRepoOf(url); }

export function normalizeMarketplaceUrl(input) {
  let s = String(input ?? '').trim();
  if (!s) return null;
  if (/^[\w.-]+\/[\w.-]+$/.test(s) && !existsSync(s)) s = `https://github.com/${s}`;
  if (/^[a-z+]+:\/\//i.test(s)) return s.replace(/(?<!\/)\/+$/, '').replace(/\.git$/i, '');
  if (/^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+:(?!\/)/.test(s)) return s.replace(/(?<!\/)\/+$/, '').replace(/\.git$/i, '');
  return resolve(s);
}

export function marketplaceId(url) { return repoSlug(normalizeMarketplaceUrl(url) ?? String(url)); }

export function marketplaceDisplayName(url) {
  const s = typeof url === 'string' ? url.trim() : '';
  if (!s) return '';
  const gh = githubRepoOf(s);
  if (gh) return `${gh.owner}/${gh.repo}`;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\/([^/]*)/i.exec(s);
  const scp = scheme ? null : /^[A-Za-z0-9._-]+@([A-Za-z0-9._-]+):(?!\/)/.exec(s);
  if (scp || (scheme && scheme[1].toLowerCase() !== 'file')) {
    let rest = s.slice((scheme || scp)[0].length);
    let host = scheme ? scheme[2].replace(/^[\s\S]*@/, '') : scp[1];
    const q = host.search(/[?#]/);
    if (q >= 0) { host = host.slice(0, q); rest = ''; }
    const segs = rest.replace(/[?#][\s\S]*$/, '').replace(/\.git\/*$/i, '').split('/').filter((x) => x && x !== '_git');
    if (segs.length) return segs.slice(-2).join('/');
    return scheme ? host.replace(/:\d*$/, '') : host;
  }
  const last = (scheme ? s.slice(scheme[0].length) : s).split(/[\\/]+/).filter(Boolean).at(-1);
  return last ? (last.replace(/\.git$/i, '') || last) : (scheme ? '' : s);
}

export function presentMarketplace(e) {
  return { ...e, name: e.name && e.name !== e.id ? e.name : (marketplaceDisplayName(e.url) || e.id), lastError: e.lastError ?? null,
    plugins: (Array.isArray(e.plugins) ? e.plugins : []).map((p) => (Array.isArray(p?.notes) ? p : { ...p, notes: [] })) };
}

const HOLDS = { holds: (v) => isObj(v.marketplaces ?? {}) };

export function readMarketplaces({ toChange = false } = {}) {
  const v = toChange ? readJsonToChange(marketplacesFile(), HOLDS) : readJsonFileSync(marketplacesFile(), {}, { accept: 'record' });
  return {
    ...v,
    seededBuiltin: v.seededBuiltin === true,
    marketplaces: isObj(v.marketplaces) ? Object.assign(Object.create(null), v.marketplaces) : Object.create(null),
  };
}

export function readMarketplacesStrict() {
  checkMarketplacesFile();
  return readMarketplaces();
}

export function marketplacesOrNull() {
  try { return readMarketplacesStrict().marketplaces; } catch { return null; }
}

export function writeMarketplaces(state) {
  rewriteJson(marketplacesFile(), state ?? { seededBuiltin: false, marketplaces: {} }, HOLDS);
  return state;
}

function firstFatal(err) {
  const raw = String(err?.stderr || err?.message || err || '');
  if (/unknown revision|ambiguous argument 'HEAD'/.test(raw)) return 'repository has no commits yet';
  const lines = gitReasonLines(raw);
  return lines.find((l) => l.startsWith('fatal:'))?.replace(/^fatal:\s*/, '') || gitReasonLine(raw) || 'unknown error';
}

export function redactUserinfo(text) {
  return String(text ?? '').replace(/:\/\/[^\s/]*@/g, '://***@');
}

const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function safeErrorText(text) {
  let s = redactUserinfo(String(text ?? '').split('\n')[0].trim());
  const root = pluginsRoot();
  for (const r of new Set([root, root.replace(/\\/g, '/')])) s = s.replace(new RegExp(`${reEsc(r)}[^\\s'"]*`, 'g'), '<worca cache>');
  return s.length > 300 ? `${s.slice(0, 299)}…` : s;
}

const UNREACHABLE_GIT = /unable to access|could not resolve host|repository '[^']*' (?:not found|does not exist)|does not appear to be a git repository|could not read from remote repository|could not read (?:username|password)|authentication failed|terminal prompts disabled|permission denied \(publickey|host key verification failed|connection (?:refused|timed out|reset)|network is unreachable|remote error: (?:access denied|repository not (?:found|exported))/i;
const GITHUB_UNREACHABLE = new Set(['GITHUB_NETWORK', 'GITHUB_NOT_FOUND', 'GITHUB_AUTH', 'GITHUB_FORBIDDEN', 'GITHUB_RATE_LIMITED']);

export function syncErrorOf(err, at = new Date().toISOString()) {
  let message;
  let code;
  if (typeof err?.code === 'string' && err.code.startsWith('GITHUB_')) {
    message = err.message;
    code = GITHUB_UNREACHABLE.has(err.code) || (err.code === 'GITHUB_HTTP' && err.status >= 500) ? 'UNREACHABLE' : 'SYNC_FAILED';
  } else if (err?.killed) {
    message = 'timed out';
    code = 'UNREACHABLE';
  } else {
    const raw = String(err?.stderr || err?.message || err || '');
    const status = /returned error: (\d{3})/.exec(raw)?.[1];
    message = status ? `HTTP ${status}` : firstFatal(err).replace(/^unable to access '[^']*': /, '');
    code = status || UNREACHABLE_GIT.test(raw) ? 'UNREACHABLE' : 'SYNC_FAILED';
  }
  return { message: safeErrorText(message), code, at };
}

async function syncEntry(entry, { exec, onProgress = () => {} } = {}) {
  try {
    onProgress({ phase: 'fetching' });
    const found = await addPluginRepo(entry.url, { ...(exec ? { exec } : {}), ...(entry.ref ? { ref: entry.ref } : {}), onProgress });
    const plugins = [];
    const total = found.discovered.length;
    onProgress({ phase: 'checking', done: 0, total, plugin: null });
    for (const [i, d] of found.discovered.entries()) {
      plugins.push({
        name: d.name,
        subdir: d.subdir,
        description: d.manifest.description ?? '',
        version: d.manifest.version ?? null,
        inventory: await inventoryFromCache(found.repoUrl, found.sha, d.subdir, ...(exec ? [{ exec }] : [])),
        notes: d.warnings || [],
      });
      onProgress({ phase: 'checking', done: i + 1, total, plugin: d.name });
    }
    if (found.marketplace) {
      entry.name = found.marketplace.name;
      entry.description = found.marketplace.description;
    } else if (!entry.name || entry.name === entry.id) entry.name = marketplaceDisplayName(entry.url);
    entry.lastSync = { sha: found.sha, at: new Date().toISOString() };
    entry.plugins = plugins;
    entry.warnings = found.warnings;
    delete entry.lastError;
  } catch (err) {
    const when = entry.lastSync ? `last sync ${relTime(entry.lastSync.at)}` : 'never synced';
    const msg = firstFatal(err);
    entry.warnings = [`${when}; refresh failed: ${msg}`,
      ...(entry.warnings || []).filter((w) => !/refresh failed:/.test(w))];
    entry.lastError = syncErrorOf(err);
  }
  return entry;
}

function existsError(norm, id, entry, branch = null) {
  const more = branch ? `; to follow another branch: worca marketplace branch ${id} <name>` : '';
  return Object.assign(new Error(`marketplace already added: ${norm}${more}`), { code: 'EXISTS', existing: { id, name: presentMarketplace(entry).name } });
}

const BRANCH_RE = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._/-]*$/;
function cleanBranch(branch) {
  if (branch == null || (typeof branch === 'string' && !branch.trim())) return null;
  const b = typeof branch === 'string' ? branch.trim() : '';
  if (!BRANCH_RE.test(b)) throw Object.assign(new Error(`invalid branch name "${String(branch).slice(0, 80)}"`), { code: 'BAD_REQUEST' });
  return b;
}

export function checkMarketplaceAdd(url, { branch } = {}) {
  const wanted = cleanBranch(branch);
  const norm = normalizeMarketplaceUrl(url);
  if (!norm) throw Object.assign(new Error('marketplace url is required'), { code: 'BAD_REQUEST' });
  if (!/^[a-z+]+:\/\//i.test(norm) && !/^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+:/.test(norm)
    && existsSync(join(norm, 'worca-cc-plugin.json')) && !existsSync(join(norm, 'worca-cc-marketplace.json'))
    && (!existsSync(join(norm, '.git')) || !gitAvailable())) {
    throw Object.assign(
      new Error(`${norm} is a single plugin folder, not a marketplace; link it instead: worca plugin link ${norm}`),
      { code: 'PLUGIN_FOLDER', dir: norm });
  }
  const id = marketplaceId(norm);
  const cur = readMarketplaces({ toChange: true }).marketplaces[id];
  if (cur) throw existsError(norm, id, cur, wanted);
  if (marketplaceNeedsGit(norm)) throw gitMissingError(norm);
  return { url: norm, id };
}

export const addMarketplace = (...args) => withPluginActivity('sync', () => addMarketplaceImpl(...args));
async function addMarketplaceImpl(url, { exec, onProgress, branch } = {}) {
  const wanted = cleanBranch(branch);
  const { url: norm, id } = checkMarketplaceAdd(url, { branch: wanted });
  const emit = (p) => { try { onProgress?.(p); } catch {} };
  emit({ phase: 'resolving', resolvedUrl: norm });
  const entry = {
    id, url: norm, name: marketplaceDisplayName(norm), description: '',
    addedAt: new Date().toISOString(), lastSync: null, plugins: [], warnings: [],
    ...(wanted ? { ref: wanted, refChosen: true } : {}),
  };
  await syncEntry(entry, { exec, onProgress: emit });
  if (!entry.lastSync) {
    dropCacheUnlessInstalled(norm);
    throw Object.assign(new Error(entry.warnings[0] || `could not read ${norm}`), { code: 'BAD_REQUEST', syncError: entry.lastError });
  }
  const state = readMarketplaces({ toChange: true });
  if (state.marketplaces[id]) throw existsError(norm, id, state.marketplaces[id], wanted);
  state.marketplaces[id] = entry;
  writeMarketplaces(state);
  emit({ phase: 'saved' });
  return presentMarketplace(entry);
}

export const syncMarketplace = (...args) => withPluginActivity('sync', () => syncMarketplaceImpl(...args));
async function syncMarketplaceImpl(id, { exec } = {}) {
  const cur = readMarketplaces({ toChange: true }).marketplaces[id];
  if (!cur) throw Object.assign(new Error(`marketplace "${id}" not found`), { code: 'NOT_FOUND' });
  if (marketplaceNeedsGit(cur.url)) throw gitMissingError(cur.url);
  const clone = { ...cur, plugins: [...(cur.plugins || [])], warnings: [...(cur.warnings || [])] };
  await syncEntry(clone, { exec });
  const state = readMarketplaces({ toChange: true });
  const e = state.marketplaces[id];
  if (!e) throw Object.assign(new Error(`marketplace "${id}" not found`), { code: 'NOT_FOUND' });
  if ((e.ref ?? null) !== (cur.ref ?? null)) return presentMarketplace(e);
  Object.assign(e, { name: clone.name, description: clone.description, lastSync: clone.lastSync, plugins: clone.plugins, warnings: clone.warnings });
  if (clone.lastError) e.lastError = clone.lastError; else delete e.lastError;
  writeMarketplaces(state);
  return presentMarketplace(e);
}

export const setMarketplaceBranch = (...args) => withPluginActivity('sync', () => setMarketplaceBranchImpl(...args));
async function setMarketplaceBranchImpl(id, branch, { exec } = {}) {
  const cur = readMarketplaces({ toChange: true }).marketplaces[id];
  if (!cur) throw Object.assign(new Error(`marketplace "${id}" not found`), { code: 'NOT_FOUND' });
  const wanted = cleanBranch(branch);
  if (marketplaceNeedsGit(cur.url)) throw gitMissingError(cur.url);
  const clone = { ...cur, plugins: [...(cur.plugins || [])], warnings: [...(cur.warnings || [])] };
  if (wanted) clone.ref = wanted; else delete clone.ref;
  await syncEntry(clone, { exec });
  if (clone.lastError) {
    throw Object.assign(new Error(clone.lastError.message || 'could not read that branch'), { code: 'BAD_REQUEST', syncError: clone.lastError });
  }
  const state = readMarketplaces({ toChange: true });
  const e = state.marketplaces[id];
  if (!e) throw Object.assign(new Error(`marketplace "${id}" not found`), { code: 'NOT_FOUND' });
  Object.assign(e, { name: clone.name, description: clone.description, lastSync: clone.lastSync, plugins: clone.plugins, warnings: clone.warnings, refChosen: true });
  if (wanted) e.ref = wanted; else delete e.ref;
  delete e.lastError;
  writeMarketplaces(state);
  const lock = pluginsLockToChange();
  let moved = 0;
  for (const l of Object.values(lock)) {
    if (l && typeof l === 'object' && l.marketplace === id && l.linked !== true) { if (wanted) l.ref = wanted; else delete l.ref; moved++; }
  }
  if (moved) writePluginsLock(lock);
  return presentMarketplace(e);
}

export async function refreshAllMarketplaces({ exec } = {}) {
  const out = [];
  for (const id of Object.keys(readMarketplaces({ toChange: true }).marketplaces).sort()) {
    try { out.push(await syncMarketplace(id, { exec })); }
    catch (err) {
      if (err?.code === 'GIT_MISSING') { const kept = readMarketplaces().marketplaces[id]; if (kept) out.push(presentMarketplace(kept)); continue; }
      if (err?.code !== 'NOT_FOUND') throw err;
    }
  }
  return out;
}

export function removeMarketplace(id) {
  const state = readMarketplaces({ toChange: true });
  const entry = state.marketplaces[id];
  if (!entry) throw Object.assign(new Error(`marketplace "${id}" not found`), { code: 'NOT_FOUND' });
  delete state.marketplaces[id];
  writeMarketplaces(state);
  dropCacheUnlessInstalled(entry.url);
  return { ok: true, id };
}

function dropCacheUnlessInstalled(url) {
  let lock;
  try { lock = pluginsLockToChange(); } catch { return; }
  const inUse = Object.values(lock).some((e) =>
    e && e.repo && (e.repo === url || normalizeMarketplaceUrl(e.repo) === url));
  if (!inUse) {
    rmSync(repoCacheDir(url), { recursive: true, force: true });
    removeSnapshotRoot(url);
  }
}

export function listMarketplaces() {
  const state = readMarketplaces();
  return Object.values(state.marketplaces).map(presentMarketplace)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

export function resolveInstallSource(name, { repo } = {}) {
  if (repo) return { repoUrl: normalizeMarketplaceUrl(repo), subdir: null, sha: null, marketplace: null };
  const lockEntry = pluginsLockToChange()[name];
  if (lockEntry && lockEntry.repo) {
    return { repoUrl: lockEntry.repo, subdir: lockEntry.subdir ?? null, sha: null, marketplace: lockEntry.marketplace ?? null };
  }
  const hits = [];
  for (const m of Object.values(readMarketplaces({ toChange: true }).marketplaces).map(presentMarketplace)) {
    for (const p of m.plugins || []) {
      if (p.name === name) {
        hits.push({ repoUrl: m.url, subdir: p.subdir, sha: m.lastSync ? m.lastSync.sha : null, marketplace: m.id });
      }
    }
  }
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) return { candidates: hits };
  return null;
}

export const BUILTIN_MARKETPLACE_REF = 'dev';

export function builtinMarketplaceSource(env = process.env) {
  const override = String(env.WORCA_BUILTIN_MARKETPLACE ?? '').trim();
  if (override) return { url: normalizeMarketplaceUrl(override), ref: null };
  try {
    const pkg = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'), 'utf8'));
    const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
    const url = typeof repo === 'string' ? normalizeMarketplaceUrl(repo.replace(/^git\+/, '')) : null;
    return url ? { url, ref: BUILTIN_MARKETPLACE_REF } : null;
  } catch { return null; }
}

export function seedBuiltinMarketplace({ source = builtinMarketplaceSource() } = {}) {
  if (!source?.url) return { seeded: false, reason: 'no-source' };
  const state = readMarketplaces({ toChange: true });
  const id = marketplaceId(source.url);
  const chosen = state.marketplaces[id]?.refChosen === true;
  const ref = chosen ? (state.marketplaces[id].ref ?? null) : (source.ref ?? null);
  const old = Object.values(state.marketplaces).find((m) => m && m.builtin === true);
  if (!old && state.seededBuiltin) return { seeded: false, reason: 'already-seeded' };
  if (old && old.id === id && (old.ref ?? null) === ref) return { seeded: false, reason: 'already-seeded' };
  const replaced = old && old.id !== id ? old.id : null;
  if (replaced) delete state.marketplaces[replaced];
  const prev = state.marketplaces[id];
  const sameBranch = !!prev && (prev.ref ?? null) === ref;
  const entry = {
    ...(prev ?? { id, url: source.url, name: 'Worca CC Official', description: '', addedAt: new Date().toISOString(), warnings: [] }),
    builtin: true,
    lastSync: sameBranch ? prev.lastSync : null,
    plugins: sameBranch ? prev.plugins : [],
  };
  if (ref) entry.ref = ref; else delete entry.ref;
  if (!sameBranch) delete entry.lastError;
  state.marketplaces[id] = entry;
  state.seededBuiltin = true;
  const lock = replaced && isGithubUrl(old.url) && isGithubUrl(source.url) ? pluginsLockToChange() : null;
  writeMarketplaces(state);
  if (lock) adoptLockEntries(lock, replaced, id);
  if (replaced) dropCacheUnlessInstalled(old.url);
  return { seeded: true, id, ...(replaced ? { replaced } : {}) };
}

const isGithubUrl = (url) => /^https:\/\/github\.com\/[^/]+\/[^/]+$/i.test(String(url ?? ''));

function adoptLockEntries(lock, fromId, toId) {
  let moved = 0;
  for (const e of Object.values(lock)) {
    if (e && typeof e === 'object' && e.marketplace === fromId) { e.marketplace = toId; moved++; }
  }
  if (moved) writePluginsLock(lock);
}
