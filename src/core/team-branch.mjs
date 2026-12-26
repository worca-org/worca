import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { realOnDisk } from './fs-scope.mjs';
import { worcaHome, listProjects } from './projects.mjs';
import { projectKey, canonicalProjectRoot } from './store.mjs';
import { listWorkspaces } from './workspaces.mjs';
import { parseRemoteUrl } from './git-info.mjs';
import { gitEnvFor, githubOnlyEnv, hostLookupNeeded, stripHostCredentials } from './host-credentials.mjs';
import { gitAvailable, gitMissingResult, GIT_MISSING } from './git-available.mjs';
import { guardedGitEnv, guardedWorktreeAdd } from './git-guard.mjs';
import { GIT_ENV_DROP, gaveNoAnswer } from './git-run.mjs';
import { scrubGitText } from './git-text.mjs';
import { createKeyedQueue } from './keyed-queue.mjs';
import { withLock } from './metrics/lock.mjs';
import { gitReasonLine } from '../shared/error-text.mjs';

const NETWORK_GIT = new Set(['fetch', 'push', 'ls-remote', 'clone', 'pull']);

const STRIP_ENV = [
  ...GIT_ENV_DROP,
  'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_AUTHOR_DATE',
  'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_COMMITTER_DATE',
];

async function originUrl(cwd) {
  if (!cwd || !gitAvailable()) return '';
  try {
    return await new Promise((ok) => execFile('git', ['remote', 'get-url', 'origin'], { cwd, timeout: 10_000 }, (e, out) => ok(e ? '' : String(out).trim())));
  } catch { return ''; }
}

export async function metricsGitEnv(cwd) {
  if (!hostLookupNeeded()) return githubOnlyEnv('write', { repo: null, asPerson: false });
  const url = await originUrl(cwd);
  return parseRemoteUrl(url) ? gitEnvFor('write', url, { asPerson: false }) : githubOnlyEnv('write', { repo: null, asPerson: false });
}

const noHooksDir = () => join(worcaHome(), 'metrics', 'no-hooks');

// Why: A signing prompt nobody can answer would hold a team commit until git is killed.
function hookFreeArgs() {
  let dir;
  try { dir = noHooksDir(); } catch { return ['-c', 'commit.gpgsign=false', '-c', 'push.gpgSign=false']; }
  return ['-c', `core.hooksPath=${dir}`, '-c', 'commit.gpgsign=false', '-c', 'push.gpgSign=false'];
}

function gitBaseEnv(base) {
  const out = { ...base };
  for (const k of STRIP_ENV) delete out[k];
  // Why: GIT_SSH_COMMAND set here would silently beat the user's core.sshCommand, with its key and agent.
  return { ...out, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', GIT_ASKPASS: '', SSH_ASKPASS: '' };
}

async function defaultGit(cwd, args, { timeoutMs = 60_000, env = null } = {}) {
  let base;
  if (NETWORK_GIT.has(args[0])) {
    const cred = await metricsGitEnv(cwd);
    if (cred.error) console.warn(`[worca] metrics/policy git ${args[0]}: ${cred.error}`);
    base = cred.env;
  } else {
    // Why: Local git commands get no token: a program that the repository's config starts would inherit it.
    base = stripHostCredentials(process.env);
  }
  let guarded;
  try { guarded = await guardedGitEnv(cwd, { env: { ...gitBaseEnv(base), ...(env || {}) } }); }
  catch (err) { return { ok: false, code: -1, stdout: '', stderr: err.message }; }
  return new Promise((done) => {
    execFile('git', [...hookFreeArgs(), ...args], {
      cwd, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 32 * 1024 * 1024,
      env: guarded,
    }, (err, stdout, stderr) => done({
      ok: !err,
      code: err ? (typeof err.code === 'number' ? err.code : -1) : 0,
      stdout: String(stdout || ''),
      stderr: String(stderr || '') || (err ? String(err.message) : ''),
    }));
  });
}
let _worktreeAddImpl = guardedWorktreeAdd;
let _gitImpl = defaultGit;

const masked = (r) => ({ ...r, stderr: scrubGitText(r.stderr, Infinity) });

export async function runTeamGit(cwd, args, opts) {
  return gitAvailable() ? masked(await _gitImpl(cwd, args, opts)) : gitMissingResult();
}

export async function showTeamFile(dir, spec) {
  const r = await runTeamGit(dir, ['show', spec], { timeoutMs: 10_000 });
  if (gaveNoAnswer(r, dir)) return { ok: false, stderr: r.stderr.trim() || 'git gave no answer' };
  return { ok: true, text: r.ok ? r.stdout : null };
}

const LOCAL_REF_RACE = /cannot lock ref|incorrect old value provided|unable to update local ref|Unable to create '[^']*\.lock'/;

export const MISSING_REMOTE_REF = /couldn't find remote ref|no such ref|not our ref/i;

