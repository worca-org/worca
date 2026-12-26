import { readdir, readFile, lstat, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import { getProjectByFolder, listProjects } from '../projects.mjs';
import { listWorkspaces, memberWorkMode, readWorkspace, WORKSPACE_KEY_RE } from '../workspaces.mjs';
import {
  METRICS_DIR, REMOTE_REF, PROTECTION_HINT, ensureWorktree, fetchMetricsBranch, withSlugLock, worktreePath,
  resolveProjectSink, discoverProject, listOutbox, projectMetricsStatus, workspaceMetricsStatus, recordsLocally,
  metricsEvents, keepProjectRecord, snapshotPath, ensureSnapshot, refreshSnapshot, branchDirOf, projectSlug,
} from './sync.mjs';
import { runTeamGit, pushHint } from '../team-branch.mjs';
import { teamOverHttps } from '../git-free/team-repo.mjs';
import { repoOfSlug } from '../git-free/team-branch.mjs';
import { onGitChange, gitMissingMessage } from '../git-available.mjs';
import { readTeamMetricsPrefs } from '../config.mjs';
import { projectKey } from '../store.mjs';
import { mapLimit } from '../async-util.mjs';
import { parseRecordLine } from '../../shared/team-metrics/aggregate.mjs';
import { PROJECT_KEY_RE } from '../../shared/project-key.mjs';
import { matchesWorkspace } from '../../shared/team-metrics/workspace-match.mjs';

export { PROJECT_KEY_RE } from '../../shared/project-key.mjs';
export {
  aggregate, resolveRange, weekStartMs, parseRecordLine, toCsv, safeHttpUrl, RANGES, GROUP_BYS, CSV_COLUMNS, isGroupBy,
} from '../../shared/team-metrics/aggregate.mjs';

export const FETCH_TTL_MS = 60_000;
export const FETCH_FAIL_TTL_MS = 15_000;
export const MAX_RECORD_FILE_BYTES = 8 * 1024 * 1024;

let _now = () => Date.now();
const _lastFetch = new Map();
const _lastForced = new Map();
const _lastFetchFail = new Map();
const _lastFetchError = new Map();
const _deferred = new Map();
onGitChange(() => { _lastFetch.clear(); _lastForced.clear(); _lastFetchFail.clear(); _lastFetchError.clear(); });

export function parseScopeParam(s) {
  const m = /^(project|workspace):(.+)$/.exec(String(s || ''));
  if (!m) return null;
  if (m[1] === 'project' && !PROJECT_KEY_RE.test(m[2])) return null;
  if (m[1] === 'workspace' && !WORKSPACE_KEY_RE.test(m[2])) return null;
  return { kind: m[1], id: m[2] };
}

export async function readRecordsFromDir(dir) {
  const out = { records: [], files: 0, malformed: 0, unknownV: 0 };
  // Why: Anyone who can push may commit a link at either folder; the walk would then read all of $HOME or /.
  for (const p of [join(dir, METRICS_DIR), join(dir, METRICS_DIR, 'runs')]) {
    const st = await lstat(p).catch(() => null);
    if (!st || !st.isDirectory()) return out;
  }
  const root = join(dir, METRICS_DIR, 'runs');
  const rootReal = await realpath(root).catch(() => null);
  if (!rootReal) return out;
  let ents;
  try { ents = await readdir(root, { recursive: true, withFileTypes: true }); } catch { return out; }
  for (const d of ents) {
    if (!d.name.endsWith('.jsonl')) continue;
    out.files += 1;
    // Why: The walk enters a linked folder inside runs/, so what it finds there can lie outside the branch.
    const p = join(d.parentPath ?? d.path, d.name);
    const st = d.isFile() ? await lstat(p).catch(() => null) : null;
    const real = st ? await realpath(p).catch(() => null) : null;
    if (!st || !st.isFile() || st.size > MAX_RECORD_FILE_BYTES || !real || !real.startsWith(rootReal + sep)) { out.malformed += 1; continue; }
    let text;
    try { text = await readFile(p, 'utf8'); } catch { out.malformed += 1; continue; }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      const p = parseRecordLine(line);
      if (p.record) out.records.push(p.record);
      else if (p.unknownV) out.unknownV += 1;
      else out.malformed += 1;
    }
  }
  return out;
}

