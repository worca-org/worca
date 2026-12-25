// src/core/git-available.mjs — is git usable on this machine (CONTRACT §0, DECISIONS R3, SEAMS S1/S2).
import { execFile } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { posix } from 'node:path';
import { findOnPath as defaultFindOnPath } from './actions/builtins.mjs';
import { GIT_MISSING } from '../shared/git-missing.mjs';

export { GIT_MISSING };
/** Without git, team branches and plugin sources work on GitHub only (P6 speaks the GitHub API): a Bitbucket one says so. */
export const BITBUCKET_NEEDS_GIT = 'git is required for Bitbucket repositories here: install git where worca runs (without git, team branches and plugin sources work on GitHub only)';
// The HOST is bitbucket.org (or a subdomain: altssh.): after scheme://[user@], or before the first ":" / "/" (scp, host slug).
const BITBUCKET_REF_RE = /^\s*(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/\s]*@)?(?:[a-z0-9-]+\.)*bitbucket\.org(?::|\/|$)/i;
/** The "needs git" message for a slug, URL or remote: Bitbucket's own, else GIT_MISSING's. Code stays GIT_MISSING. */
export function gitMissingMessage(ref) { return BITBUCKET_REF_RE.test(String(ref ?? '')) ? BITBUCKET_NEEDS_GIT : GIT_MISSING.message; }
export const GIT_PROBE_TIMEOUT_MS = 5_000;
/** For every git call the server waits for (execFileSync): git reads .git and the checkout, where an agent can put a pipe
 *  that would hold git, and with it the whole server, for good. */
export const SYNC_GIT_LIMIT = Object.freeze({ timeout: 10_000, killSignal: 'SIGKILL' });
/** Whether a git call that threw is git's own "no" (it ran and ended by itself). Anything else, a git that was too slow and
 *  was ended or one that could not start, is no answer: never read it as "no", and never keep it for good. */
export const gitAnswered = (err) => typeof err?.status === 'number' || (typeof err?.code === 'number' && !err.killed && !err.signal);
const MISSED_FOLDER = /could not open directory '.*': (?!No such file|Not a directory|Too many levels|Permission denied|Operation not permitted|File ?name too long)/;
/** Git's words in English, whatever the server's language is: only that, no other part of the environment changes. */
export const ENGLISH_GIT = Object.freeze({ LANGUAGE: 'en' });
/** The answer `r` ({ ok, stderr, … }) of a git call, as a failed one when it is not whole: git only warns about a folder that it
 *  cannot open (no free handle, a disk that errors) and ends well without what is in it, so the work in there would count as
 *  none. One that is gone by now does not count, nor one that git will never open (no right to it, a path too long for it):
 *  no later try would end better, and the run could neither be applied nor discarded. */
export const wholeAnswer = (r) => (r.ok && MISSED_FOLDER.test(r.stderr) ? { ...r, ok: false } : r);
/** Git's words for a folder that it did not open, and for a tracked file that it could not look at, as in a folder that may only
 *  be listed: that one stands without a word before the path. "warning: unable to access" is about a file of git's own
 *  (.gitignore), and a line that starts with / or ../ about a program that git was to start: a tracked path never does. */
const NOT_SEEN = /(could not open directory '.*)$|^((?!\.{0,2}\/|(?:warning|error|fatal|hint): ).+: (?:Permission denied|Operation not permitted|Input\/output error|Stale (?:NFS )?file handle))$/m;
/** Git's line about the first thing that its answer `r` leaves out because git could not look at it; '' when it saw all. */
export const notSeenBy = (r) => { const said = NOT_SEEN.exec(r.stderr); return said?.[1] ?? said?.[2] ?? ''; };
/** What a commit's result says when git left something out, for whatever reason: nobody has seen what is in there, so what git
 *  calls clean may hold work. `answers`: git's to `status` and, where it ran, to `add -A`: status looks into a new folder only
 *  as far as the first file in it. */
export const unseenIn = (...answers) => (answers.some(notSeenBy) ? { unseen: true } : {});
/** How long an answer worked out without git stands before git is asked again: a git that is held up holds the server for
 *  SYNC_GIT_LIMIT each time. */
export const NO_ANSWER_MS = 60_000;
const MAC_SHIM = '/usr/bin/git';
// worca's macOS stub (nogit-stub.mjs) leads PATH in every terminal, agent and script started while git was missing.
// A worca process started from one (`worca ui restart` in a worca terminal) must neither probe nor spawn it by name,
// or git stays "missing" there after it is installed: drop it from this process's PATH before anything spawns git.
export const pathWithoutNoGitStub = (p) => String(p ?? '').split(':').filter((d) => posix.basename(d) !== 'nogit-bin').join(':');
if (process.platform !== 'win32' && /(^|\/)nogit-bin\/?(:|$)/.test(process.env.PATH ?? '')) process.env.PATH = pathWithoutNoGitStub(process.env.PATH);
const NOT_PROBED = Object.freeze({ available: false, path: null, version: null, reason: 'not-probed', checkedAt: 0 });
const forced = (env, at) => (env.WORCA_GIT === '0' ? { ...NOT_PROBED, reason: 'forced-off', checkedAt: at }
  : env.WORCA_GIT === '1' ? { ...NOT_PROBED, available: true, reason: 'forced-on', checkedAt: at } : null);
const defaultExists = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
// .native: the on-disk spelling (JS realpathSync keeps the caller's case on case-insensitive APFS: /USR/BIN/git).
const defaultRealpath = (p) => { try { return realpathSync.native(p); } catch { return p; } };
const defaultExec = (file, args, { env, timeoutMs }) => new Promise((resolve) => {
  execFile(file, args, { env, timeout: timeoutMs, killSignal: 'SIGKILL', windowsHide: true, encoding: 'utf8' }, (err, stdout) => {
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: String(stdout ?? ''), timedOut: !!err?.killed });
  });
});