export async function fetchTeamBranch(dir, branch, { timeoutMs = 120_000 } = {}) {
  const refspec = `+refs/heads/${branch}:refs/remotes/origin/${branch}`;
  let r;
  for (let i = 0; i < 3; i++) {
    r = await runTeamGit(dir, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', refspec], { timeoutMs });
    if (r.ok || !LOCAL_REF_RACE.test(r.stderr)) return r;
    await new Promise((res) => setTimeout(res, 50 + Math.floor(Math.random() * 200)));
  }
  return r;
}

const forgetTeamWorktree = (projectDir, dir) => runTeamGit(projectDir, ['worktree', 'remove', '--force', dir]);

async function addBranchWorktree(projectDir, dir, ref) {
  if (!gitAvailable()) return GIT_MISSING.message;
  const add = () => _worktreeAddImpl(projectDir, dir, ref, {
    detach: true, force: true, env: gitBaseEnv(stripHostCredentials(process.env)), configArgs: hookFreeArgs(), timeout: 60_000,
  });
  let r = await add();
  if (!r.ok && !r.replaced) {
    await rm(dir, { recursive: true, force: true, maxRetries: 10 });
    await forgetTeamWorktree(projectDir, dir);
    r = await add();
  }
  return r.ok ? null : masked(r).stderr;
}

export async function removeWorktreeDir(dir, projectDir) {
  if (projectDir) await forgetTeamWorktree(projectDir, dir);
  await rm(dir, { recursive: true, force: true, maxRetries: 10 });
  if (projectDir) await forgetTeamWorktree(projectDir, dir);
}

const branchError = (code, stderr, fallback = '') => Object.assign(new Error(gitReasonLine(stderr) || fallback), { code, stderr });

export async function ensureBranchWorktree(dir, projectDir, branch, { onRecreated = null } = {}) {
  if (existsSync(dir)) {
    if (!gitAvailable()) return dir;
    const top = await runTeamGit(dir, ['rev-parse', '--show-toplevel'], { timeoutMs: 10_000 });
    let healthy = false;
    // Why: realpathSync keeps the typed letter case, git gives the disk's: a good checkout would be remade.
    try { healthy = top.ok && realpathSync.native(top.stdout.trim()) === realpathSync.native(dir); } catch { healthy = false; }
    if (healthy) return dir;
    await removeWorktreeDir(dir, projectDir);
    onRecreated?.();
  }
  await mkdir(dirname(dir), { recursive: true });
  const f = await fetchTeamBranch(projectDir, branch);
  if (!f.ok) throw branchError('FETCH_FAILED', f.stderr, 'git fetch failed');
  const err = await addBranchWorktree(projectDir, dir, `refs/remotes/origin/${branch}`);
  if (err) throw branchError('WORKTREE_FAILED', err);
  return dir;
}

let _queue = createKeyedQueue();
export function withQueuedLock(lockFile, fn) { return _queue.run(lockFile, () => withLock(lockFile, fn)); }

export function pushHint(stderr, hint, { permission = false } = {}) {
  const s = String(stderr || '');
  const refused = /protected|hook declined|pre-receive|GH006|GH013|rule violation|push declined|GL-HOOK|denied/i.test(s) || (permission && /permission/i.test(s));
  return refused ? hint : null;
}

export const samePath = (a, b) => {
  if (!a || !b) return false;
  if (resolve(a) === resolve(b)) return true;
  try { return realOnDisk(canonicalProjectRoot(a)) === realOnDisk(canonicalProjectRoot(b)); } catch { return false; }
};

export const DISCOVERY_TTL_MS = 60 * 60_000;
export const DISCOVERY_RETRY_MS = 5 * 60_000;

const isStale = (prefs) => !prefs?.checkedAt || Date.now() - Date.parse(prefs.checkedAt) >= DISCOVERY_TTL_MS;

export function createDiscovery({ readPrefs, discover: ask, homeField, refreshStale = false }) {
  return {
    async discoverAll({ force = false } = {}) {
      const paths = new Set((await listProjects()).filter((p) => p.exists).map((p) => p.path));
      for (const w of await listWorkspaces()) if (w[homeField]) paths.add(w[homeField]);
      const out = [];
      for (const p of paths) {
        try { out.push({ path: p, prefs: await ask(p, { force }) }); }
        catch (err) { out.push({ path: p, error: String(err?.message || err) }); }
      }
      return out;
    },

    async prefsFor(projectDir, { discover = true } = {}) {
      const prefs = readPrefs(projectKey(projectDir));
      if (discover === 'if-missing') {
        const asked = prefs?.checkedAt
          || (prefs?.lastDiscoveryAt && Date.now() - Date.parse(prefs.lastDiscoveryAt) < DISCOVERY_RETRY_MS);
        if (!asked) return ask(projectDir, { lsTimeoutMs: 10_000, fetchTimeoutMs: 15_000 }).catch(() => prefs);
        if (refreshStale && isStale(prefs)) void ask(projectDir).catch(() => {});
        return prefs;
      }
      return discover && isStale(prefs) ? ask(projectDir).catch(() => prefs) : prefs;
    },
  };
}

export const _testing = {
  setGit(fn) { _gitImpl = fn; },
  setWorktreeAdd(fn) { _worktreeAddImpl = fn; },
  reset() { _gitImpl = defaultGit; _worktreeAddImpl = guardedWorktreeAdd; _queue = createKeyedQueue(); },
  defaultGit,
};
