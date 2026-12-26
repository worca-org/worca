import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, writeFile, rename, rm, copyFile, stat } from 'node:fs/promises';
import { join, dirname, basename, resolve, sep } from 'node:path';
import { readGitPointer } from '../git-pointer.mjs';
import { asGitWrites, realOnDisk } from '../fs-scope.mjs';
import { randomBytes } from 'node:crypto';
import { worcaHome, listProjects } from '../projects.mjs';
import { projectKey, canonicalProjectRoot } from '../store.mjs';
import { listRemotes, parseRemoteUrl } from '../git-info.mjs';
import { gitAvailable, gitMissingMessage, onGitChange } from '../git-available.mjs';
import {
  runTeamGit, fetchTeamBranch, showTeamFile, ensureBranchWorktree, removeWorktreeDir, withQueuedLock, pushHint, samePath, createDiscovery,
  DISCOVERY_TTL_MS, DISCOVERY_RETRY_MS, MISSING_REMOTE_REF,
} from '../team-branch.mjs';
import { teamOverHttps, projectSlugHttps } from '../git-free/team-repo.mjs';
import { repoOfSlug, lsRemoteHttps, readBranchFile, createOrphanBranch, commitFiles, syncSnapshot, TEAM_FLUSH_BATCH } from '../git-free/team-branch.mjs';
import { readTeamMetricsPrefs, writeTeamMetricsPrefs } from '../config.mjs';
import { readWorkspace, listWorkspaces, isGitRepo, primeGitRepoFacts } from '../workspaces.mjs';
import { writeRunLedger, readRunLedger, sweepRunLedger } from './ledger.mjs';
import { gitReasonLine, moreStderr } from '../../shared/error-text.mjs';
import { matchesWorkspace } from '../../shared/team-metrics/workspace-match.mjs';
import { isAzureHost } from '../../shared/azure-remote.mjs';
import { canonicalMetricsSlug, sameMetricsSlug } from '../../shared/team-metrics/slug.mjs';

export { canonicalMetricsSlug, sameMetricsSlug };

export const METRICS_BRANCH = 'worca-metrics';
export const METRICS_DIR = '.worca-metrics';
export const REMOTE_REF = `refs/remotes/origin/${METRICS_BRANCH}`;
export const OUTBOX_RETENTION_MS = 30 * 24 * 60 * 60_000;
export const MAX_PUSH_ATTEMPTS = 5;
export const PROTECTION_HINT = `exempt \`${METRICS_BRANCH}\` from branch protection in the repository rules. Worca pushes to it directly, without a pull request`;
export const MIN_GIT = '2.31';

const README_TEXT = `# worca-metrics\n\nThis branch is written by Worca team metrics. Each file under \`.worca-metrics/runs/\` is one finished pipeline run (one JSON line). Do not edit it by hand and do not merge it into other branches. To stop recording for the whole team, delete this branch: \`git push origin --delete ${METRICS_BRANCH}\`.\n`;

export const metricsEvents = new EventEmitter();
const emit = (slug, action, extra = {}) => metricsEvents.emit('changed', { slug, action, ...extra });

export function metricsRoot() { return join(worcaHome(), 'metrics'); }

const SLUG_SEP = '~';

export function slugDirName(slug) {
  const segs = String(slug || '').toLowerCase().split('/');
  if (!segs.length || segs.some((s) => !/^[a-z0-9._-]+$/.test(s) || s === '.' || s === '..')) {
    throw Object.assign(new Error(`invalid metrics slug: ${slug}`), { code: 'BAD_REQUEST' });
  }
  return segs.join(SLUG_SEP);
}
export function slugFromDirName(name) { return String(name).split(SLUG_SEP).join('/'); }
export function worktreePath(slug) { return join(metricsRoot(), 'repos', slugDirName(slug)); }
export function outboxDir(slug) { return join(metricsRoot(), 'outbox', slugDirName(slug)); }
export function snapshotPath(slug) { return join(metricsRoot(), 'snapshots', slugDirName(slug)); }
export function branchDirOf(slug, projectDir) { return teamOverHttps(projectDir) ? snapshotPath(slug) : worktreePath(slug); }
export function readableBranchDir(slug, projectDir) {
  const dir = branchDirOf(slug, projectDir);
  if (dir === worktreePath(slug) || existsSync(dir)) return dir;
  return existsSync(worktreePath(slug)) ? worktreePath(slug) : dir;
}

function metricsError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

function slugSegment(x) {
  let d;
  try { d = decodeURIComponent(x); } catch { d = x; }
  return d.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[.-]+|-+$/g, '') || '_';
}

export function metricsSlugFromUrl(url) {
  const parsed = parseRemoteUrl(url);
  if (parsed?.org) return azureMetricsSlug(parsed);
  const s = String(url || '').trim();
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(s) || /^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/.exec(s);
  if (!parsed && !(m && isAzureHost(m[1]))) return null;
  let segs = (m ? m[2] : '').replace(/\/+$/, '').replace(/\.git$/i, '').split('/').filter(Boolean);
  let host = String(parsed?.host || m[1]).toLowerCase();
  if (host === 'ssh.dev.azure.com' || host === 'vs-ssh.visualstudio.com') { host = 'dev.azure.com'; if (segs[0] === 'v3') segs = segs.slice(1); }
  segs = segs.filter((x) => x !== '_git');
  if (segs[0] === 'scm' && segs.length > 2) segs = segs.slice(1);
  segs = segs.map(slugSegment);
  if (segs.length < 2) return null;
  return canonicalMetricsSlug(host === 'github.com' ? segs.slice(-2).join('/') : [slugSegment(host), ...segs].join('/'));
}

export function azureMetricsSlug({ org, project, repo }) {
  return ['dev.azure.com', org, project, repo].map(slugSegment).join('/');
}

export function keepProjectRecord(ownSlug) {
  return (r) => r?.target?.kind === 'project' && sameMetricsSlug(r.target.project, ownSlug);
}

export async function projectSlug(projectDir) {
  if (teamOverHttps(projectDir)) return projectSlugHttps(projectDir, { slugFromUrl: metricsSlugFromUrl, fallbackSlug: () => slugSegment(basename(canonicalProjectRoot(projectDir))) || 'project' });
  const r = await listRemotes(projectDir);
  const origin = r.ok ? r.remotes.find((x) => x.name === 'origin') : null;
  const url = origin?.pushUrl || origin?.fetchUrl || null;
  // Why: A folder name with a space or an accent would make slugDirName throw, and the run's record is lost.
  const fallback = slugSegment(basename(canonicalProjectRoot(projectDir))) || 'project';
  // Why: origin.slug names two repositories of one host alike, or cannot name a folder: records mix or are lost.
  const slug = (url && metricsSlugFromUrl(url)) || fallback;
  return { slug, hasOrigin: !!origin, originUrl: origin?.fetchUrl ?? null, remotesOk: r.ok };
}

export function folderProjectSlug(projectDir) {
  return slugSegment(basename(resolve(projectDir))) || 'project';
}

export async function gitUserName(dir) {
  const r = await runTeamGit(dir, ['config', 'user.name'], { timeoutMs: 10_000 });
  return r.ok ? r.stdout.trim() || null : null;
}

export async function gitUserEmail(dir) {
  const r = await runTeamGit(dir, ['config', 'user.email'], { timeoutMs: 10_000 });
  return r.ok ? r.stdout.trim() || null : null;
}

