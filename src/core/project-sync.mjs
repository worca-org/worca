import { EventEmitter } from 'node:events';
import { syncDefaults, normalizeSyncSettings } from './settings.mjs';
import { readSyncPrefs } from './config.mjs';
import { listProjects } from './projects.mjs';
import { readWorkspace } from './workspaces.mjs';
import { currentBranch, unbornBranch, resolveDefaultBranch } from './worktree.mjs';
import { mapWithCap, fanoutCap } from './fanout.mjs';
import { gitAvailable, onGitChange } from './git-available.mjs';
import { prepare } from './db.mjs';
import {
  syncRepo, remoteInfo, incomingCommits, commitInfo, isSafeBranchName, isSafeRemoteName, lastFetchedAt,
  INTERACTIVE_TTL_MS, INTERACTIVE_TIMEOUT_MS, RUN_TIMEOUT_MS,
} from './git-sync.mjs';
import { branchTips, tipsRelation } from './git-info.mjs';
import { forgetDeletedCheckouts } from './checkout.mjs';
import { chipState, RANK } from '../shared/branch-chip.mjs';

export { chipState };

export const projectSyncEvents = new EventEmitter();

export const QUIET_AFTER_MS = 24 * 3600_000;
export const QUIET_REFRESH_MINUTES = 60;
let bootAt = Date.now();
const openedAt = new Map();
const activity = new EventEmitter();
export function noteProjectActive(projectKey) {
  if (!projectKey) return;
  openedAt.set(projectKey, Date.now());
  activity.emit('active', projectKey);
}
function lastRunAt() {
  try {
    const rows = prepare(`SELECT project_key AS k, MAX(COALESCE(updated_at, started_at)) AS at FROM pipelines
      WHERE project_key IS NOT NULL GROUP BY project_key`).all();
    return new Map(rows.map((r) => [r.k, Date.parse(r.at) || 0]));
  } catch { return new Map(); }
}

export function effectiveSyncSettings(projectKey) {
  let own = null;
  try { own = projectKey ? readSyncPrefs(projectKey) : null; } catch { own = null; }
  return normalizeSyncSettings(own || {}, syncDefaults());
}

// Why: The name goes into git's argv: one that starts with a dash would be read as an option.
export function sourcePushRemote(br, projectKey) {
  return isSafeRemoteName(br?.sync?.remote) ? br.sync.remote : (effectiveSyncSettings(projectKey).remote || 'origin');
}

export async function sourcePushStatus(repoDir, br, projectKey) {
  if (!repoDir || !isSafeBranchName(br?.source)) return null;
  const remote = isSafeRemoteName(br.pushed?.remote) ? br.pushed.remote : sourcePushRemote(br, projectKey);
  const tips = await branchTips(repoDir, br.source, remote);
  if (!tips?.local) return null;
  if (!tips.remote) return { remote, state: 'unpushed' };
  const rel = await tipsRelation(repoDir, tips.local, tips.remote);
  // Why: null: git could not compare the tips. Shown as pushed, commits that are only here go unnoticed.
  const ahead = rel === 'ahead' || (rel === null && tips.local !== tips.remote);
  return { remote, state: ahead ? 'ahead' : rel === 'diverged' ? 'diverged' : 'pushed' };
}

async function chipHead(dir) {
  const head = await currentBranch(dir);
  const unborn = head ? null : await unbornBranch(dir);
  const b = head || unborn || (await resolveDefaultBranch(dir));
  return { base: isSafeBranchName(b) ? b : null, noCommits: !!unborn };
}
export async function chipBase(dir) {
  return (await chipHead(dir)).base;
}

export async function projectSyncBlock({ dir, projectKey = null, base = null, mode = 'status', details = false,
  maxAgeMs = INTERACTIVE_TTL_MS, timeoutMs = INTERACTIVE_TIMEOUT_MS, opened = true } = {}) {
  if (opened) noteProjectActive(projectKey);
  const settings = effectiveSyncSettings(projectKey);
  const explicit = base != null && base !== '';
  const head = explicit ? null : await chipHead(dir);
  const b = explicit ? (isSafeBranchName(base) ? base : null) : head.base;
  const nc = head && head.noCommits ? { noCommits: true } : {};
  const info = await remoteInfo(dir, settings.remote);
  const pub = { beforeRun: settings.beforeRun, onDiverged: settings.onDiverged };
  const noRemote = info.kind === 'no-remote' || info.kind === 'bad-remote';
  if (!info.ok) return { base: explicit ? base : b, remote: noRemote ? null : settings.remote, state: 'unknown', settings: pub, ...nc };
  if (explicit && !b) return { base, remote: info.name, remoteLabel: info.label, state: 'unknown', settings: pub, ...nc };
  if (!b) return { base: null, remote: info.name, remoteLabel: info.label, state: 'unknown', settings: pub, ...nc };
  if (mode === 'ff') await forgetDeletedCheckouts({ projectDir: dir, branch: b });
  const r = await syncRepo(dir, { base: b, remote: info.name, mode, maxAgeMs, timeoutMs });
  const block = {
    base: b, remote: info.name, remoteLabel: info.label, state: r.state || 'unknown',
    ahead: r.ahead || 0, behind: r.behind || 0, dirty: !!r.dirty, dirtyCount: r.dirtyCount || 0,
    checkedOutHere: !!r.checkedOutHere, shallow: !!r.shallow, headSha: r.headSha || null, remoteSha: r.remoteSha || null,
    fetchedAt: r.fetch?.fetchedAt || r.fetchedAt || null, stale: !!r.stale, settings: pub,
    ...(r.fetchError ? { fetchError: r.fetchError } : {}), ...(r.ff ? { ff: r.ff } : {}), ...nc,
  };
  if (details) {
    const [local, remoteTip, incoming] = await Promise.all([
      block.headSha ? commitInfo(dir, block.headSha) : null,
      block.remoteSha ? commitInfo(dir, block.remoteSha) : null,
      block.behind > 0 && block.headSha ? incomingCommits(dir, { base: b, remote: info.name, limit: 20 }) : [],
    ]);
    Object.assign(block, { local, remoteTip, incoming });
  }
  return block;
}

