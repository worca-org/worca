import { withPluginActivity } from './plugin-activity.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, existsSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pluginsLockToChange, pluginsRoot, pluginVersionDir } from './plugins-lock.mjs';
import { normalizeManifest, findEscapingSymlinks } from './plugin-manifest.mjs';
import { githubOnlyEnv } from './host-credentials.mjs';
import { withAzureToken, readAzureCredentials } from './azure-credentials.mjs';
import { withBitbucketToken, readBitbucketCredentials } from './bitbucket-credentials.mjs';
import { mcpUpdatePreview } from './mcp/plugin-lifecycle.mjs';
import { gitAvailable } from './git-available.mjs';
import { accessChanges } from '../shared/plugin-access.mjs';

const httpsRepo = () => import('./git-free/plugin-repo.mjs');

const execFileP = promisify(execFile);

export async function pluginGitEnv() {
  const { env } = await githubOnlyEnv('read');
  const bb = readBitbucketCredentials();
  return withBitbucketToken(withAzureToken(env, readAzureCredentials().read), bb.read, bb.kind || undefined);
}

const defaultExec = async (cmd, args, opts = {}) => {
  const env = await pluginGitEnv();
  return execFileP(cmd, args, {
    maxBuffer: 16 * 1024 * 1024,
    timeout: 120_000,
    killSignal: 'SIGKILL',
    env: { ...env, GIT_TERMINAL_PROMPT: '0', ...(cmd === 'git' ? { LC_ALL: 'C' } : {}) },
    ...opts,
  });
};

export function repoSlug(repoUrl) {
  const s = String(repoUrl);
  const readable = s
    .replace(/^[a-z+]+:\/\//i, '').replace(/\.git$/i, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|(?<!-)-+$/g, '')
    .slice(0, 80) || 'repo';
  return `${readable}-${createHash('sha1').update(s).digest('hex').slice(0, 8)}`;
}

export function repoCacheDir(repoUrl) {
  return join(pluginsRoot(), '.cache', `${repoSlug(repoUrl)}.git`);
}

export function repoSnapshotRoot(repoUrl) {
  return join(pluginsRoot(), '.cache', `${repoSlug(repoUrl)}.tree`);
}

export function removeSnapshotRoot(repoUrl) {
  const root = repoSnapshotRoot(repoUrl);
  const trash = `${root}.trash-${randomBytes(4).toString('hex')}`;
  try { renameSync(root, trash); } catch { return; }
  try { rmSync(trash, { recursive: true, force: true }); } catch {}
}

export function parseMarketplaceManifest(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['not a JSON object'] };
  }
  const structural = [];
  if (typeof raw.name !== 'string' || !raw.name.trim()) structural.push('"name" is required');
  if (!Array.isArray(raw.plugins)) structural.push('"plugins" must be an array of repo-relative dirs');
  if (structural.length) return { ok: false, errors: structural };
  const warnings = [];
  const plugins = [];
  for (const d of raw.plugins) {
    if (typeof d !== 'string' || !d.trim() || d.includes('\\') || d.startsWith('/')
        || d.split('/').some((seg) =>
          !/^[A-Za-z0-9._-]+$/.test(seg) || seg === '.' || seg === '..' || seg.startsWith('-'))) {
      warnings.push(`invalid plugin path ${JSON.stringify(d)}; skipped`);
      continue;
    }
    plugins.push(d.replace(/\/+$/, ''));
  }
  return {
    ok: true,
    name: raw.name.trim(),
    description: typeof raw.description === 'string' ? raw.description.trim() : '',
    plugins,
    warnings,
  };
}

async function gitDir(cache, args, exec) {
  const { stdout } = await exec('git', ['--git-dir', cache, ...args]);
  return stdout;
}

async function followedText(cache, exec) {
  try { return (await gitDir(cache, ['symbolic-ref', '-q', '--short', 'HEAD'], exec)).trim() || 'the first branch it cloned'; } catch {}
  try { return (await gitDir(cache, ['rev-parse', '--short=7', 'HEAD'], exec)).trim(); } catch { return 'the first branch it cloned'; }
}