export async function identityArgs(dir, attribution) {
  if (attribution !== 'none' && await gitUserName(dir)) {
    const email = await runTeamGit(dir, ['config', 'user.email'], { timeoutMs: 10_000 });
    // Why: git commit can refuse a name without an email, and then no record ever reaches the team.
    if (email.ok && email.stdout.trim()) return [];
  }
  return ['-c', 'user.name=Worca', '-c', 'user.email=worca@local'];
}

const normAttribution = (a) => (a === 'none' ? 'none' : 'git-user');
const iso = (ms) => new Date(ms).toISOString();

export function fetchMetricsBranch(dir, opts) { return fetchTeamBranch(dir, METRICS_BRANCH, opts); }

export async function ensureWorktree(slug, projectDir) {
  return ensureBranchWorktree(worktreePath(slug), projectDir, METRICS_BRANCH, { onRecreated: () => emit(slug, 'worktree-recreated') });
}

export function withSlugLock(slug, fn) { return withQueuedLock(join(outboxDir(slug), '.lock'), fn); }

export async function commitToTeamBranch({ dir, projectDir, branch, apply, verify = null, message, identity = [], hooks = {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), random = Math.random }) {
  const ref = `refs/remotes/origin/${branch}`;
  for (let attempt = 1; attempt <= MAX_PUSH_ATTEMPTS; attempt++) {
    const f = await fetchTeamBranch(dir, branch);
    if (!f.ok) return { ok: false, code: 'FETCH_FAILED', stderr: f.stderr, attempts: attempt, missing: MISSING_REMOTE_REF.test(f.stderr) };
    const reset = await runTeamGit(dir, ['reset', '--hard', ref]);
    if (!reset.ok) {
      await removeWorktreeDir(dir, projectDir);
      return { ok: false, code: 'WORKTREE_FAILED', stderr: reset.stderr, attempts: attempt };
    }
    await runTeamGit(dir, ['clean', '-fdq']);
    const stop = await apply(dir);
    if (stop) return { ok: false, code: stop.code || 'COMMIT_FAILED', stderr: stop.stderr || '', attempts: attempt };
    // Why: A disk that ignores case makes `git status` report changes after the reset: every flush would then fail.
    const staged = await runTeamGit(dir, ['diff', '--cached', '--quiet']);
    if (staged.ok) {
      // Why: Nothing staged can also mean git left the files out: the caller then deletes its only copy.
      const problem = verify ? await verify(dir) : null;
      if (problem) return { ok: false, code: 'COMMIT_FAILED', stderr: problem, attempts: attempt };
      return { ok: true, attempts: attempt, pushed: false };
    }
    const commit = await runTeamGit(dir, [...identity, 'commit', '-q', '--no-verify', '-m', message]);
    if (!commit.ok) return { ok: false, code: 'COMMIT_FAILED', stderr: commit.stderr, attempts: attempt };
    if (hooks.beforePush) await hooks.beforePush({ attempt, dir });
    const push = await runTeamGit(dir, ['push', '--no-verify', 'origin', `HEAD:refs/heads/${branch}`], { timeoutMs: 120_000 });
    if (push.ok) return { ok: true, attempts: attempt, pushed: true };
    if (!isNonFastForward(push.stderr)) return { ok: false, code: 'PUSH_REJECTED', stderr: push.stderr, attempts: attempt };
    if (attempt === MAX_PUSH_ATTEMPTS) return { ok: false, code: 'PUSH_RETRIES_EXHAUSTED', stderr: push.stderr, attempts: attempt };
    await sleep(backoffMs(attempt, random));
  }
  return { ok: false, code: 'PUSH_RETRIES_EXHAUSTED', stderr: '', attempts: MAX_PUSH_ATTEMPTS };
}

export function parseRemoteConfig(text) {
  if (text == null) return null;
  try {
    const c = JSON.parse(text);
    if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
    // Why: Anyone who can push can hand-edit this file: a number here crashes the page that prints it.
    if (c.delegateTo != null && typeof c.delegateTo !== 'string') delete c.delegateTo;
    if (c.attribution != null && typeof c.attribution !== 'string') delete c.attribution;
    return c;
  } catch { return null; }
}

export async function discoverProject(projectDir, { force = false, now = Date.now(), lsTimeoutMs = 20_000, fetchTimeoutMs = 120_000 } = {}) {
  const key = projectKey(projectDir);
  const prev = readTeamMetricsPrefs(key) || {};
  if (!force && prev.checkedAt && now - Date.parse(prev.checkedAt) < DISCOVERY_TTL_MS) return prev;
  if (!force && prev.lastDiscoveryError && now - Date.parse(prev.lastDiscoveryAt) < DISCOVERY_RETRY_MS && teamOverHttps(projectDir)) return prev;
  if (!existsSync(projectDir)) return readTeamMetricsPrefs(key);
  const { slug, hasOrigin, remotesOk, originUrl, needsGit } = await projectSlug(projectDir);
  const originDisplay = originUrl ? String(originUrl).replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]*@/, '').replace(/:(?!\d)/, '/').replace(/\.git$/, '') : null;
  // Why: No answer from git is not "no origin": written as that, it turns recording off and runs are lost.
  if (!remotesOk) return prev.checkedAt ? prev : null;
  // Why: Two discoveries can overlap: an older "no branch" would overwrite the newer answer and stop the recording.
  const write = (patch) => {
    const cur = readTeamMetricsPrefs(key);
    if (cur?.checkedAt && Date.parse(cur.checkedAt) > now) return cur;
    return writeTeamMetricsPrefs(key, patch);
  };
  if (!hasOrigin) {
    return write({
      enabled: false, hasOrigin: false, remote: null, slug, originDisplay: null, config: null,
      configKnown: false, headSha: null, checkedAt: iso(now), disabledAt: prev.disabledAt ?? iso(now),
    });
  }
  const https = teamOverHttps(projectDir);
  const ls = https ? (needsGit ? { ok: false, stdout: '', stderr: gitMissingMessage(slug) } : await lsRemoteHttps(slug, METRICS_BRANCH, { timeoutMs: lsTimeoutMs })) : await runTeamGit(projectDir, ['ls-remote', '--heads', 'origin', `refs/heads/${METRICS_BRANCH}`], { timeoutMs: lsTimeoutMs });
  if (!ls.ok) {
    return write({ hasOrigin: true, remote: 'origin', slug, lastDiscoveryError: gitReasonLine(ls.stderr), lastDiscoveryAt: iso(now) });
  }
  const sha = ls.stdout.trim().split(/\s+/)[0] || null;
  if (!sha) {
    const next = write({
      enabled: false, hasOrigin: true, remote: 'origin', slug, headSha: null, config: null, configKnown: false,
      checkedAt: iso(now), lastDiscoveryError: null,
      disabledAt: prev.enabled ? iso(now) : (prev.disabledAt ?? null),
    });
    if (prev.enabled) emit(slug, 'disabled');
    return next;
  }
  let config = prev.config ?? null;
  let headSha = prev.headSha ?? null;
  if (sha !== prev.headSha || !prev.configKnown) {
    let f = https ? await readBranchFile(slug, sha, `${METRICS_DIR}/config.json`, { timeoutMs: fetchTimeoutMs }) : await fetchMetricsBranch(projectDir, { timeoutMs: fetchTimeoutMs });
    if (f.ok && !https) f = await showTeamFile(projectDir, `${REMOTE_REF}:${METRICS_DIR}/config.json`);
    if (!f.ok) {
      // Why: Keep the earlier answer: configKnown false would drop every run made offline, and the new
      // headSha would leave the old config in use although the branch has a new one.
      const next = write({
        enabled: true, hasOrigin: true, remote: 'origin', slug, originDisplay, disabledAt: null,
        configKnown: !!prev.configKnown,
        lastDiscoveryError: gitReasonLine(f.stderr), lastDiscoveryAt: iso(now),
      });
      if (!prev.enabled) emit(slug, 'discovered');
      return next;
    }
    config = parseRemoteConfig(f.text);
    headSha = sha;
  }
  const next = write({
    enabled: true, hasOrigin: true, remote: 'origin', slug, originDisplay, headSha, config, configKnown: true,
    checkedAt: iso(now), lastDiscoveryError: null, disabledAt: null,
  });
  if (!prev.enabled) emit(slug, 'discovered');
  return next;
}