export function fetchDecision(copy, { refresh = false, now = _now() } = {}) {
  const sinceFetch = now - (_lastFetch.get(copy) ?? -Infinity);
  const sinceFail = now - (_lastFetchFail.get(copy) ?? -Infinity);
  if (!refresh) return { fetch: sinceFetch >= FETCH_TTL_MS && sinceFail >= FETCH_FAIL_TTL_MS, limited: false, retryInMs: 0 };
  const sinceForced = now - (_lastForced.get(copy) ?? -Infinity);
  if (sinceForced >= FETCH_TTL_MS) return { fetch: true, forced: true, limited: false, retryInMs: 0 };
  return { fetch: sinceFetch >= FETCH_TTL_MS && sinceFail >= FETCH_FAIL_TTL_MS, limited: true, retryInMs: FETCH_TTL_MS - sinceForced };
}

export function noteFetch(copy, { forced = false, ok = true, now = _now() } = {}) {
  if (forced) _lastForced.set(copy, now);
  if (ok) { _lastFetch.set(copy, now); _lastFetchFail.delete(copy); } else _lastFetchFail.set(copy, now);
}

function scheduleDeferredFetch(slug, projectDir, { forced = false, create = false } = {}) {
  const copy = branchDirOf(slug, projectDir);
  if (_deferred.has(copy)) return _deferred.get(copy);
  const p = withSlugLock(slug, async () => {
    let ok = false; let stderr = ''; let before = null; let after = null;
    const https = teamOverHttps(projectDir);
    try {
      if (create) { if (https) await ensureSnapshot(slug, projectDir); else await ensureWorktree(slug, projectDir); ok = true; }
      else if (https) {
        const r = await refreshSnapshot(slug, projectDir);
        ok = r.ok; stderr = String(r.stderr || '').trim();
        if (ok && r.changed) after = r.sha;
      } else {
        const dir = worktreePath(slug);
        before = (await runTeamGit(dir, ['rev-parse', REMOTE_REF], { timeoutMs: 10_000 })).stdout.trim();
        const f = await fetchMetricsBranch(dir);
        ok = f.ok; stderr = String(f.stderr || '').trim();
        if (ok) {
          await runTeamGit(dir, ['reset', '--hard', REMOTE_REF]);
          await runTeamGit(dir, ['clean', '-fdq']);
          after = (await runTeamGit(dir, ['rev-parse', REMOTE_REF], { timeoutMs: 10_000 })).stdout.trim();
        }
      }
    } catch (err) { ok = false; stderr = String(err?.stderr || err?.message || err).trim(); }
    noteFetch(copy, { forced, ok, now: _now() });
    if (ok) _lastFetchError.delete(copy); else _lastFetchError.set(copy, stderr || 'git fetch failed');
    metricsEvents.emit('changed', { slug, action: ok ? 'fetched' : 'fetch-failed', updated: ok && (create || after !== before) });
  }).catch(() => {});
  const tail = p.finally(() => { if (_deferred.get(copy) === tail) _deferred.delete(copy); });
  _deferred.set(copy, tail);
  return tail;
}

async function readSink(slug, projectDir, { refresh, defer = false }) {
  return withSlugLock(slug, async () => {
    const copy = branchDirOf(slug, projectDir);
    const pre = fetchDecision(copy, { refresh, now: _now() });
    const https = teamOverHttps(projectDir);
    const hadWorktree = existsSync(https ? snapshotPath(slug) : worktreePath(slug));
    if (https && !hadWorktree && existsSync(worktreePath(slug))) return readLeftWorktree(slug, projectDir, copy, pre, defer);
    if (https && !hadWorktree && (!repoOfSlug(slug) || (projectDir && (await projectSlug(projectDir)).needsGit))) {
      throw Object.assign(new Error(gitMissingMessage(slug)), { code: 'GIT_MISSING' });
    }
    if (!hadWorktree && !pre.fetch) {
      throw Object.assign(new Error(`the ${slug} metrics branch has not been fetched yet; retrying shortly`), { code: 'FETCH_FAILED' });
    }
    if (!hadWorktree && defer) {
      scheduleDeferredFetch(slug, projectDir, { forced: !!pre.forced, create: true });
      return { records: [], files: 0, malformed: 0, unknownV: 0, decision: { ...pre, fetch: false, deferred: true }, pending: true, fetchError: null, fetchedAt: null };
    }
    let dir;
    try { dir = https ? await ensureSnapshot(slug, projectDir) : await ensureWorktree(slug, projectDir); }
    catch (err) { if (err?.code === 'FETCH_FAILED') noteFetch(copy, { forced: !!pre.forced, ok: false }); throw err; }
    const now = _now();
    if (!hadWorktree) noteFetch(copy, { forced: !!pre.forced, ok: true, now });
    const decision = fetchDecision(copy, { refresh, now });
    let fetchError = null;
    let pending = false;
    if (decision.fetch && defer) {
      scheduleDeferredFetch(slug, projectDir, { forced: !!decision.forced });
      pending = true;
      decision.deferred = true;
    } else if (defer && _lastFetchError.has(copy)) {
      fetchError = _lastFetchError.get(copy);
    }
    if (decision.fetch && !defer) {
      const f = https ? await refreshSnapshot(slug, projectDir) : await fetchMetricsBranch(dir);
      noteFetch(copy, { forced: !!decision.forced, ok: f.ok, now });
      if (f.ok && https) {}
      else if (f.ok) {
        await runTeamGit(dir, ['reset', '--hard', REMOTE_REF]);
        await runTeamGit(dir, ['clean', '-fdq']);
      } else {
        fetchError = String(f.stderr || '').trim();
      }
    }
    const parsed = await readRecordsFromDir(dir);
    return { ...parsed, decision, pending, fetchError, fetchedAt: _lastFetch.has(copy) ? new Date(_lastFetch.get(copy)).toISOString() : null };
  });
}

