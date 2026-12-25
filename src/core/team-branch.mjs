// src/core/team-branch.mjs
// The git protocol of the branches a team shares through the project's own repository: worca-metrics, worca-policy and
// worca-memory. Worca's own credential, none of the project's hooks, one ref fetched and nothing else touched, a detached
// worktree that can be thrown away, one writer at a time, and a cached answer to "does origin have the branch?".
// What a branch holds and how it is written belongs to its own module (metrics/sync.mjs, policy/sync.mjs,
// memory-team.mjs). git-free/team-branch.mjs is the same over the GitHub API, for a project where git is not used.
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

// ---- git ----------------------------------------------------------------------
const NETWORK_GIT = new Set(['fetch', 'push', 'ls-remote', 'clone', 'pull']);

// Env that must never leak into these git calls (e.g. when Worca itself runs under a git hook).
const STRIP_ENV = [
  ...GIT_ENV_DROP,
  // The identity must come from `git config` or the Worca fallback, never from the ambient
  // environment: these beat `-c user.name=…`, so under attribution:'none' a shell/CI that exports
  // GIT_AUTHOR_NAME stamped the developer's real name onto the shared branch (verified).
  'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_AUTHOR_DATE',
  'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_COMMITTER_DATE',
];

/** The URL of origin in `cwd`, or '' (no cwd, no origin, not a repo). */
async function originUrl(cwd) {
  if (!cwd || !gitAvailable()) return '';
  try {
    return await new Promise((ok) => execFile('git', ['remote', 'get-url', 'origin'], { cwd, timeout: 10_000 }, (e, out) => ok(e ? '' : String(out).trim())));
  } catch { return ''; }
}

/** worca's own credential for a network git call on a team branch in `cwd`: team data, never "push as me". */
export async function metricsGitEnv(cwd) {
  if (!hostLookupNeeded()) return githubOnlyEnv('write', { repo: null, asPerson: false });
  const url = await originUrl(cwd);
  return parseRemoteUrl(url) ? gitEnvFor('write', url, { asPerson: false }) : githubOnlyEnv('write', { repo: null, asPerson: false });
}

/** An empty hooks directory. It sits under metrics/, where the first team branch put it; all of them use it. */
const noHooksDir = () => join(worcaHome(), 'metrics', 'no-hooks');

/** Applied to EVERY call: no project hooks (reference-transaction fires on fetch/reset too), no signing prompts.
 *  A hooksPath that does not exist yet simply has no hooks. */
function hookFreeArgs() {
  let dir;
  try { dir = noHooksDir(); } catch { return ['-c', 'commit.gpgsign=false', '-c', 'push.gpgSign=false']; } // no worcaHome (bare unit test): nothing to write anyway
  return ['-c', `core.hooksPath=${dir}`, '-c', 'commit.gpgsign=false', '-c', 'push.gpgSign=false'];
}