export const recordsLocally = (prefs) => !!prefs?.enabled && !!prefs.configKnown && !prefs.config?.delegateTo;

const { discoverAll, prefsFor } = createDiscovery({ readPrefs: readTeamMetricsPrefs, discover: discoverProject, homeField: 'metricsProject' });
export { discoverAll };

const typedWithGit = (dir) => gitAvailable() && teamOverHttps(dir);

export async function findLocalProjectBySlug(slug) {
  const want = String(slug || '').toLowerCase();
  let typed = null;
  for (const p of await listProjects()) {
    if (!p.exists) continue;
    const cached = readTeamMetricsPrefs(p.key)?.slug;
    const s = cached || (await projectSlug(p.path)).slug;
    if (!sameMetricsSlug(s, want)) continue;
    if (!typedWithGit(p.path)) return p;
    typed ??= p;
  }
  return typed;
}

export async function findLocalRepoBySlug(slug) {
  const p = await findLocalProjectBySlug(slug);
  if (p && !typedWithGit(p.path)) return p;
  const want = String(slug || '').toLowerCase();
  const seen = new Set();
  let typed = p;
  for (const w of await listWorkspaces()) {
    for (const path of [w.metricsProject, ...(w.projectPaths || [])]) {
      if (!path || seen.has(path) || !existsSync(path)) continue;
      seen.add(path);
      const key = projectKey(path);
      const s = readTeamMetricsPrefs(key)?.slug || (await projectSlug(path)).slug;
      if (!sameMetricsSlug(s, want)) continue;
      if (!typedWithGit(path)) return { key, path, name: basename(path) };
      typed ??= { key, path, name: basename(path) };
    }
  }
  return typed;
}

export async function azureCoordsForSlug(slug) {
  const s = String(slug || '').toLowerCase();
  const local = await findLocalRepoBySlug(s).catch(() => null);
  // Why: A slug is not the real name (spaces become "-"): Azure DevOps would not find the project by it.
  if (local?.path) {
    const r = await listRemotes(local.path);
    const o = r.ok ? r.remotes.find((x) => x.name === 'origin') : null;
    const p = parseRemoteUrl(o?.pushUrl || o?.fetchUrl);
    if (p?.org && azureMetricsSlug(p) === s) return { org: p.org, project: p.project, repo: p.repo };
  }
  const m = /^dev\.azure\.com\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(s);
  return m ? { org: m[1], project: m[2], repo: m[3] } : null;
}

export function setRecordMyRuns(projectDir, record) {
  const next = writeTeamMetricsPrefs(projectKey(projectDir), { record: record !== false });
  emit(next.slug || null, 'record-toggled');
  return next;
}

function invalidDelegate(code, detail) {
  return { ok: false, reason: 'delegate-invalid', code, detail };
}

export async function resolveProjectSink(projectDir, { discover = true } = {}) {
  const own = await prefsFor(projectDir, { discover });
  if (own?.hasOrigin === false) return { ok: false, reason: 'no-origin' };
  if (!own?.enabled) return { ok: false, reason: 'not-enabled' };
  if (!own.configKnown) return { ok: false, reason: 'not-enabled', code: 'CONFIG_UNKNOWN', detail: 'the worca-metrics branch exists but could not be fetched yet' };
  const record = own.record !== false;
  const delegateTo = own.config?.delegateTo ? canonicalMetricsSlug(String(own.config.delegateTo).toLowerCase()) : null;
  if (!delegateTo) {
    return { ok: true, slug: own.slug, projectDir, attribution: normAttribution(own.config?.attribution), record, delegated: false, from: own.slug };
  }
  if (sameMetricsSlug(delegateTo, own.slug)) return invalidDelegate('DELEGATE_SELF', `${own.slug} delegates to itself`);
  const target = await findLocalRepoBySlug(delegateTo);
  if (!target) return invalidDelegate('DELEGATE_UNKNOWN', `points at ${delegateTo}, which is not a project in Worca on this machine`);
  const t = await prefsFor(target.path, { discover });
  if (!t?.enabled) return invalidDelegate('DELEGATE_DANGLING', `points at ${delegateTo}, which no longer records`);
  if (!t.configKnown) return invalidDelegate('DELEGATE_UNKNOWN_CONFIG', `points at ${delegateTo}, whose branch could not be fetched yet`);
  if (t.config?.delegateTo) return invalidDelegate('DELEGATE_CHAIN', `points at ${delegateTo}, which itself delegates to ${t.config.delegateTo} (no chains)`);
  return { ok: true, slug: t.slug, projectDir: target.path, attribution: normAttribution(t.config?.attribution), record, delegated: true, from: own.slug };
}

export async function resolveWorkspaceSink(workspaceId, { discover = true } = {}) {
  const ws = workspaceId ? await readWorkspace(workspaceId) : null;
  if (!ws) return { ok: false, reason: 'not-enabled' };
  if (!ws.metricsProject) return { ok: false, reason: 'no-home' };
  if (!ws.projectPaths.some((p) => samePath(p, ws.metricsProject))) {
    return { ok: false, reason: 'home-stale', code: 'HOME_NOT_MEMBER', detail: 'the metrics home is no longer a workspace member' };
  }
  const home = await prefsFor(ws.metricsProject, { discover });
  if (!home?.enabled) return { ok: false, reason: 'home-stale', code: 'HOME_BRANCH_MISSING', detail: 'branch missing on origin' };
  if (!home.configKnown) return { ok: false, reason: 'home-stale', code: 'HOME_CONFIG_UNKNOWN', detail: 'branch not fetched yet' };
  if (home.config?.delegateTo) return { ok: false, reason: 'home-stale', code: 'HOME_DELEGATES', detail: `the home delegates to ${home.config.delegateTo}; a home must record locally` };
  return {
    ok: true, slug: home.slug, projectDir: ws.metricsProject, attribution: normAttribution(home.config?.attribution),
    record: home.record !== false, delegated: false, from: home.slug, workspace: ws,
  };
}