async function readLeftWorktree(slug, projectDir, copy, pre, defer) {
  let dir = worktreePath(slug);
  let fetchError = null;
  let pending = false;
  const decision = { ...pre };
  if (pre.fetch && defer) {
    scheduleDeferredFetch(slug, projectDir, { forced: !!pre.forced, create: true });
    pending = true;
    Object.assign(decision, { fetch: false, deferred: true });
  } else if (pre.fetch) {
    try {
      dir = await ensureSnapshot(slug, projectDir);
      noteFetch(copy, { forced: !!pre.forced, ok: true });
      _lastFetchError.delete(copy);
    } catch (err) {
      noteFetch(copy, { forced: !!pre.forced, ok: false });
      fetchError = String(err?.stderr || err?.message || err).trim();
      _lastFetchError.set(copy, fetchError);
    }
  } else {
    fetchError = _lastFetchError.get(copy) ?? null;
  }
  const parsed = await readRecordsFromDir(dir);
  return { ...parsed, decision, pending, fetchError, fetchedAt: _lastFetch.has(copy) ? new Date(_lastFetch.get(copy)).toISOString() : null };
}

function syncFor(slug, prefs, pending) {
  const lastError = prefs?.lastError ?? null;
  const lastErrorCode = prefs?.lastErrorCode ?? null;
  return {
    slug, pending,
    lastSyncAt: prefs?.lastSyncAt ?? null,
    lastError,
    lastErrorCode,
    hint: lastErrorCode === 'PUSH_REJECTED' ? pushHint(lastError, PROTECTION_HINT) : null,
  };
}

export async function readScope(scope, { refresh = false, defer = false } = {}) {
  const { sources, meta, rateProjectDir, identityProjectDir } = await scopeSources(scope);
  const seen = new Set();
  const records = [];
  const stats = { files: 0, malformed: 0, unknownV: 0 };
  const sync = [];
  const refreshInfo = { requested: !!refresh, fetched: false, limited: false, retryInMs: 0, pending: false };
  let fetchError = null;
  const settled = await Promise.all(sources.map((src) => readSink(src.slug, src.projectDir, { refresh, defer }).then((r) => ({ r }), (err) => ({ err }))));
  for (const [i, src] of sources.entries()) {
    const { r, err } = settled[i];
    if (err) {
      // Why: One member that cannot be read must not fail the page of the whole workspace.
      if (sources.length === 1) throw err;
      fetchError ||= `${src.slug}: ${err?.stderr || err?.message || err}`;
      sync.push({ ...syncFor(src.slug, readTeamMetricsPrefs(projectKey(src.projectDir)), (await listOutbox(src.slug)).length), fetchedAt: null, error: String(err?.message || err) });
      continue;
    }
    stats.files += r.files; stats.malformed += r.malformed; stats.unknownV += r.unknownV;
    refreshInfo.fetched ||= r.decision.fetch;
    refreshInfo.pending ||= !!r.pending;
    if (r.decision.limited) { refreshInfo.limited = true; refreshInfo.retryInMs = Math.max(refreshInfo.retryInMs, r.decision.retryInMs); }
    fetchError ||= r.fetchError;
    for (const rec of r.records) {
      if (!src.keep(rec) || seen.has(rec.id)) continue;
      seen.add(rec.id);
      records.push(rec);
    }
    sync.push({ ...syncFor(src.slug, readTeamMetricsPrefs(projectKey(src.projectDir)), (await listOutbox(src.slug)).length), fetchedAt: r.fetchedAt });
  }
  return { scope: meta, records, stats, sinks: sources.map((s) => s.slug), sync, refresh: refreshInfo, fetchError, rateProjectDir, identityProjectDir };
}