/** `base` without STRIP_ENV, non-interactive and untranslated. */
function gitBaseEnv(base) {
  const out = { ...base };
  for (const k of STRIP_ENV) delete out[k];
  // No GIT_SSH_COMMAND override: it would silently beat the user's core.sshCommand (agents, keys).
  // A passphrase prompt is bounded by the per-command timeout instead.
  return { ...out, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', GIT_ASKPASS: '', SSH_ASKPASS: '' };
}

async function defaultGit(cwd, args, { timeoutMs = 60_000, env = null } = {}) {
  // The write credential (it reads too): team branches are fetched and pushed.
  // In App mode a fresh token per call; a failed mint degrades to no credential (git then
  // reports the auth failure the sync already handles) and is logged once per call.
  // Local commands (commit, worktree, read-tree…) get no credential at all.
  let base;
  if (NETWORK_GIT.has(args[0])) {
    // Team data, not a person's work: always worca's own credential, never "push as me".
    const cred = await metricsGitEnv(cwd);
    if (cred.error) console.warn(`[worca] metrics/policy git ${args[0]}: ${cred.error}`);
    base = cred.env;
  } else {
    base = stripHostCredentials(process.env);
  }
  // The worktree shares the project's .git: no planted hook or config command runs (git-guard.mjs).
  let guarded;
  try { guarded = await guardedGitEnv(cwd, { env: { ...gitBaseEnv(base), ...(env || {}) } }); }
  catch (err) { return { ok: false, code: -1, stdout: '', stderr: err.message }; }
  return new Promise((done) => {
    execFile('git', [...hookFreeArgs(), ...args], {
      cwd, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 32 * 1024 * 1024,
      // Non-interactive and untranslated: callers read the stderr (pushHint, isNonFastForward, MISSING_REMOTE_REF).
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

/** What git answered, its words masked before anyone keeps or shows them: git quotes the token of an
 *  `https://<token>@host/…` origin when the host refuses it, and a remote's own lines can echo a login. */
const masked = (r) => ({ ...r, stderr: scrubGitText(r.stderr, Infinity) });

/** One git call on a team branch: worca's own credential for the network, none otherwise.
 *  @returns {Promise<{ok:boolean, code:number, stdout:string, stderr:string}>} */
export async function runTeamGit(cwd, args, opts) {
  return gitAvailable() ? masked(await _gitImpl(cwd, args, opts)) : gitMissingResult();
}

/** A file of a fetched team branch (`spec` is `<ref>:<path>`), in the words of git-free/team-branch.mjs readBranchFile:
 *  `text` null when the branch has none, `{ ok: false }` when git gave no answer, which must not read as "no file". */
export async function showTeamFile(dir, spec) {
  const r = await runTeamGit(dir, ['show', spec], { timeoutMs: 10_000 });
  if (gaveNoAnswer(r, dir)) return { ok: false, stderr: r.stderr.trim() || 'git gave no answer' };
  return { ok: true, text: r.ok ? r.stdout : null };
}

// ---- fetch ----------------------------------------------------------------------
// Two fetches of the SAME repository can collide on refs/remotes/origin/<branch>: discovery fetches outside the
// branch's lock (background tick, page open, the CLI) while a push fetches inside it. Observed: "cannot lock ref
// 'refs/remotes/origin/worca-metrics': is at … but expected …" (git 2.50) and "fetching ref … failed:
// incorrect old value provided" (git 2.53): the push then gave up with records ready to go.
const LOCAL_REF_RACE = /cannot lock ref|incorrect old value provided|unable to update local ref|Unable to create '[^']*\.lock'/;

/** origin has no such branch: the fetch / ls-remote wordings across git versions. */
export const MISSING_REMOTE_REF = /couldn't find remote ref|no such ref|not our ref/i;

/** Fetch ONE team branch into refs/remotes/origin/<branch>: never FETCH_HEAD, never another ref. */
export async function fetchTeamBranch(dir, branch, { timeoutMs = 120_000 } = {}) {
  const refspec = `+refs/heads/${branch}:refs/remotes/origin/${branch}`;
  let r;
  for (let i = 0; i < 3; i++) {
    // --no-write-fetch-head (git ≥ 2.29, older than any git Worca supports): a team-branch fetch must not overwrite
    // the developer's .git/FETCH_HEAD, which a concurrent `git pull` in the project reads.
    r = await runTeamGit(dir, ['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', refspec], { timeoutMs });
    if (r.ok || !LOCAL_REF_RACE.test(r.stderr)) return r;
    await new Promise((res) => setTimeout(res, 50 + Math.floor(Math.random() * 200)));
  }
  return r;
}

// ---- worktree ---------------------------------------------------------------------
/** Remove `dir` as a worktree, and no other: `git worktree prune` also drops a person's own on a disk that is not mounted. */
const forgetTeamWorktree = (projectDir, dir) => runTeamGit(projectDir, ['worktree', 'remove', '--force', dir]);

/** A detached worktree of `ref` at `dir`: null, or git's stderr. Through guardedWorktreeAdd, hook-free like every call. */
async function addBranchWorktree(projectDir, dir, ref) {
  if (!gitAvailable()) return GIT_MISSING.message;
  const add = () => _worktreeAddImpl(projectDir, dir, ref, {
    detach: true, force: true, env: gitBaseEnv(stripHostCredentials(process.env)), configArgs: hookFreeArgs(), timeout: 60_000,
  });
  let r = await add();
  if (!r.ok && !r.replaced) {
    // A half-created directory from the first attempt makes the retry fail with "already exists".
    await rm(dir, { recursive: true, force: true, maxRetries: 10 });
    await forgetTeamWorktree(projectDir, dir);
    r = await add();
  }
  return r.ok ? null : masked(r).stderr;   // a partial clone fetches files here, so origin can refuse here too
}

export async function removeWorktreeDir(dir, projectDir) {
  if (projectDir) await forgetTeamWorktree(projectDir, dir);
  await rm(dir, { recursive: true, force: true, maxRetries: 10 });
  if (projectDir) await forgetTeamWorktree(projectDir, dir);   // git refuses a broken checkout until its folder is gone
}

/** The line that says why for the person, the whole answer beside it. */
const branchError = (code, stderr, fallback = '') => Object.assign(new Error(gitReasonLine(stderr) || fallback), { code, stderr });

/** A git worktree of the project's repository at `dir`, detached at origin/<branch> (the branch must exist on origin).
 *  A corrupted checkout is removed and made again: it holds nothing that is not on origin or in an outbox. */
export async function ensureBranchWorktree(dir, projectDir, branch, { onRecreated = null } = {}) {
  if (existsSync(dir)) {
    if (!gitAvailable()) return dir;   // no git: a health check that cannot run finds no broken checkout — keep the cache
    const top = await runTeamGit(dir, ['rev-parse', '--show-toplevel'], { timeoutMs: 10_000 });
    let healthy = false;
    // .native on both sides: JS realpathSync keeps the caller's case, git reports the on-disk case
    // (a WORCA_HOME spelled with different case / 8.3 names would otherwise recreate it on every flush).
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

// ---- one writer at a time -----------------------------------------------------------
let _queue = createKeyedQueue();
/** `fn` alone on `lockFile`: a queue in this process first, then the lock file other processes see. Not re-entrant. */
export function withQueuedLock(lockFile, fn) { return _queue.run(lockFile, () => withLock(lockFile, fn)); }

// ---- a refused push -------------------------------------------------------------------
/** `hint` (the branch's own advice) when the remote's rules refused the push, else null. `permission`: an answer that
 *  only speaks of permission counts too, for a branch that few people may push to. */
export function pushHint(stderr, hint, { permission = false } = {}) {
  const s = String(stderr || '');
  // GH006 = protected branch, GH013 = repository rulesets, GL-HOOK-ERR = GitLab, pre-receive = bare/self-hosted.
  const refused = /protected|hook declined|pre-receive|GH006|GH013|rule violation|push declined|GL-HOOK|denied/i.test(s) || (permission && /permission/i.test(s));
  return refused ? hint : null;
}

// ---- projects and the cached answer of origin --------------------------------------------
/** The same project, whichever of its folders or worktrees is named. */
export const samePath = (a, b) => {
  if (!a || !b) return false;
  if (resolve(a) === resolve(b)) return true;
  try { return realOnDisk(canonicalProjectRoot(a)) === realOnDisk(canonicalProjectRoot(b)); } catch { return false; }
};

export const DISCOVERY_TTL_MS = 60 * 60_000;
export const DISCOVERY_RETRY_MS = 5 * 60_000;

const isStale = (prefs) => !prefs?.checkedAt || Date.now() - Date.parse(prefs.checkedAt) >= DISCOVERY_TTL_MS;

/**
 * The cached answer to "does origin have this team branch, and what is in it?", for one kind of branch.
 * `readPrefs(projectKey)` reads the cache, `discover(projectDir, opts)` asks origin and fills it, `homeField` is the
 * workspace field that names its home project.
 *
 * prefsFor's `discover`:
 *   true          ask origin when the answer is older than DISCOVERY_TTL_MS
 *   false         the cache only (UI status calls)
 *   'if-missing'  the cache, unless there is no answer at all: then one bounded question (10 s ls-remote, 15 s fetch),
 *                 so a run's start or end never waits on the network. With `refreshStale` an old answer is
 *                 asked for again behind the caller's back: the NEXT run has the new one.
 * A question that fails leaves the cached answer standing.
 */
export function createDiscovery({ readPrefs, discover: ask, homeField, refreshStale = false }) {
  return {
    /** Every registered project plus every workspace's home (homes may be unregistered paths). */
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
        // A FAILED first question writes lastDiscoveryAt but no checkedAt: keyed off checkedAt alone, every run's end
        // would pay the bounded question again while offline. A recent failed try counts as asked.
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