async function followDefaultBranch(repoUrl, cache, exec) {
  const followed = await followedText(cache, exec);
  let out;
  try { out = await gitDir(cache, ['ls-remote', '--symref', 'origin', 'HEAD'], exec); }
  catch { return `could not ask the source for its default branch; still following ${followed}`; }
  const m = /^ref:\s+refs\/heads\/(\S+)\tHEAD$/m.exec(String(out ?? ''));
  if (!m) {
    return existsSync(repoUrl)
      ? `the folder has no branch checked out (detached HEAD); still following ${followed}`
      : `the server does not say its default branch; still following ${followed}`;
  }
  const branch = m[1];
  try { await gitDir(cache, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], exec); }
  catch { return `the default branch "${branch}" is not downloaded yet; still following ${followed}`; }
  await gitDir(cache, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`], exec);
  return null;
}

async function ensureCache(repoUrl, exec, { followHead = false } = {}) {
  const cache = repoCacheDir(repoUrl);
  if (!existsSync(cache)) {
    mkdirSync(dirname(cache), { recursive: true });
    await exec('git', ['clone', '--quiet', '--bare', repoUrl, cache]);
  } else {
    await gitDir(cache, ['fetch', '--quiet', 'origin', '+refs/heads/*:refs/heads/*', '--prune'], exec);
  }
  return { cache, warning: followHead ? await followDefaultBranch(repoUrl, cache, exec) : null };
}

async function tipSha(cache, ref, exec) {
  if (!ref) {
    try { return (await gitDir(cache, ['rev-parse', 'HEAD'], exec)).trim(); }
    catch (err) {
      let branch = null;
      let others = '';
      try { branch = (await gitDir(cache, ['symbolic-ref', '-q', '--short', 'HEAD'], exec)).trim(); } catch {}
      try { others = (await gitDir(cache, ['for-each-ref', '--count=1', 'refs/heads'], exec)).trim(); } catch {}
      if (branch && others) throw Object.assign(new Error(`the followed branch "${branch}" no longer exists`), { code: 'BRANCH_GONE' });
      throw err;
    }
  }
  const bad = () => new Error(`branch "${ref}" not found`);
  if (!/^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref)) throw bad();
  try { return (await gitDir(cache, ['rev-parse', '--verify', '--quiet', `refs/heads/${ref}^{commit}`], exec)).trim(); } catch { throw bad(); }
}

export async function discoverAtCommit(gitDirPath, sha, { exec = defaultExec } = {}) {
  const allPaths = (await gitDir(gitDirPath, ['ls-tree', '-r', '--name-only', sha], exec))
    .split('\n').map((s) => s.trim()).filter(Boolean);
  return { sha, ...(await discoverPlugins(allPaths, (p) => gitDir(gitDirPath, ['show', `${sha}:${p}`], exec))) };
}

export async function discoverPlugins(allPaths, readText) {
  const warnings = [];
  let marketplace = null;
  let manifestPaths = null;
  if (allPaths.includes('worca-cc-marketplace.json')) {
    let mp = null;
    try {
      mp = parseMarketplaceManifest(JSON.parse(await readText('worca-cc-marketplace.json')));
    } catch {
      mp = { ok: false, errors: ['invalid JSON'] };
    }
    if (mp.ok) {
      marketplace = { name: mp.name, description: mp.description };
      warnings.push(...(mp.warnings || []).map((w) => `worca-cc-marketplace.json: ${w}`));
      manifestPaths = [];
      for (const dir of mp.plugins) {
        const p = `${dir}/worca-cc-plugin.json`;
        if (!allPaths.includes(p)) {
          warnings.push(`worca-cc-marketplace.json: ${dir}/worca-cc-plugin.json not found in repo; skipped`);
          continue;
        }
        manifestPaths.push(p);
      }
    } else {
      warnings.push(`worca-cc-marketplace.json: ${mp.errors.join('; ')}; falling back to depth 0-1 scan`);
    }
  }
  if (manifestPaths === null) {
    manifestPaths = allPaths
      .filter((p) => p === 'worca-cc-plugin.json' || /^[^/]+\/worca-cc-plugin\.json$/.test(p));
  }
  const discovered = [];
  const seenNames = new Set();
  for (const p of manifestPaths) {
    const subdir = p === 'worca-cc-plugin.json' ? '' : p.slice(0, -'/worca-cc-plugin.json'.length);
    let raw;
    try {
      raw = JSON.parse(await readText(p));
    } catch {
      warnings.push(`${p}: invalid JSON; skipped`);
      continue;
    }
    const res = normalizeManifest(raw, { dir: subdir || '.' });
    if (!res.ok) { warnings.push(...res.errors); continue; }
    warnings.push(...res.warnings);
    if (seenNames.has(res.manifest.name)) {
      warnings.push(`${p}: duplicate plugin name "${res.manifest.name}"; first entry wins, skipped`);
      continue;
    }
    seenNames.add(res.manifest.name);
    discovered.push({ name: res.manifest.name, subdir, manifest: res.manifest, warnings: res.warnings });
  }
  return { discovered, warnings, marketplace };
}

export const addPluginRepo = (...args) => withPluginActivity('sync', () => addPluginRepoImpl(...args));
async function addPluginRepoImpl(repoUrl, { exec = defaultExec, ref = null, onProgress = null } = {}) {
  if (/^[\w.-]+\/[\w.-]+$/.test(repoUrl) && !existsSync(repoUrl)) {
    repoUrl = `https://github.com/${repoUrl}`;
  }
  if (!gitAvailable()) return (await httpsRepo()).addPluginRepoHttps(repoUrl, { ref, onProgress });
  const { cache, warning } = await ensureCache(repoUrl, exec, { followHead: !ref });
  const sha = await tipSha(cache, ref, exec);
  onProgress?.({ phase: 'reading', sha });
  const found = await discoverAtCommit(cache, sha, { exec });
  return { repoUrl, ...found, warnings: warning ? [warning, ...found.warnings] : found.warnings };
}