const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

export function viewerIdentityDir(projectPaths, { workModeOf = memberWorkMode, keyOf = projectKey } = {}) {
  const members = (projectPaths || []).map((path) => ({ path, key: keyOf(path) })).sort(byKey);
  return members.find((m) => workModeOf(m.path) !== 'folder')?.path ?? null;
}

export async function scopeSources(scope) {
  const sources = [];
  let meta;
  let rateProjectDir = null;
  let identityProjectDir = null;
  if (scope.kind === 'project') {
    const p = (await listProjects()).find((x) => x.key === scope.id);
    if (!p) throw Object.assign(new Error(`unknown project ${scope.id}`), { code: 'NOT_FOUND' });
    rateProjectDir = p.path;
    identityProjectDir = p.path;
    const sink = await resolveProjectSink(p.path);
    if (!sink.ok) {
      const code = sink.reason === 'delegate-invalid' ? 'DELEGATE_INVALID' : 'NOT_ENABLED';
      throw Object.assign(new Error(sink.detail || `team metrics are not enabled for ${p.name}`), { code });
    }
    const ownSlug = sink.from;
    sources.push({ slug: sink.slug, projectDir: sink.projectDir, keep: keepProjectRecord(ownSlug) });
    meta = { kind: 'project', id: p.key, name: p.name, slug: ownSlug, recordedIn: sink.delegated ? sink.slug : null };
  } else {
    const ws = await readWorkspace(scope.id);
    if (!ws) throw Object.assign(new Error(`unknown workspace ${scope.id}`), { code: 'NOT_FOUND' });
    const name = ws.name.toLowerCase();
    for (const path of ws.projectPaths) {
      const prefs = (await discoverProject(path).catch(() => null)) || readTeamMetricsPrefs(projectKey(path));
      if (!recordsLocally(prefs)) continue;
      sources.push({ slug: prefs.slug, projectDir: path, keep: (r) => matchesWorkspace(r.target, ws) });
    }
    if (!sources.length) throw Object.assign(new Error(`no member of ${ws.name} records team metrics`), { code: 'NOT_ENABLED' });
    rateProjectDir = ws.metricsProject || null;
    identityProjectDir = viewerIdentityDir(ws.projectPaths);
    const homePrefs = ws.metricsProject ? readTeamMetricsPrefs(projectKey(ws.metricsProject)) : null;
    meta = { kind: 'workspace', id: ws.id, name: ws.name, home: homePrefs?.slug ?? null, sources: sources.map((s) => s.slug) };
  }
  return { sources, meta, rateProjectDir, identityProjectDir };
}

export async function listScopes({ discover = false } = {}) {
  const recordsBySink = new Map();
  const projects = await mapLimit(await listProjects(), 4, (p) => projectMetricsStatus(p, { discover, recordsBySink }));
  const workspaces = await mapLimit(await listWorkspaces(), 4, (w) => workspaceMetricsStatus(w, { discover }));
  const homes = workspaces.map((w) => ({ name: w.name, key: getProjectByFolder(w.home?.path)?.key }));
  for (const s of projects) s.homeFor = homes.filter((w) => w.key === s.key).map((w) => w.name);
  const scopes = {
    projects: projects.filter((s) => s.enabled && s.delegateState !== 'invalid' && !s.blocked)
      .map((s) => ({ id: `project:${s.key}`, label: s.slug, name: s.name, recordedIn: s.delegateState === 'ok' ? s.sinkSlug : null })),
    workspaces: workspaces.filter((w) => w.home.state === 'ok')
      .map((w) => ({ id: `workspace:${w.id}`, label: w.name, home: w.home.slug })),
  };
  return { projects, workspaces, scopes, anyEnabled: scopes.projects.length + scopes.workspaces.length > 0 };
}

export const _testing = {
  setNow(fn) { _now = fn; },
  reset() { _now = () => Date.now(); _lastFetch.clear(); _lastForced.clear(); _lastFetchFail.clear(); _lastFetchError.clear(); },
  settleDeferred() { return Promise.all([..._deferred.values()]); },
};