export async function orphanCommit(projectDir, files, message, attribution) {
  const gitDir = (await runTeamGit(projectDir, ['rev-parse', '--absolute-git-dir'])).stdout.trim();
  await mkdir(join(metricsRoot(), 'tmp'), { recursive: true });
  const stage = await mkdtemp(join(metricsRoot(), 'tmp', 'enable-'));
  const env = { GIT_DIR: gitDir, GIT_WORK_TREE: stage, GIT_INDEX_FILE: `${stage}.index` };
  try {
    for (const [rel, content] of Object.entries(files)) {
      await mkdir(dirname(join(stage, rel)), { recursive: true });
      await writeFile(join(stage, rel), content, 'utf8');
    }
    const must = async (args) => {
      const r = await runTeamGit(stage, args, { env });
      if (!r.ok) throw metricsError('COMMIT_FAILED', gitReasonLine(r.stderr), { stderr: r.stderr });
      return r.stdout.trim();
    };
    // Why: Without -f a global excludes file can drop config.json, and with it the team's choice to record no names.
    await must(['add', '-A', '-f', '.']);
    const tree = await must(['write-tree']);
    return await must([...(await identityArgs(projectDir, attribution)), 'commit-tree', tree, '-m', message]);
  } finally {
    await rm(stage, { recursive: true, force: true });
    await rm(`${stage}.index`, { force: true });
  }
}