export async function workspaceSyncBlocks(workspaceId, { mode = 'status', bases = {} } = {}) {
  const ws = await readWorkspace(workspaceId);
  if (!ws) return null;
  const members = ws.projectPaths.map((dir, i) => ({ dir, projectKey: ws.projectKeys[i], i }));
  const act = mode === 'status' ? {} : { maxAgeMs: 0, timeoutMs: RUN_TIMEOUT_MS };
  const blocks = await mapWithCap(members, fanoutCap(), (m) => (ws.exists && ws.exists[m.i] === false
    ? { base: null, remote: null, state: 'unknown', missing: true }
    // Why: A Folder member can lie inside a repository: a fetch or fast-forward there would move that repository.
    : Array.isArray(ws.vcs) && ws.vcs[m.i] === 'none' ? { base: null, remote: null, state: 'unknown', folder: true }
    : projectSyncBlock({ dir: m.dir, projectKey: m.projectKey, base: bases[m.projectKey] || null, mode, ...act })));
  return members.map((m, i) => ({ projectKey: m.projectKey, ...blocks[i] }));
}

export function worstChipState(blocks) {
  return (blocks || []).map(chipState).filter(Boolean).sort((a, b) => RANK[b] - RANK[a])[0] || null;
}

const syncLoopCanRun = () => gitAvailable();

export function startProjectSyncBackground({ log = (m) => console.warn(m), tickMs = 60_000, listProjectsFn = listProjects,
  now = () => Date.now() } = {}) {
  if (process.env.WORCA_SYNC_BACKGROUND === '0') return async () => {};
  const seen = new Map();
  const nextCheck = new Map();
  let busy = null;
  let stopped = false;
  const intervalMs = (p, s, runs) => {
    const last = Math.max(bootAt, openedAt.get(p.key) || 0, runs.get(p.key) || 0);
    const quiet = now() - last >= QUIET_AFTER_MS;
    return (quiet ? Math.max(s.refreshMinutes, QUIET_REFRESH_MINUTES) : s.refreshMinutes) * 60_000;
  };
  const due = async (p, s, every) => {
    const memo = nextCheck.get(p.key);
    if (memo && memo.every === every && memo.at > now()) return false;
    const info = await remoteInfo(p.path, s.remote);
    if (!info.ok) { nextCheck.set(p.key, { at: now() + every, every }); return false; }
    const at = Date.parse(await lastFetchedAt(p.path, { remote: s.remote, info })) || 0;
    if (at && now() - at < every) { nextCheck.set(p.key, { at: at + every, every }); return false; }
    return true;
  };
  const runTick = async () => {
    if (!syncLoopCanRun()) return;
    try {
      const runs = lastRunAt();
      for (const p of await listProjectsFn()) {
        if (stopped) return;
        if (!p || !p.exists) continue;
        const s = effectiveSyncSettings(p.key);
        if (!s.refreshMinutes) continue;
        const every = intervalMs(p, s, runs);
        if (!(await due(p, s, every))) continue;
        const b = await projectSyncBlock({ dir: p.path, projectKey: p.key, mode: 'fetch', opened: false,
          maxAgeMs: every, timeoutMs: RUN_TIMEOUT_MS });
        const fetched = !b.stale && Date.parse(b.fetchedAt);
        nextCheck.set(p.key, { at: (fetched || now()) + every, every });
        if (stopped || !b.remote) continue;
        const fp = JSON.stringify([b.state, b.ahead, b.behind, b.headSha, b.remoteSha, b.dirty, b.stale, b.fetchedAt]);
        if (seen.get(p.key) !== fp) { seen.set(p.key, fp); projectSyncEvents.emit('changed', { projectKey: p.key }); }
      }
    } catch (err) {
      log(`[worca-ui] project sync refresh: ${err?.message || err}`);
    }
  };
  const tick = () => {
    if (busy || stopped) return busy;
    busy = runTick().finally(() => { busy = null; });
    return busy;
  };
  void tick();
  const timer = setInterval(() => { void tick(); }, tickMs);
  timer.unref?.();
  const offGit = onGitChange((s) => { if (s.available) { nextCheck.clear(); void tick(); } });
  const onActive = (key) => { const m = nextCheck.get(key); if (m && m.every > effectiveSyncSettings(key).refreshMinutes * 60_000) nextCheck.delete(key); };
  activity.on('active', onActive);
  return async () => { offGit(); activity.off('active', onActive); stopped = true; clearInterval(timer); await (busy || null); };
}

export const _testing = { RANK, openedAt, setBootAt: (ms) => { bootAt = ms; } };