function manifestSecretKeys(manifest) {
  return (manifest?.taskSources || []).flatMap((s) =>
    (s.configSchema || []).filter((f) => f && f.secret === true).map((f) => `${s.id}.${f.key}`));
}

function manifestChannelSecretKeys(manifest) {
  return (manifest?.chatChannels || []).flatMap((c) =>
    (c.configSchema || []).filter((f) => f && f.secret === true).map((f) => `${c.id}.${f.key}`));
}

function manifestModels(raw) {
  if (!raw) return { models: [], modelSecrets: [] };
  const r = normalizeManifest(raw);
  return r.ok ? { models: r.manifest.models, modelSecrets: r.manifest.modelSecrets } : { models: [], modelSecrets: [] };
}

export function manifestMcp(raw) {
  const r = raw ? normalizeManifest(raw) : null;
  return r && r.ok ? r.manifest.mcpServers : {};
}

async function exportSkillsAt(cache, sha, subdir, scratch, side, exec) {
  const dest = join(scratch, side);
  mkdirSync(dest, { recursive: true });
  const top = (await gitDir(cache, ['ls-tree', '-z', '--name-only', sha, ...(subdir ? ['--', `${subdir}/`] : [])], exec)).split('\0');
  const scopes = top.filter((p) => p && p.slice(p.lastIndexOf('/') + 1).toLowerCase() === 'skills');
  if (!scopes.length) return dest;
  const listed = (await gitDir(cache, ['ls-tree', '-r', sha, '--', ...scopes], exec)).trim();
  if (!listed) return dest;
  const linked = listed.split('\n').some((l) => l.startsWith('120000 '));
  const paths = linked ? (subdir ? [subdir] : []) : scopes;
  const tar = join(scratch, `${side}.tar`);
  await gitDir(cache, ['-c', 'core.autocrlf=false', 'archive', '--format=tar', '-o', tar, sha, ...(paths.length ? ['--', ...paths] : [])], exec);
  const strip = subdir ? ['--strip-components', String(subdir.split('/').length)] : [];
  await exec('tar', ['-xf', `${side}.tar`, '-C', dest.replace(/\\/g, '/'), ...strip], { cwd: scratch });
  rmSync(tar, { force: true });
  for (const rel of findEscapingSymlinks(dest)) unlinkSync(join(dest, rel));
  return dest;
}

async function showManifest(cache, sha, subdir, exec) {
  const p = subdir ? `${subdir}/worca-cc-plugin.json` : 'worca-cc-plugin.json';
  try { return JSON.parse(await gitDir(cache, ['show', `${sha}:${p}`], exec)); } catch { return null; }
}