export function isNonFastForward(stderr) {
  const s = String(stderr || '');
  return /\[rejected\][^\n]*\((fetch first|non-fast-forward)\)/.test(s)
    || /Updates were rejected because the (remote contains work|tip of your current branch is behind)/.test(s)
    || /\[remote rejected\][^\n]*\((cannot lock ref|failed to update ref|incorrect old value provided)/.test(s)
    || /cannot lock ref [^\n]*is at [0-9a-f]+ but expected/.test(s);
}

async function validateDelegateTarget(delegateTo, ownSlug) {
  const want = canonicalMetricsSlug(String(delegateTo || '').toLowerCase());
  if (!want) throw metricsError('BAD_REQUEST', 'delegateTo is required');
  if (sameMetricsSlug(want, ownSlug)) throw metricsError('DELEGATE_INVALID', 'a project cannot delegate to itself');
  const target = await findLocalRepoBySlug(want);
  if (!target) throw metricsError('DELEGATE_INVALID', `${want} is not a project in Worca on this machine`);
  const t = (await discoverProject(target.path, { force: true }).catch(() => null)) || {};
  if (!t.enabled) throw metricsError('DELEGATE_INVALID', `${want} does not record team metrics`);
  if (!t.configKnown) throw metricsError('FETCH_FAILED', `could not read the ${METRICS_BRANCH} branch of ${want}; try again`);
  if (t.config?.delegateTo) throw metricsError('DELEGATE_INVALID', `${want} delegates to ${t.config.delegateTo}; pick a project that records locally`);
  return { slug: want, attribution: normAttribution(t.config?.attribution) };
}

export async function enableTeamMetrics(projectDir, { mode = 'here', attribution = 'git-user', delegateTo = null, change = false, now = new Date(), by = null } = {}) {
  if (mode !== 'here' && mode !== 'delegate') throw metricsError('BAD_REQUEST', `mode must be "here" or "delegate"`);
  const { slug, hasOrigin, needsGit, repoInput } = await projectSlug(projectDir);
  if (needsGit) throw metricsError('GIT_MISSING', gitMissingMessage(slug));
  if (repoInput) throw metricsError('REPO_REQUIRED', 'type the GitHub repository (owner/name)');
  if (!hasOrigin) throw metricsError('NO_ORIGIN', 'this project has no origin remote; team metrics push to origin, so there is nowhere to record');
  const delegate = mode === 'delegate' ? await validateDelegateTarget(delegateTo, slug) : null;
  const target = delegate?.slug ?? null;
  // Why: The team that receives the runs may have chosen to record no
  // names: any other value here publishes a real name.
  const attr = mode === 'delegate' ? delegate.attribution : normAttribution(attribution);
  const user = (typeof by === 'string' && by.trim() && by !== 'local' ? by.trim() : null) ?? await gitUserName(projectDir);
  const config = mode === 'delegate'
    // Why: Under the delegate's attribution none, a name here or on the commit would be published to all.
    ? { schema: 1, enabledAt: now.toISOString().replace(/\.\d{3}Z$/, 'Z'), enabledBy: attr === 'none' ? null : user, delegateTo: target }
    : { schema: 1, enabledAt: now.toISOString().replace(/\.\d{3}Z$/, 'Z'), enabledBy: attr === 'none' ? null : user, attribution: attr, notes: '' };

  const https = teamOverHttps(projectDir);
  const result = await withSlugLock(slug, async () => {
    const ls = https ? await lsRemoteHttps(slug, METRICS_BRANCH) : await runTeamGit(projectDir, ['ls-remote', '--heads', 'origin', `refs/heads/${METRICS_BRANCH}`], { timeoutMs: 20_000 });
    if (!ls.ok) throw metricsError('REMOTE_UNREACHABLE', gitReasonLine(ls.stderr), https ? moreStderr(ls.stderr) : { stderr: ls.stderr });
    if (ls.stdout.trim()) {
      if (change && mode === 'delegate') return https ? rewriteDelegationHttps(slug, config) : rewriteDelegation(slug, projectDir, config, attr);
      if (!https) await ensureWorktree(slug, projectDir);
      return { action: 'joined' };
    }
    if (https) {
      const made = await createOrphanBranch(slug, METRICS_BRANCH, {
        files: { 'README.md': README_TEXT, [`${METRICS_DIR}/config.json`]: JSON.stringify(config, null, 2) + '\n' },
        message: mode === 'delegate' ? `metrics: delegate to ${target}` : 'metrics: enable team metrics',
      });
      if (made.ok) return { action: 'created' };
      if (made.exists) return { action: 'joined' };
      throw metricsError('PUSH_REJECTED', gitReasonLine(made.stderr), { ...moreStderr(made.stderr), hint: pushHint(made.stderr, PROTECTION_HINT) });
    }
    const commit = await orphanCommit(projectDir, {
      'README.md': README_TEXT,
      [`${METRICS_DIR}/config.json`]: JSON.stringify(config, null, 2) + '\n',
    }, mode === 'delegate' ? `metrics: delegate to ${target}` : 'metrics: enable team metrics', attr);
    const push = await runTeamGit(projectDir, ['push', '--no-verify', 'origin', `${commit}:refs/heads/${METRICS_BRANCH}`], { timeoutMs: 120_000 });
    if (!push.ok) {
      if (isNonFastForward(push.stderr)) { await ensureWorktree(slug, projectDir); return { action: 'joined' }; }
      throw metricsError('PUSH_REJECTED', gitReasonLine(push.stderr), { stderr: push.stderr, hint: pushHint(push.stderr, PROTECTION_HINT) });
    }
    await ensureWorktree(slug, projectDir);
    return { action: 'created' };
  });
  const prefs = (await discoverProject(projectDir, { force: true }).catch(() => null)) || {};
  emit(slug, result.action);
  return { action: result.action, slug, config: prefs.config ?? null };
}

async function rewriteDelegation(slug, projectDir, config, attr = 'git-user') {
  const dir = await ensureWorktree(slug, projectDir);
  for (let attempt = 1; attempt <= MAX_PUSH_ATTEMPTS; attempt++) {
    const f = await fetchMetricsBranch(dir);
    if (!f.ok) throw metricsError('FETCH_FAILED', gitReasonLine(f.stderr), { stderr: f.stderr });
    const reset = await runTeamGit(dir, ['reset', '--hard', REMOTE_REF]);
    if (!reset.ok) throw metricsError('WORKTREE_FAILED', gitReasonLine(reset.stderr), { stderr: reset.stderr });
    const cur = await readFile(join(dir, METRICS_DIR, 'config.json'), 'utf8').then(JSON.parse).catch(() => ({}));
    if (!cur.delegateTo) throw metricsError('DELEGATE_INVALID', 'this project records locally; its branch is not a delegation marker');
    if (sameMetricsSlug(cur.delegateTo, config.delegateTo)) return { action: 'changed' };
    await writeFile(join(dir, METRICS_DIR, 'config.json'), JSON.stringify({ ...cur, enabledAt: config.enabledAt, enabledBy: config.enabledBy, delegateTo: config.delegateTo }, null, 2) + '\n');
    await runTeamGit(dir, ['add', '-A', '-f', METRICS_DIR]);
    const c = await runTeamGit(dir, [...(await identityArgs(projectDir, attr)), 'commit', '-q', '--no-verify', '-m', `metrics: delegate to ${config.delegateTo}`]);
    if (!c.ok) throw metricsError('COMMIT_FAILED', gitReasonLine(c.stderr), { stderr: c.stderr });
    const push = await runTeamGit(dir, ['push', '--no-verify', 'origin', `HEAD:refs/heads/${METRICS_BRANCH}`], { timeoutMs: 120_000 });
    if (push.ok) return { action: 'changed' };
    if (!isNonFastForward(push.stderr)) throw metricsError('PUSH_REJECTED', gitReasonLine(push.stderr), { stderr: push.stderr, hint: pushHint(push.stderr, PROTECTION_HINT) });
  }
  throw metricsError('PUSH_RETRIES_EXHAUSTED', 'the worca-metrics branch kept moving; try again');
}

async function rewriteDelegationHttps(slug, config) {
  for (let attempt = 1; attempt <= MAX_PUSH_ATTEMPTS; attempt++) {
    const ls = await lsRemoteHttps(slug, METRICS_BRANCH);
    const head = ls.ok ? ls.stdout.split('\t')[0].trim() : '';
    if (!head) {
      const stderr = ls.ok ? `couldn't find remote ref refs/heads/${METRICS_BRANCH}` : ls.stderr;
      throw metricsError('FETCH_FAILED', gitReasonLine(stderr), moreStderr(stderr));
    }
    const f = await readBranchFile(slug, head, `${METRICS_DIR}/config.json`);
    if (!f.ok) throw metricsError('FETCH_FAILED', gitReasonLine(f.stderr), moreStderr(f.stderr));
    let cur = {};
    try { cur = JSON.parse(f.text ?? '') || {}; } catch { cur = {}; }
    if (!cur.delegateTo) throw metricsError('DELEGATE_INVALID', 'this project records locally; its branch is not a delegation marker');
    if (sameMetricsSlug(cur.delegateTo, config.delegateTo)) return { action: 'changed' };
    const body = JSON.stringify({ ...cur, enabledAt: config.enabledAt, enabledBy: config.enabledBy, delegateTo: config.delegateTo }, null, 2) + '\n';
    const r = await commitFiles(slug, METRICS_BRANCH, { parent: head, files: { [`${METRICS_DIR}/config.json`]: body }, message: `metrics: delegate to ${config.delegateTo}` });
    if (r.ok) return { action: 'changed' };
    if (!r.conflict) throw metricsError('PUSH_REJECTED', gitReasonLine(r.stderr), { ...moreStderr(r.stderr), hint: pushHint(r.stderr, PROTECTION_HINT) });
  }
  throw metricsError('PUSH_RETRIES_EXHAUSTED', 'the worca-metrics branch kept moving; try again');
}

const OUTBOX_FILE_RE = /^(\d{8}T\d{6}Z)-([A-Za-z0-9._-]{1,64})\.jsonl$/;

// Why: A resumed run must overwrite its first record: else the team can go on reading the stopped result.
export function recordFileName(record) {
  const src = record.startedAt || record.recordedAt;
  const ms = Date.parse(src);
  const iso = Number.isFinite(ms) ? new Date(ms).toISOString() : String(src);
  const ts = iso.replace(/[-:]/g, '').replace(/\.\d+/, '');
  const name = `${ts}-${String(record.id).replace(/[^A-Za-z0-9._-]/g, '-')}.jsonl`;
  if (!OUTBOX_FILE_RE.test(name)) throw metricsError('BAD_REQUEST', `cannot name a record file for ${record.id}`);
  return name;
}

export function runFilePath(name) {
  return join(METRICS_DIR, 'runs', name.slice(0, 4), name.slice(4, 6), name);
}

// Why: A flush can run meanwhile: it would push half a record and then delete the whole one.
export async function writeOutbox(slug, record) {
  const dir = outboxDir(slug);
  await mkdir(dir, { recursive: true });
  const name = recordFileName(record);
  const tmp = join(dir, `.${name}.${randomBytes(4).toString('hex')}.tmp`);
  await writeFile(tmp, JSON.stringify(record) + '\n', 'utf8');
  await rename(tmp, join(dir, name));
  return name;
}

export async function listOutbox(slug) {
  try { return (await readdir(outboxDir(slug))).filter((n) => OUTBOX_FILE_RE.test(n)).sort(); }
  catch { return []; }
}

export async function listOutboxSlugs() {
  try {
    const names = await readdir(join(metricsRoot(), 'outbox'), { withFileTypes: true });
    return names.filter((d) => d.isDirectory()).map((d) => slugFromDirName(d.name));
  } catch { return []; }
}

const runIdOf = (name) => OUTBOX_FILE_RE.exec(name)?.[2] ?? null;

export function backoffMs(attempt, random = Math.random) {
  const base = 250 * 2 ** (attempt - 1);
  return Math.round(base / 2 + random() * base);
}

const _lastFailedAt = new Map();
export const PAGE_OPEN_FLUSH_BACKOFF_MS = 60_000;

function recordFailure(ownerKey, slug, code, stderr, pending) {
  _lastFailedAt.set(slug, Date.now());
  const hint = code === 'PUSH_REJECTED' ? pushHint(stderr, PROTECTION_HINT) : null;
  if (ownerKey) writeTeamMetricsPrefs(ownerKey, { lastError: String(stderr || code).trim(), lastErrorCode: code, lastErrorAt: new Date().toISOString() });
  emit(slug, 'flush-failed', { code });
  return { ok: false, slug, code, stderr: String(stderr || ''), hint, pending, pushed: 0 };
}

async function dropExpired(slug, files, now, prefs) {
  const disabledMs = Date.parse(prefs?.disabledAt ?? '');
  if (!Number.isFinite(disabledMs) || now - disabledMs <= OUTBOX_RETENTION_MS) return files;
  const kept = [];
  for (const name of files) {
    const p = join(outboxDir(slug), name);
    const st = await stat(p).catch(() => null);
    if (st && now - Math.max(st.mtimeMs, disabledMs) > OUTBOX_RETENTION_MS) {
      await rm(p, { force: true });
      console.warn(`[worca] team metrics: dropped ${name} from the ${slug} outbox; the ${METRICS_BRANCH} branch is gone and the record is older than 30 days`);
      const id = runIdOf(name);
      if (id) writeRunLedger(id, { state: 'skipped', slug, reason: 'expired', detail: 'branch deleted; outbox retention elapsed' });
    } else kept.push(name);
  }
  return kept;
}

export async function flushSlug(slug, { hooks: testHooks = {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), random = Math.random, now = Date.now() } = {}) {
  try {
    return await withSlugLock(slug, async () => {
      let files = await listOutbox(slug);
      if (!files.length) {
        const owner = await findLocalRepoBySlug(slug).catch(() => null);
        if (owner && readTeamMetricsPrefs(projectKey(owner.path))?.lastError) {
          writeTeamMetricsPrefs(projectKey(owner.path), { lastError: null, lastErrorCode: null, lastErrorAt: null });
        }
        return { ok: true, slug, pushed: 0, pending: 0 };
      }
      const owner = await findLocalRepoBySlug(slug);
      if (!owner) return recordFailure(null, slug, 'NO_LOCAL_PROJECT', `no local checkout of ${slug} is known to Worca on this machine`, files.length);
      const ownerKey = projectKey(owner.path);
      const prefs = (await discoverProject(owner.path).catch(() => null)) || readTeamMetricsPrefs(ownerKey);
      if (prefs && prefs.enabled === false) {
        files = await dropExpired(slug, files, now, prefs);
        return recordFailure(ownerKey, slug, 'BRANCH_MISSING', `origin has no ${METRICS_BRANCH} branch any more`, files.length);
      }
      if (prefs?.config?.delegateTo) {
        return recordFailure(ownerKey, slug, 'SINK_DELEGATES', `${slug} now delegates to ${prefs.config.delegateTo}; a delegation marker never holds run files`, files.length);
      }
      // Why: An unread config may be a delegation marker: nobody reads run
      // files pushed there, and the outbox copy is gone.
      if (prefs && prefs.enabled && !prefs.configKnown) {
        return recordFailure(ownerKey, slug, 'FETCH_FAILED', prefs.lastDiscoveryError || `could not read the ${METRICS_BRANCH} config of ${slug}`, files.length);
      }
      if (teamOverHttps(owner.path)) return await flushHttps(slug, files, owner, ownerKey, { sleep, random, now });
      let dir;
      try { dir = await ensureWorktree(slug, owner.path); }
      catch (err) { return recordFailure(ownerKey, slug, err.code || 'WORKTREE_FAILED', err.stderr || err.message, files.length); }
      const identity = await identityArgs(owner.path, normAttribution(prefs?.config?.attribution));

      const r = await commitToTeamBranch({
        dir, projectDir: owner.path, branch: METRICS_BRANCH, identity, hooks: testHooks, sleep, random,
        message: `metrics: ${files.length} run(s)`,
        apply: async (wt) => {
          for (const name of files) {
            const dest = join(wt, runFilePath(name));
            await mkdir(dirname(dest), { recursive: true });
            await copyFile(join(outboxDir(slug), name), dest);
          }
          const add = await runTeamGit(wt, ['add', '-A', '-f', `${METRICS_DIR}/runs`]);
          return add.ok ? null : { code: 'COMMIT_FAILED', stderr: add.stderr };
        },
        // Why: Records git did not stage would count as pushed here and be deleted from the outbox: lost.
        verify: async (wt) => {
          const missing = [];
          for (const name of files) {
            const inHead = await runTeamGit(wt, ['cat-file', '-e', `HEAD:${runFilePath(name).split('\\').join('/')}`]);
            if (!inHead.ok) missing.push(name);
          }
          return missing.length ? `git did not stage ${missing.length} record file(s): ${missing[0]}` : null;
        },
      });
      if (r.ok) {
        await finishFlushed(slug, files, ownerKey);
        return { ok: true, slug, pushed: r.pushed ? files.length : 0, pending: 0, attempts: r.attempts };
      }
      if (r.code === 'FETCH_FAILED' && r.missing) {
        const fresh = (await discoverProject(owner.path, { force: true }).catch(() => null)) || {};
        if (fresh.enabled === false) {
          files = await dropExpired(slug, files, now, fresh);
          return recordFailure(ownerKey, slug, 'BRANCH_MISSING', `origin has no ${METRICS_BRANCH} branch any more`, files.length);
        }
      }
      return recordFailure(ownerKey, slug, r.code, r.stderr, files.length);
    });
  } catch (err) {
    return { ok: false, slug, code: err?.code || 'FLUSH_FAILED', stderr: String(err?.message || err), hint: null, pending: (await listOutbox(slug)).length, pushed: 0 };
  }
}

async function flushHttps(slug, files, owner, ownerKey, { sleep, random, now }) {
  let pushed = 0;
  let attempts = 0;
  const failure = (code, stderr, pending) => ({ ...recordFailure(ownerKey, slug, code, stderr, pending), pushed });
  if (!repoOfSlug(slug) || (await projectSlug(owner.path)).needsGit) return failure('GIT_MISSING', gitMissingMessage(slug), files.length);
  for (let i = 0; i < files.length; i += TEAM_FLUSH_BATCH) {
    const batch = files.slice(i, i + TEAM_FLUSH_BATCH);
    const remaining = files.length - i;
    const contents = {};
    for (const name of batch) contents[runFilePath(name).split(sep).join('/')] = await readFile(join(outboxDir(slug), name), 'utf8');
    for (let attempt = 1; attempt <= MAX_PUSH_ATTEMPTS; attempt++) {
      attempts = attempt;
      const ls = await lsRemoteHttps(slug, METRICS_BRANCH);
      if (!ls.ok) return failure('FETCH_FAILED', ls.stderr, remaining);
      const head = ls.stdout.split('\t')[0].trim();
      if (!head) {
        const fresh = (await discoverProject(owner.path, { force: true }).catch(() => null)) || {};
        if (fresh.enabled === false) {
          const kept = await dropExpired(slug, files.slice(i), now, fresh);
          return failure('BRANCH_MISSING', `origin has no ${METRICS_BRANCH} branch any more`, kept.length);
        }
        return failure('FETCH_FAILED', `couldn't find remote ref refs/heads/${METRICS_BRANCH}`, remaining);
      }
      const r = await commitFiles(slug, METRICS_BRANCH, { parent: head, files: contents, message: `metrics: ${batch.length} run(s)` });
      if (r.ok) {
        await copyIntoSnapshot(slug, contents, { parent: head, sha: r.sha, unchanged: r.unchanged });
        await finishFlushed(slug, batch, ownerKey);
        if (!r.unchanged) pushed += batch.length;
        break;
      }
      if (!r.conflict) return failure('PUSH_REJECTED', r.stderr, remaining);
      if (attempt === MAX_PUSH_ATTEMPTS) return failure('PUSH_RETRIES_EXHAUSTED', r.stderr, remaining);
      await sleep(backoffMs(attempt, random));
    }
  }
  return { ok: true, slug, pushed, pending: 0, attempts };
}

async function copyIntoSnapshot(slug, contents, { parent, sha, unchanged }) {
  const dir = snapshotPath(slug);
  if (!existsSync(dir)) return;
  try {
    const at = (await readFile(`${dir}@sha`, 'utf8').catch(() => '')).trim();
    for (const [rel, text] of Object.entries(contents)) {
      const p = join(dir, ...rel.split('/'));
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, text);
    }
    if (at === parent && !unchanged) await writeFile(`${dir}@sha`, `${sha}\n`);
  } catch {}
}