export async function probeGit({ env = process.env, platform = process.platform, findOnPath = defaultFindOnPath,
  exec = defaultExec, exists = defaultExists, realpath = defaultRealpath } = {}) {
  const f = forced(env, Date.now());
  if (f) return f;
  // win32: only what a shell-less spawn('git') can start — libuv appends .com then .exe, never .cmd/.bat
  // (lower case: the name git for Windows ships, and what a case-insensitive stat answers).
  // libuv also accepts a quoted entry ("C:\Program Files\Git\cmd"): unquote, so the lookup sees what spawn sees.
  const winEnv = () => ({ ...env, PATH: String(env.PATH ?? env.Path ?? '').split(';').map((d) => d.replace(/^"(.*)"$/, '$1')).join(';'), PATHEXT: '.com;.exe' });
  const hit = findOnPath('git', { env: platform === 'win32' ? winEnv() : env, platform, exists });
  if (!hit) return { ...NOT_PROBED, reason: 'not-on-path', checkedAt: Date.now() };
  const done = (reason, extra = {}) => ({ ...NOT_PROBED, path: hit, reason, checkedAt: Date.now(), ...extra });
  if (platform === 'darwin' && realpath(hit).toLowerCase() === MAC_SHIM) {
    // The CLT shim opens the install dialog whenever it runs without the tools: ask xcode-select, never the shim.
    const xs = await exec('/usr/bin/xcode-select', ['-p'], { env, timeoutMs: GIT_PROBE_TIMEOUT_MS });
    if (xs.timedOut) return done('probe-failed', { timedOut: true });   // a slow xcode-select is not a missing git
    const dir = xs.code === 0 ? xs.stdout.trim() : '';
    if (!dir || !exists(posix.join(dir, 'usr', 'bin', 'git'))) return done('xcode-clt-missing');
  }
  const v = await exec(hit, ['--version'], { env, timeoutMs: GIT_PROBE_TIMEOUT_MS });
  const m = v.code === 0 ? /^git version (\S+)/.exec(v.stdout.trim()) : null;
  // timedOut is a probe-time signal, not part of the stored state (settle() strips it): a slow machine is not a missing git.
  return m ? done('ok', { available: true, version: m[1] }) : done('probe-failed', v.timedOut ? { timedOut: true } : {});
}

let state = NOT_PROBED;
let inflight = null;
let timeouts = 0;                // probes in a row that timed out; one never flips an ok answer, two do
let probeImpl = () => probeGit();
const listeners = new Set();
function commit(next) {
  const prev = state;
  state = Object.freeze({ ...next });
  if (state.available !== prev.available) for (const fn of [...listeners]) { try { fn(state); } catch { /* a listener never breaks the flip */ } }
  return state;
}
function settle(result) {
  const { timedOut, ...next } = result;
  const first = timedOut && state.available && timeouts === 0;
  timeouts = timedOut ? timeouts + 1 : 0;
  return commit(first ? { ...state, checkedAt: next.checkedAt } : next);
}
const envForced = () => forced(process.env, Date.now());
export function gitAvailable() {
  return process.env.WORCA_GIT === '0' ? false : process.env.WORCA_GIT === '1' ? true : state.available;
}
export function currentGitState() { return { ...(envForced() ?? state) }; }
// Stale-while-revalidate: a stale answer that says git IS there (or that a probe failed twice) is returned at once and
// re-probed in the background (a page load must never wait on a slow `git --version`). The first call, `fresh: true`
// and a stale real "missing" (not-on-path, xcode-clt-missing, ...) wait: that probe is a fast PATH scan, and a run
// must not pick folder mode from a minute-old answer after git was installed.
export function gitState({ maxAgeMs = 60_000, fresh = false } = {}) {
  const f = envForced();
  if (f) return Promise.resolve(f);
  const known = state.reason !== 'not-probed';
  if (!known || fresh || Date.now() - state.checkedAt >= maxAgeMs) {
    const wait = !known || fresh || (!state.available && state.reason !== 'probe-failed');
    inflight ??= Promise.resolve().then(probeImpl).then(settle)
      .catch(() => commit({ ...NOT_PROBED, reason: 'probe-failed', checkedAt: Date.now() }))   // never an unhandled rejection
      .finally(() => { inflight = null; });
    if (wait) return inflight.then((s) => ({ ...s }));
  }
  return Promise.resolve({ ...state });
}
export function onGitChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function gitMissingResult() { return { ok: false, stdout: '', stderr: GIT_MISSING.message, code: -1 }; }
export function gitMissingError(ref) { const e = new Error(gitMissingMessage(ref)); e.code = GIT_MISSING.code; return e; }
export const _testing = {
  set(partial = {}) {
    return commit({ ...NOT_PROBED, reason: partial.available === true ? 'forced-on' : 'forced-off', checkedAt: Date.now(), ...partial, available: partial.available === true });
  },
  reset() { state = NOT_PROBED; inflight = null; timeouts = 0; probeImpl = () => probeGit(); },
  useProbe(fn) { probeImpl = fn || (() => probeGit()); },
};