async function computeManifestDelta(name, cache, entry, pinnedSha, candidateSha, exec) {
  const pin = await showManifest(cache, pinnedSha, entry.subdir, exec);
  const cand = await showManifest(cache, candidateSha, entry.subdir, exec);
  assembleManifestDelta({ pin, cand, newAgents: [], lifecycle: {} });
  const scope = entry.subdir ? `${entry.subdir}/agents` : 'agents';
  let newAgents = [];
  try {
    const status = await gitDir(cache, ['diff', '--name-status', pinnedSha, candidateSha, '--', scope], exec);
    newAgents = status.split('\n')
      .filter((l) => l.startsWith('A') && l.endsWith('.meta.json'))
      .map((l) => l.split('\t').pop().split('/').pop().replace(/\.meta\.json$/, ''));
  } catch { newAgents = []; }
  const scratch = await mkdtemp(join(tmpdir(), 'worca-cc-skills-'));
  let lifecycle;
  try {
    const pinDir = await exportSkillsAt(cache, pinnedSha, entry.subdir, scratch, 'pin', exec);
    const candDir = await exportSkillsAt(cache, candidateSha, entry.subdir, scratch, 'cand', exec);
    lifecycle = await mcpUpdatePreview(name, manifestMcp(pin), manifestMcp(cand), { pinDir, candDir });
  } finally {
    await rm(scratch, { recursive: true, force: true })
      .catch(() => (process.platform === 'win32' ? null : exec('rm', ['-rf', scratch])))
      .catch(() => {});
  }
  return { manifestDelta: assembleManifestDelta({ pin, cand, newAgents, lifecycle }), version: manifestVersion(cand) };
}

export function assembleManifestDelta({ pin, cand, newAgents, lifecycle }) {
  const pinSecrets = manifestSecretKeys(pin);
  const candSecrets = manifestSecretKeys(cand);
  const pinIds = (pin?.taskSources || []).map((s) => s.id);
  const candIds = (cand?.taskSources || []).map((s) => s.id);
  const pinCh = (pin?.chatChannels || []).map((c) => c.id);
  const candCh = (cand?.chatChannels || []).map((c) => c.id);
  const pinChSecrets = manifestChannelSecretKeys(pin);
  const candChSecrets = manifestChannelSecretKeys(cand);
  const pinM = manifestModels(pin);
  const candM = manifestModels(cand);
  const byLc = (list) => new Map(list.map((m) => [m.id.toLowerCase(), m]));
  const pinModels = byLc(pinM.models);
  const candModels = byLc(candM.models);
  const envOf = (m) => JSON.stringify(m.env ?? {});
  return {
    newSecrets: candSecrets.filter((k) => !pinSecrets.includes(k)),
    newTaskSources: candIds.filter((id) => !pinIds.includes(id)),
    newChatChannels: candCh.filter((id) => !pinCh.includes(id)),
    newChannelSecrets: candChSecrets.filter((k) => !pinChSecrets.includes(k)),
    newAgents,
    setupChanged: JSON.stringify(pin?.setup ?? null) !== JSON.stringify(cand?.setup ?? null),
    newModels: [...candModels.values()].filter((m) => !pinModels.has(m.id.toLowerCase())).map((m) => m.id),
    removedModels: [...pinModels.values()].filter((m) => !candModels.has(m.id.toLowerCase())).map((m) => m.id),
    envChangedModels: [...candModels.values()]
      .filter((m) => pinModels.has(m.id.toLowerCase()) && envOf(pinModels.get(m.id.toLowerCase())) !== envOf(m))
      .map((m) => m.id),
    newModelSecrets: candM.modelSecrets.map((f) => f.key)
      .filter((k) => !pinM.modelSecrets.some((f) => f.key === k)),
    ...lifecycle,
  };
}

export function emptyManifestDelta() {
  return {
    newSecrets: [], newTaskSources: [], newChatChannels: [], newChannelSecrets: [], newAgents: [], setupChanged: false,
    newModels: [], removedModels: [], envChangedModels: [], newModelSecrets: [],
    newMcpServers: [], removedMcpServers: [], changedMcpServers: [], mcpLines: [],
    newSkills: [], removedSkills: [], changedSkills: [], skillLines: [],
  };
}

export function manifestVersion(raw) {
  return typeof raw?.version === 'string' && raw.version.trim() ? raw.version.trim() : null;
}