export async function refreshSnapshot(slug, projectDir = null) {
  if (projectDir && teamOverHttps(projectDir) && (await projectSlug(projectDir)).needsGit) return { ok: false, sha: null, changed: false, stderr: gitMissingMessage(slug) };
  return syncSnapshot(slug, METRICS_BRANCH, snapshotPath(slug), { keep: (p) => p === 'README.md' || p.startsWith(`${METRICS_DIR}/`) });
}

export async function ensureSnapshot(slug, projectDir = null) {
  const dir = snapshotPath(slug);
  if (existsSync(dir)) return dir;
  const r = await refreshSnapshot(slug, projectDir);
  if (!r.ok) throw metricsError('FETCH_FAILED', gitReasonLine(r.stderr) || 'fetch failed', moreStderr(r.stderr));
  return dir;
}

async function finishFlushed(slug, files, ownerKey) {
  _lastFailedAt.delete(slug);
  for (const name of files) {
    await rm(join(outboxDir(slug), name), { force: true });
    const id = runIdOf(name);
    if (id) writeRunLedger(id, { state: 'recorded', slug });
  }
  writeTeamMetricsPrefs(ownerKey, { lastSyncAt: new Date().toISOString(), lastError: null, lastErrorCode: null, lastErrorAt: null });
  emit(slug, 'flushed', { count: files.length });
}

