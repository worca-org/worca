import { execFile } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { posix } from 'node:path';
import { findOnPath as defaultFindOnPath } from './actions/builtins.mjs';
import { parseRemoteUrl, familyForgeOfHost, FORGE_LABEL } from './forge.mjs';
import { GIT_MISSING } from '../shared/git-missing.mjs';

export { GIT_MISSING };
export const BITBUCKET_NEEDS_GIT = 'git is required for Bitbucket repositories here: install git where worca runs (without git, team branches and plugin sources work on GitHub only)';
const BITBUCKET_REF_RE = /^\s*(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/\s]*@)?(?:[a-z0-9-]+\.)*bitbucket\.org(?::|\/|$)/i;
export const needsGitMessage = (label) => `git is required for ${label} repositories here: install git where worca runs (without git, team branches and plugin sources work on GitHub only)`;
export const isNeedsGitMessage = (m) => m === GIT_MISSING.message || /^git is required for .+ repositories here: /.test(String(m ?? ''));
const hostOfRef = (ref) => parseRemoteUrl(ref)?.host || String(ref ?? '').trim().split('/')[0].toLowerCase();
export function gitMissingMessage(ref) {
  if (BITBUCKET_REF_RE.test(String(ref ?? ''))) return BITBUCKET_NEEDS_GIT;
  const f = familyForgeOfHost(hostOfRef(ref));
  return f ? needsGitMessage(FORGE_LABEL[f]) : GIT_MISSING.message;
}
export const GIT_PROBE_TIMEOUT_MS = 5_000;
export const SYNC_GIT_LIMIT = Object.freeze({ timeout: 10_000, killSignal: 'SIGKILL' });
export const gitAnswered = (err) => typeof err?.status === 'number' || (typeof err?.code === 'number' && !err.killed && !err.signal);
const MISSED_FOLDER = /could not open directory '.*': (?!No such file|Not a directory|Too many levels|Permission denied|Operation not permitted|File ?name too long)/;
export const ENGLISH_GIT = Object.freeze({ LANGUAGE: 'en' });
export const wholeAnswer = (r) => (r.ok && MISSED_FOLDER.test(r.stderr) ? { ...r, ok: false } : r);
const NOT_SEEN = /(could not open directory '.*)$|^((?!\.{0,2}\/|(?:warning|error|fatal|hint): ).+: (?:Permission denied|Operation not permitted|Input\/output error|Stale (?:NFS )?file handle))$/m;
export const notSeenBy = (r) => { const said = NOT_SEEN.exec(r.stderr); return said?.[1] ?? said?.[2] ?? ''; };
export const unseenIn = (...answers) => (answers.some(notSeenBy) ? { unseen: true } : {});
// Why: A git that is held up blocks the whole server on every try, so it is not asked again at once.
export const NO_ANSWER_MS = 60_000;
const MAC_SHIM = '/usr/bin/git';
export const pathWithoutNoGitStub = (p) => String(p ?? '').split(':').filter((d) => posix.basename(d) !== 'nogit-bin').join(':');
if (process.platform !== 'win32' && /(^|\/)nogit-bin\/?(:|$)/.test(process.env.PATH ?? '')) process.env.PATH = pathWithoutNoGitStub(process.env.PATH);
const NOT_PROBED = Object.freeze({ available: false, path: null, version: null, reason: 'not-probed', checkedAt: 0 });
const forced = (env, at) => (env.WORCA_GIT === '0' ? { ...NOT_PROBED, reason: 'forced-off', checkedAt: at }
  : env.WORCA_GIT === '1' ? { ...NOT_PROBED, available: true, reason: 'forced-on', checkedAt: at } : null);
const defaultExists = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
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
  // Why: Windows starts only git.com or git.exe by name, never git.cmd, and also reads quoted PATH entries.
  const winEnv = () => ({ ...env, PATH: String(env.PATH ?? env.Path ?? '').split(';').map((d) => d.replace(/^"(.*)"$/, '$1')).join(';'), PATHEXT: '.com;.exe' });
  const hit = findOnPath('git', { env: platform === 'win32' ? winEnv() : env, platform, exists });
  if (!hit) return { ...NOT_PROBED, reason: 'not-on-path', checkedAt: Date.now() };
  const done = (reason, extra = {}) => ({ ...NOT_PROBED, path: hit, reason, checkedAt: Date.now(), ...extra });
  if (platform === 'darwin' && realpath(hit).toLowerCase() === MAC_SHIM) {
    // Why: Without the developer tools, running /usr/bin/git makes macOS open an install dialog.
    const xs = await exec('/usr/bin/xcode-select', ['-p'], { env, timeoutMs: GIT_PROBE_TIMEOUT_MS });
    if (xs.timedOut) return done('probe-failed', { timedOut: true });
    const dir = xs.code === 0 ? xs.stdout.trim() : '';
    if (!dir || !exists(posix.join(dir, 'usr', 'bin', 'git'))) return done('xcode-clt-missing');
  }
  const v = await exec(hit, ['--version'], { env, timeoutMs: GIT_PROBE_TIMEOUT_MS });
  const m = v.code === 0 ? /^git version (\S+)/.exec(v.stdout.trim()) : null;
  return m ? done('ok', { available: true, version: m[1] }) : done('probe-failed', v.timedOut ? { timedOut: true } : {});
}

let state = NOT_PROBED;
let inflight = null;
let timeouts = 0;
let probeImpl = () => probeGit();
const listeners = new Set();
function commit(next) {
  const prev = state;
  state = Object.freeze({ ...next });
  if (state.available !== prev.available) for (const fn of [...listeners]) { try { fn(state); } catch {} }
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
export function gitState({ maxAgeMs = 60_000, fresh = false } = {}) {
  const f = envForced();
  if (f) return Promise.resolve(f);
  const known = state.reason !== 'not-probed';
  if (!known || fresh || Date.now() - state.checkedAt >= maxAgeMs) {
    const wait = !known || fresh || (!state.available && state.reason !== 'probe-failed');
    inflight ??= Promise.resolve().then(probeImpl).then(settle)
      .catch(() => commit({ ...NOT_PROBED, reason: 'probe-failed', checkedAt: Date.now() }))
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