export function finishPreview({ entry, pinnedSha, candidateSha, candidateVersion, commits, diffstat, diffFull, manifestDelta }) {
  return {
    pinnedSha, candidateSha,
    pinnedVersion: entry.version ?? null,
    candidateVersion: candidateSha === pinnedSha ? entry.version ?? null : candidateVersion,
    previewedAt: new Date().toISOString(),
    commits, diffstat, diffFull, manifestDelta,
    access: accessChanges(manifestDelta),
  };
}

export const fetchCandidate = (...args) => withPluginActivity('update', () => fetchCandidateImpl(...args));
async function fetchCandidateImpl(name, { exec = defaultExec, fullDiff = false } = {}) {
  const entry = pluginsLockToChange()[name];
  if (!entry || !entry.repo) throw new Error(`plugin "${name}" is not installed from a repo`);
  if (!gitAvailable()) return (await httpsRepo()).fetchCandidateHttps(name, { fullDiff });
  const { cache } = await ensureCache(entry.repo, exec, { followHead: !entry.ref });
  const candidateSha = await tipSha(cache, entry.ref, exec);
  const pinnedSha = entry.pinnedSha;
  let commits = [];
  let diffstat = '';
  let diffFull = '';
  let manifestDelta = emptyManifestDelta();
  let candidateVersion = null;
  if (candidateSha !== pinnedSha) {
    const scope = entry.subdir ? ['--', entry.subdir] : [];
    const log = await gitDir(cache, ['log', '--format=%H%x09%s', `${pinnedSha}..${candidateSha}`, ...scope], exec);
    commits = log.split('\n').filter(Boolean).map((l) => {
      const i = l.indexOf('\t');
      return { sha: l.slice(0, i), subject: l.slice(i + 1) };
    });
    diffstat = (await gitDir(cache, ['diff', '--stat', pinnedSha, candidateSha, ...scope], exec)).trim();
    if (fullDiff) diffFull = (await gitDir(cache, ['diff', pinnedSha, candidateSha, ...scope], exec)).trim();
    ({ manifestDelta, version: candidateVersion } = await computeManifestDelta(name, cache, entry, pinnedSha, candidateSha, exec));
  }
  return finishPreview({ entry, pinnedSha, candidateSha, candidateVersion, commits, diffstat, diffFull, manifestDelta });
}

export async function exportVersion(name, sha, { exec = defaultExec, repoUrl, subdir } = {}) {
  const entry = pluginsLockToChange()[name] || {};
  const repo = repoUrl ?? entry.repo;
  const sub = subdir ?? entry.subdir ?? '';
  if (!repo) throw new Error(`plugin "${name}": no repo known (pass { repoUrl } on first install)`);
  const versionDir = pluginVersionDir(name, sha);
  if (!gitAvailable()) return (await httpsRepo()).exportVersionHttps(name, sha, { repoUrl: repo, subdir: sub });
  const cache = existsSync(repoCacheDir(repo)) ? repoCacheDir(repo) : (await ensureCache(repo, exec)).cache;
  rmSync(versionDir, { recursive: true, force: true });
  mkdirSync(versionDir, { recursive: true });
  const scratch = await mkdtemp(join(tmpdir(), 'worca-cc-export-'));
  const tarFile = join(scratch, 'export.tar');
  try {
    await gitDir(cache, ['-c', 'core.autocrlf=false', 'archive', '--format=tar', '-o', tarFile, ...(sub ? [sha, '--', sub] : [sha])], exec);
    const strip = sub ? ['--strip-components', String(sub.split('/').length)] : [];
    // Why: GNU tar on Windows takes the colon of a C:\ path in -f for a host name and cannot read backslashes in -C.
    await exec('tar', ['-xf', 'export.tar', '-C', versionDir.replace(/\\/g, '/'), ...strip],
      { cwd: scratch });
  } catch (err) {
    rmSync(versionDir, { recursive: true, force: true });
    throw err;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  const warnings = [];
  for (const rel of findEscapingSymlinks(versionDir)) {
    // Why: On some Node versions rmSync throws on a link to a folder and leaves a dangling link in place.
    unlinkSync(join(versionDir, rel));
    warnings.push(`removed symlink escaping the export dir: ${rel}`);
  }
  return { versionDir, warnings };
}