export async function flushAll(opts) {
  const out = [];
  for (const slug of await listOutboxSlugs()) {
    if ((await listOutbox(slug)).length) out.push(await flushSlug(slug, opts));
  }
  return out;
}

export async function flushProject(projectDir, opts) {
  const sink = await resolveProjectSink(projectDir);
  if (!sink.ok) return { ok: false, slug: null, code: sink.reason.toUpperCase().replace(/-/g, '_'), stderr: sink.detail || sink.reason, pending: 0, pushed: 0 };
  return flushSlug(sink.slug, opts);
}

const _scheduled = new Map();
const _inflight = new Set();
export function scheduleFlush(slug, opts = {}) {
  if (opts.reason === 'page-open' && Date.now() - (_lastFailedAt.get(slug) ?? -Infinity) < PAGE_OPEN_FLUSH_BACKOFF_MS) return null;
  if (_scheduled.has(slug)) return _scheduled.get(slug);
  const p = new Promise((r) => setImmediate(r))
    .then(() => { _scheduled.delete(slug); return flushSlug(slug, opts); });
  _scheduled.set(slug, p);
  _inflight.add(p);
  void p.catch(() => {}).finally(() => _inflight.delete(p));
  return p;
}

export async function drainFlushes({ timeoutMs = 30_000 } = {}) {
  if (!_inflight.size) return;
  await Promise.race([
    Promise.allSettled([..._inflight]),
    new Promise((r) => setTimeout(r, timeoutMs).unref?.()),
  ]);
}

export async function sweepOutboxRetention({ now = Date.now() } = {}) {
  for (const slug of await listOutboxSlugs()) {
    const owner = await findLocalRepoBySlug(slug).catch(() => null);
    const prefs = owner ? readTeamMetricsPrefs(projectKey(owner.path)) : null;
    if (prefs && prefs.enabled === false) await withSlugLock(slug, async () => dropExpired(slug, await listOutbox(slug), now, prefs));
  }
}

export async function pruneMetricsWorktreesFor(projectPath) {
  const reposDir = join(metricsRoot(), 'repos');
  if (!existsSync(reposDir)) return [];
  const common = await runTeamGit(projectPath, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const want = realOnDisk(common.ok ? common.stdout.trim() : join(projectPath, '.git'));
  const removed = [];
  for (const name of await readdir(reposDir)) {
    const dir = join(reposDir, name);
    let pointer = null;
    try { pointer = readGitPointer(join(dir, '.git')); } catch {}
    const worktreeGitDir = pointer ? resolve(dir, pointer) : null;
    if (!worktreeGitDir || asGitWrites(realOnDisk(dirname(dirname(worktreeGitDir)))) !== asGitWrites(want)) continue;
    try {
      const slug = slugFromDirName(name);
      await withSlugLock(slug, async () => {
        await removeWorktreeDir(dir, common.ok ? projectPath : null);
        // Why: A workspace member that is no project can still push these records: do not drop them then.
        const owner = await findLocalRepoBySlug(slug).catch(() => null);
        if (owner) return;
        for (const file of await listOutbox(slug)) {
          console.warn(`[worca] team metrics: dropped ${file} from the ${slug} outbox; the project that owned its worktree was removed and no local checkout can push it any more`);
          const id = runIdOf(file);
          if (id) writeRunLedger(id, { state: 'skipped', slug, reason: 'project-removed' });
        }
        await rm(outboxDir(slug), { recursive: true, force: true, maxRetries: 10 });
      });
      removed.push(dir);
    } catch (err) {
      console.warn(`[worca] team metrics: could not prune ${dir}: ${err?.message || err}`);
    }
  }
  return removed;
}

async function countRuns(slug, projectDir) {
  const { readRecordsFromDir } = await import('./read.mjs');
  const dir = readableBranchDir(slug, projectDir);
  if (!existsSync(dir)) return null;
  return (await readRecordsFromDir(dir)).records;
}

export async function projectMetricsStatus(p, { discover = false, recordsBySink = new Map() } = {}) {
  if (p?.exists && p.path) await primeGitRepoFacts([p.path]);
  const prefs = await prefsFor(p.path, { discover }) || {};
  const status = {
    key: p.key, name: p.name, path: p.path, exists: p.exists,
    slug: prefs.slug ?? null, hasOrigin: prefs.hasOrigin ?? null, enabled: !!prefs.enabled,
    enabledAt: prefs.config?.enabledAt ?? null, attribution: prefs.config?.delegateTo ? null : (prefs.enabled ? normAttribution(prefs.config?.attribution) : null),
    delegateTo: prefs.config?.delegateTo ?? null, delegateState: null, delegateDetail: null, delegateCode: null, blocked: null,
    origin: prefs.originDisplay ?? null,
    recordsLocally: recordsLocally(prefs),
    record: prefs.record !== false, pending: 0, runs: null,
    lastSyncAt: prefs.lastSyncAt ?? null, lastError: prefs.lastError ?? null, lastErrorCode: prefs.lastErrorCode ?? null,
    lastErrorHint: prefs.lastErrorCode === 'PUSH_REJECTED' ? pushHint(prefs.lastError, PROTECTION_HINT) : null,
    checkedAt: prefs.checkedAt ?? null, sinkSlug: null,
  };
  const s = p.exists && teamOverHttps(p.path) ? await projectSlug(p.path) : null;
  if (s?.needsGit) status.needsGit = true;
  if (s?.repoInput) status.repoInput = true;
  if (status.hasOrigin == null && p.exists) {
    if (s) { status.hasOrigin = s.remotesOk ? s.hasOrigin : null; if (status.slug == null) status.slug = s.slug; }
    else if (!isGitRepo(p.path)) { status.hasOrigin = false; status.noGit = true; }
    else {
      const { hasOrigin, slug } = await projectSlug(p.path);
      status.hasOrigin = hasOrigin;
      if (status.slug == null) status.slug = slug;
    }
  }
  if (!status.enabled || !p.exists) return status;
  const sink = await resolveProjectSink(p.path, { discover });
  if (!sink.ok) {
    status.delegateState = sink.reason === 'delegate-invalid' ? 'invalid' : null;
    status.delegateDetail = sink.detail ?? null;
    status.delegateCode = sink.code ?? null;
    status.blocked = sink.code || sink.reason;
    return status;
  }
  status.blocked = null;
  if (sink.delegated) status.delegateState = 'ok';
  status.sinkSlug = sink.slug;
  status.pending = (await listOutbox(sink.slug)).length;
  const copy = branchDirOf(sink.slug, sink.projectDir);
  if (!recordsBySink.has(copy)) recordsBySink.set(copy, countRuns(sink.slug, sink.projectDir));
  const recs = await recordsBySink.get(copy);
  status.runs = recs ? recs.filter(keepProjectRecord(status.slug)).length : null;
  if (sink.delegated) {
    const t = readTeamMetricsPrefs(projectKey(sink.projectDir));
    if (t?.lastError) { status.lastError = t.lastError; status.lastErrorCode = t.lastErrorCode; status.lastErrorHint = t.lastErrorCode === 'PUSH_REJECTED' ? pushHint(t.lastError, PROTECTION_HINT) : null; }
  }
  return status;
}

export async function scanMembers(projectPaths) {
  const members = [];
  for (const path of projectPaths) {
    const prefs = (await discoverProject(path, { force: true }).catch((err) => ({ hasOrigin: null, lastDiscoveryError: String(err?.message || err) })))
      || { hasOrigin: null, lastDiscoveryError: 'could not read this repository' };
    const recs = recordsLocally(prefs) ? await countRuns(prefs.slug, path) : null;
    members.push({
      path, key: projectKey(path), slug: prefs.slug ?? basename(path), hasOrigin: prefs.hasOrigin === true,
      enabled: !!prefs.enabled, delegateTo: prefs.config?.delegateTo ?? null,
      recordsLocally: recordsLocally(prefs),
      enabledAt: prefs.config?.enabledAt ?? null,
      workspaceRuns: recs ? recs.filter((r) => r.target?.kind === 'workspace').length : null,
      error: prefs.lastDiscoveryError ?? null,
    });
  }
  return { members };
}

export async function autoMetricsHome(projectPaths, { scan = scanMembers } = {}) {
  let members;
  try { ({ members } = await scan(projectPaths)); } catch { return null; }
  const recording = (members || []).filter((m) => m.hasOrigin && m.recordsLocally && !m.error);
  return recording.length === 1 ? recording[0].path : null;
}

export async function workspaceMetricsStatus(ws, { discover = false } = {}) {
  const members = [];
  const homeSlug = ws.metricsProject ? (await prefsFor(ws.metricsProject, { discover }))?.slug ?? null : null;
  for (const path of ws.projectPaths) {
    const prefs = await prefsFor(path, { discover }) || {};
    const isHome = !!ws.metricsProject && samePath(path, ws.metricsProject);
    let state; let reason = null;
    let recordsOn = null;
    if (isHome) { state = 'home'; recordsOn = prefs.slug ?? null; }
    else if (prefs.hasOrigin === false) { state = 'not-recording'; reason = 'no origin remote'; }
    else if (prefs.config?.delegateTo && sameMetricsSlug(prefs.config.delegateTo, homeSlug)) { state = 'routed'; recordsOn = homeSlug; }
    else if (prefs.enabled) { state = 'records-elsewhere'; reason = prefs.config?.delegateTo ? `delegates to ${prefs.config.delegateTo}` : 'records on its own branch'; recordsOn = prefs.config?.delegateTo ?? prefs.slug ?? null; }
    else { state = 'not-recording'; reason = 'no worca-metrics branch'; }
    members.push({ path, slug: prefs.slug ?? basename(path), state, reason, recordsOn });
  }
  let home = { state: 'unset', path: null, slug: null, runs: null, detail: null };
  if (ws.metricsProject) {
    const sink = await resolveWorkspaceSink(ws.id, { discover });
    home = { path: ws.metricsProject, slug: homeSlug ?? basename(ws.metricsProject), runs: null, detail: sink.ok ? null : sink.detail, state: sink.ok ? 'ok' : 'stale', code: sink.ok ? null : sink.code,
      record: readTeamMetricsPrefs(projectKey(ws.metricsProject))?.record !== false };
    if (sink.ok) {
      const recs = await countRuns(sink.slug, sink.projectDir);
      home.runs = recs ? recs.filter((r) => matchesWorkspace(r.target, ws)).length : null;
      home.pending = (await listOutbox(sink.slug)).length;
    }
  }
  const count = (s) => members.filter((m) => m.state === s).length;
  return {
    id: ws.id, name: ws.name, projectPaths: ws.projectPaths, home, members,
    counts: { recordsHere: count('home'), routed: count('routed'), notRecording: count('not-recording') + count('records-elsewhere') },
  };
}

export async function routeWorkspaceMembers(workspaceId) {
  const sink = await resolveWorkspaceSink(workspaceId);
  if (!sink.ok) throw metricsError('NOT_ENABLED', sink.detail || 'this workspace has no valid metrics home');
  const results = [];
  for (const path of sink.workspace.projectPaths) {
    if (samePath(path, sink.projectDir)) continue;
    const prefs = (await discoverProject(path, { force: true }).catch(() => null)) || {};
    const slug = prefs.slug ?? basename(path);
    if (prefs.hasOrigin === false) { results.push({ path, slug, result: 'skipped', reason: 'no origin remote' }); continue; }
    if (prefs.enabled) {
      results.push({ path, slug, result: 'skipped', reason: prefs.config?.delegateTo ? `already delegates to ${prefs.config.delegateTo}` : 'already records on its own branch' });
      continue;
    }
    try {
      await enableTeamMetrics(path, { mode: 'delegate', delegateTo: sink.slug });
      results.push({ path, slug, result: 'routed' });
    } catch (err) {
      results.push({ path, slug, result: 'failed', code: err.code || 'ERROR', error: err.message, stderr: err.stderr || null, hint: err.hint || null });
    }
  }
  return { home: sink.slug, results };
}

export function startTeamMetricsBackground({ log = (m) => console.warn(m) } = {}) {
  const tick = async (force) => {
    try { await discoverAll({ force }); } catch (err) { log(`[worca-ui] team metrics discovery: ${err?.message || err}`); }
    // Why: An error that leaves tick() is an unhandled rejection, and that ends the UI server.
    try { await sweepOutboxRetention(); } catch {}
    try { sweepRunLedger(); } catch {}
    try { for (const slug of await listOutboxSlugs()) if ((await listOutbox(slug)).length) scheduleFlush(slug); }
    catch (err) { log(`[worca-ui] team metrics flush: ${err?.message || err}`); }
  };
  tick(true);
  const timer = setInterval(() => tick(false), DISCOVERY_TTL_MS / 2);
  timer.unref?.();
  const offGit = onGitChange((s) => { if (s.available) void tick(true); });
  return () => { offGit(); clearInterval(timer); };
}

export { readRunLedger };

export const _testing = {
  reset() { _scheduled.clear(); _lastFailedAt.clear(); },
};
