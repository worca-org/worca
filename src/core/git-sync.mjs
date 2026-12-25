// src/core/git-sync.mjs
// Base-branch freshness for runs, pickers and Ask Worca (#527): fetch a remote, read how far a
// local branch is from its remote twin, and fast-forward it when — and only when — that is safe.
// Never rebases or resets. The only merges are #620's on a run's FEATURE branch (mergeBaseInto,
// startConflictMerge); a base is only ever fast-forwarded. Every git call goes through an injectable runner
// (_testing.setRunner, mirroring git-info.mjs); nothing here throws.
//
// Freshness is shared ACROSS processes: the UI server and every Ask Worca MCP child import this
// module separately, so "last fetched" is the mtime of the repository's FETCH_HEAD (git writes it
// on every fetch, ours or a person's). The in-memory map only collapses concurrent callers inside
// ONE process onto one `git fetch`; a cross-process ref-lock race is retried, as team-branch.mjs does for its branches.
// No GIT_SSH_COMMAND override (team-branch.mjs `gitBaseEnv`): it would beat the user's core.sshCommand;
// network commands run in their own session instead, so ssh has no tty to prompt on (runGit's `group`).

import { stat, realpath, readdir } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { devNull } from 'node:os';
import { samePath } from './project-kind.mjs';
import { gitEnvFor, stripHostCredentials } from './host-credentials.mjs';
import { worcaHome } from './projects.mjs';
import { parseRemoteUrl, prBaseBranch, listRemotes, resolveRemoteUrl } from './git-info.mjs';
import { forgeOf, linkTargetOf, sameRepo } from './forge.mjs';
import { mapWithCap } from './fanout.mjs';
import { isSafeBranchName } from '../shared/branch-name.mjs';
import { gitAvailable, gitMissingResult } from './git-available.mjs';
import { readRegularText } from './regular-file.mjs';
import { gaveNoAnswer, mustAnswer, runGit, unsaid } from './git-run.mjs';
import { proseHead } from './ask/redact.mjs';
import { classifyFetchError, scrubGitText, scrubGitTail } from './git-text.mjs';

export const INTERACTIVE_TTL_MS = 45_000;
export const INTERACTIVE_TIMEOUT_MS = 8_000;
export const RUN_TIMEOUT_MS = 60_000;
export { isSafeBranchName };
export { classifyFetchError, scrubGitText, scrubGitTail };
export { SYNC_EXECUTION_ID } from '../shared/graph/constants.mjs';   // 'x:sync:1' (plan §4.2)
const LOCAL_TIMEOUT_MS = 30_000;
const FF_TIMEOUT_MS = 120_000;
const LOCAL_REF_RACE = /cannot lock ref|incorrect old value provided|unable to update local ref|Unable to create '[^']*\.lock'/;
const QUIET_ENV = Object.freeze({ LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GIT_PAGER: 'cat', GIT_OPTIONAL_LOCKS: '0' });

/** The commands that may talk to the remote: runGit gives them their own process group, so ssh cannot prompt on this
 *  terminal and a timeout ends it with git. core.sshCommand and ssh-agent keep working (C6 still holds).
 *  `merge` is one too (v8): worca's own clones are blobless (clone-project.mjs `runClone`,
 *  --filter=blob:none), so a fast-forward that checks out new files lazily fetches their blobs.
 *  `merge-tree` likewise (#620): it reads the blobs of both sides, which a blobless clone fetches lazily.
 *  `cat-file` likewise (readBlob): a blob a blobless clone does not hold yet is fetched lazily. */
const NETWORK_CMDS = new Set(['fetch', 'merge', 'merge-tree', 'cat-file']);
/** Every git-sync call runs with git-guard.mjs's env (security G2): `reference-transaction` fires on
 *  fetch / update-ref / branch and `post-merge` on merge --ff-only, with the spawn env — worca's GitHub
 *  credential included — and run worktrees share the project's .git/hooks and .git/config, so an agent
 *  could plant a hook, a core.fsmonitor command or a smudge filter there. hookFreeArgs is the same
 *  hooks-off set for a repository worca made itself (marketplace-publish's scratch clone): on POSIX
 *  the null device, which can hold no hooks; on Windows, a worca-home folder that does not exist. */
export function hookFreeArgs() {
  let dir = devNull;
  if (process.platform === 'win32') { try { dir = join(worcaHome(), 'no-hooks'); } catch { /* devNull */ } }
  return ['-c', `core.hooksPath=${dir}`, '-c', 'core.fsmonitor=false', '-c', 'http.sslVerify=true'];
}
/** Default runner: `git args` in cwd → { ok, stdout, stderr, code, timedOut }. Never throws.
 *  `env` REPLACES process.env (a githubEnv() result is already a full env); QUIET_ENV always wins.
 *  A timeout asks git to stop before it kills it, so git can remove its *.lock files. */
async function defaultRun(args, { cwd, timeoutMs = LOCAL_TIMEOUT_MS, env = null, startSignal } = {}) {
  const fullEnv = { ...(env || stripHostCredentials(process.env)), ...QUIET_ENV };
  return { timedOut: false, ...await runGit(cwd, args, { timeout: timeoutMs, fullEnv, startSignal, kill: 'term', group: NETWORK_CMDS.has(args[0]) }) };
}
let _runner = defaultRun; const _run = (args, o) => (gitAvailable() ? _runner(args, o) : Promise.resolve({ ...gitMissingResult(), timedOut: false }));
/** A write for a run: throws instead of starting it once `signal` is aborted. One that runs by then ends by itself. */
const runWrite = (args, signal, o) => _run(args, { ...o, startSignal: signal }).then((r) => { if (!r.ok) signal?.throwIfAborted(); return r; });
const inflight = new Map();   // `${realpath}\0${remote}` -> Promise<fetch result>
// Negative cache: a failed fetch does not refresh FETCH_HEAD, so without this every
// interactive caller offline would wait the full timeout again. Only callers that
// accept a cache (maxAgeMs > 0) see it; the run's Sync stage (maxAgeMs 0) always retries.
const failed = new Map();     // same key -> { at, result }
const ownFetch = new Map();   // same key -> FETCH_HEAD mtime right after THIS process's last good fetch
// A failed fetch truncates FETCH_HEAD (and bumps its mtime), so the disk forgets the last good
// fetch. Remember it here for DISPLAY only ("Last fetched …"); freshness decisions never read it.
const lastGood = new Map();   // same key -> ms of the last good fetch this process saw

// ── names, text ──────────────────────────────────────────────────────────────
/** A configured remote NAME (never a URL, never an option). */
export function isSafeRemoteName(s) {
  return typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(s);
}
/**
 * The remote whose repository is the pull request's, so its base can be fetched from there. The FETCH URL decides (the
 * base is fetched); one that names no hosted repository (a local mirror) falls back to listRemotes' identity (the push
 * URL). `prefer` wins among several matches, else git's order. null: no match, an unrecognised URL, or git failed.
 */
export async function prBaseRemote(projectDir, prUrl, { prefer = null } = {}) {
  try {
    const target = linkTargetOf(prUrl);
    if (target?.kind !== 'repo') return null;
    const list = await listRemotes(projectDir);
    const names = [];
    for (const r of list.remotes) {
      if (isSafeRemoteName(r.name) && sameRepo(await resolveRemoteUrl(r.fetchUrl) || r, target)) names.push(r.name);
    }
    return names.includes(prefer) ? prefer : names[0] ?? null;
  } catch { return null; }
}
/** One word for a status object (see SyncBlock.state). Pure. */
export function syncState(s) {
  if (!s || !s.ok || s.uncompared) return 'unknown';
  if (!s.hasRemote) return s.hasLocal ? 'no-upstream' : 'missing';
  if (!s.hasLocal) return 'remote-only';
  if (s.ahead > 0 && s.behind > 0) return 'diverged';
  if (s.behind > 0) return 'behind';
  if (s.ahead > 0) return 'ahead';
  return 'up-to-date';
}
const iso = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);
const short = (sha) => (sha ? String(sha).slice(0, 7) : '—');

// ── low-level reads ──────────────────────────────────────────────────────────
/** The commit of `ref`, null when git knows none; throws when git gave no answer, which is not "no such ref". */
async function shaOf(dir, ref) {
  const r = mustAnswer(await _run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: dir }), dir);
  return r.ok && r.stdout.trim() ? r.stdout.trim() : null;
}
/** The branch the HEAD of `dir` is on (refs/heads/…), null when detached; throws when git gave no answer. */
async function headRef(dir) {
  const r = mustAnswer(await _run(['symbolic-ref', '-q', 'HEAD'], { cwd: dir }), dir);
  return r.ok ? r.stdout.trim() : null;
}
/** That throw as an answer: a refusal that is worth asking again. */
const noAnswer = (err) => ({ ok: false, kind: 'failed', uncompared: true, error: scrubGitText(err.message) });
/** `fn` with every such throw inside it as its answer. */
const answering = (fn) => (...args) => fn(...args).catch((err) => { if (err.code === 'NO_ANSWER') return noAnswer(err); throw err; });
/** A failed call in words: what git printed, else how it ended. */
const failText = (r, what) => scrubGitText(r.stderr) || (r.timedOut ? `git ${what} took too long` : `git ${what} exited ${r.code}`);
/** How far <base> and <remote>/<base> have moved apart; null when git could not count, which is never "up to date". */
async function countApart(dir, base, remote) {
  const c = await _run(['rev-list', '--left-right', '--count', `refs/heads/${base}...refs/remotes/${remote}/${base}`, '--'], { cwd: dir });
  const m = /^(\d+)\s+(\d+)/.exec(c.stdout.trim());
  return c.ok && m ? { ahead: Number(m[1]), behind: Number(m[2]) } : null;
}
const repoKey = async (dir, remote) => `${await realpath(dir).catch(() => resolve(dir))}\0${remote}`;
async function fetchHeadPath(dir) {
  const r = await _run(['rev-parse', '--git-path', 'FETCH_HEAD'], { cwd: dir });
  if (!r.ok || !r.stdout.trim()) return null;
  const p = r.stdout.trim();
  return isAbsolute(p) ? p : join(dir, p);
}
/** How git can name a remote inside FETCH_HEAD (builtin/fetch.c): the URL without
 *  `user[:pass]@`, trailing slashes and one trailing ".git". Both the fully anonymised form
 *  and the scp form that keeps `user@` are accepted. Credential-free by construction. */
export function fetchHeadUrls(url) {
  const trim = (s) => s.replace(/\/+$/, '').replace(/\.git$/, '');
  const noCred = String(url || '').trim().replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]+@/i, '$1');
  return [...new Set([trim(noCred), trim(noCred.replace(/^[^@/:]+@(?=[^/:]+:)/, ''))])].filter(Boolean);
}
/** When `remote` was last fetched (ms), or null. FETCH_HEAD is rewritten by a fetch of ANY
 *  remote, so its mtime counts only when this process's own last fetch of this remote wrote it,
 *  or when one of its lines names this remote's URL (a person's `git fetch upstream` must never
 *  make origin look fresh). */
async function remoteFetchedMs(dir, key, urls) {
  const p = await fetchHeadPath(dir);
  if (!p) return null;
  let ms;
  try { ms = (await stat(p)).mtimeMs; } catch { return null; }
  if (ownFetch.get(key) === ms) return ms;
  let text = '';
  try { text = await readRegularText(p); } catch { return null; }
  const lines = text.split('\n');
  if (!(urls || []).some((u) => lines.some((l) => l.endsWith(` of ${u}`)))) return null;
  if (!(lastGood.get(key) >= ms)) lastGood.set(key, ms);
  return ms;
}
/** For display: the last good fetch, surviving a failed fetch that emptied FETCH_HEAD. */
async function shownFetchedMs(dir, key, urls) {
  return (await remoteFetchedMs(dir, key, urls)) ?? lastGood.get(key) ?? null;
}
async function lastFetchedMs(dir, remote, info = null) {
  if (!info?.ok || info.name !== remote) info = await remoteInfo(dir, remote);
  return info.ok ? shownFetchedMs(dir, await repoKey(dir, remote), info.fetchUrls) : null;
}
/** ISO time `remote` was last fetched into `dir` (any process, or a person), or null. No network.
 *  `info` is remoteInfo's answer for that remote when the caller already has it (one git call fewer). */
export async function lastFetchedAt(dir, { remote = 'origin', info = null } = {}) {
  return dir && isSafeRemoteName(remote) ? iso(await lastFetchedMs(dir, remote, info)) : null;
}
/** { sha, at } of a ref's tip commit, or null. */
export async function commitInfo(dir, ref) {
  const r = await _run(['log', '-1', '--no-color', '--format=%H%x1f%ct', ref, '--'], { cwd: dir });
  if (!r.ok || !r.stdout.trim()) return null;
  const [sha, ct] = r.stdout.trim().split('\x1f');
  return { sha, at: iso(Number(ct) * 1000) };
}
/** Commits reachable from `to` and not from `from`; null when unknown (a missing ref must
 *  never read as "0 = not moved"). */
export async function commitsBetween(dir, from, to) {
  if (!from || !to || /^-/.test(from) || /^-/.test(to)) return null;
  const r = await _run(['rev-list', '--count', `${from}..${to}`, '--'], { cwd: dir });
  if (!r.ok) return null;
  const n = Number.parseInt(r.stdout.trim(), 10);
  return Number.isFinite(n) ? n : null;
}
// git and Node can spell one directory differently (drive-letter / path case, 8.3 short names,
// symlinked parents). Compare canonical paths (samePath: case-insensitively where the filesystem is).
async function canonPath(p) { return resolve(await realpath(p).catch(() => p)); }

/** Canonical absolute paths of the worktrees that have refs/heads/<base> checked out; null when
 *  git could not list them; throws when it gave no answer. */
async function checkoutsOf(dir, base) {
  const r = mustAnswer(await _run(['worktree', 'list', '--porcelain'], { cwd: dir }), dir);
  if (!r.ok) return null;                  // unknown: callers must treat the branch as in use
  const out = [];
  let cur = null;
  for (const line of (r.ok ? r.stdout : '').split(/\r?\n/)) {
    if (line.startsWith('worktree ')) cur = line.slice('worktree '.length).trim();
    else if (line.trim() === `branch refs/heads/${base}` && cur) out.push(await canonPath(cur));
  }
  return out;
}

/** 'a rebase' / 'a bisect' when a worktree is in the middle of one that started from refs/heads/<base>,
 *  '' when none is, null when git could not say. HEAD is detached there, so `worktree list` no longer
 *  names the branch, yet `rebase --abort` / `bisect reset` will put it back where it was: moving it
 *  meanwhile would leave the moved-to commits on no branch. */
async function operationOn(dir, base) {
  const r = await _run(['rev-parse', '--git-common-dir'], { cwd: dir });
  if (!r.ok || !r.stdout.trim()) return null;
  const common = isAbsolute(r.stdout.trim()) ? r.stdout.trim() : join(dir, r.stdout.trim());
  const gitDirs = [common, ...(await readdir(join(common, 'worktrees')).catch(() => [])).map((w) => join(common, 'worktrees', w))];
  const read = (f) => readRegularText(f).then((t) => t.trim(), () => '');
  for (const gd of gitDirs) {
    for (const f of ['rebase-merge/head-name', 'rebase-apply/head-name']) if (await read(join(gd, f)) === `refs/heads/${base}`) return 'a rebase';
    const bisect = await read(join(gd, 'BISECT_START'));
    if (bisect === base || bisect === `refs/heads/${base}`) return 'a bisect';
  }
  return '';
}
/** The refusal to move <base> for that, or null. Throws when git could not say: a commit put there under a rebase is lost. */
async function operationRefusal(dir, base) {
  const busy = await operationOn(dir, base);
  if (busy === null) throw unsaid(`git did not say whether ${base} is in the middle of a rebase or a bisect`);
  return busy ? { ok: false, kind: 'in-use', error: `${base} is in the middle of ${busy}: finish or abort it first` } : null;
}

// ── remote + fetch ───────────────────────────────────────────────────────────
/** The remote's display label (host/owner/repo, credential-free), its github "owner/name", and whether it is Azure DevOps, Bitbucket or a Bitbucket Server. */
export async function remoteInfo(dir, remote = 'origin') {
  if (!isSafeRemoteName(remote)) return { ok: false, kind: 'bad-remote', error: 'invalid remote name' };
  const r = await _run(['remote', 'get-url', remote], { cwd: dir });
  if (gaveNoAnswer(r, dir)) return { ok: false, kind: r.timedOut ? 'timeout' : 'failed', error: failText(r, 'remote get-url') };
  if (!r.ok || !r.stdout.trim()) return { ok: false, kind: 'no-remote', error: `no remote named "${remote}"` };
  const url = r.stdout.trim();
  const p = parseRemoteUrl(url);
  const info = { ok: true, name: remote, label: p ? `${p.host}/${p.owner}/${p.repo}` : scrubGitText(url, 200),
    githubRepo: p && p.host === 'github.com' ? `${p.owner}/${p.repo}` : null,
    azure: forgeOf(p) === 'azure', bitbucket: forgeOf(p) === 'bitbucket', bitbucketServer: forgeOf(p) === 'bitbucket-server',
    host: p?.host || null, fetchUrls: fetchHeadUrls(url) };
  // For readCred. Not enumerable, so a copy, a log line or an answer made of this object never carries it: it can hold a token.
  return Object.defineProperty(info, 'url', { value: url });
}

/** worca's server-side READ credential for the remote's host (App mode mints per call), for the person a GitHub fetch is
 *  made for when they connected their account; other hosts: this machine's git. */
const readCred = (info) => gitEnvFor('read', info.url, { readAsPerson: true });

async function runFetch(key, dir, info, timeoutMs) {
  const cred = await readCred(info);
  let r;
  for (let i = 0; i < 3; i++) {
    r = await _run(['fetch', '--prune', '--no-tags', info.name], { cwd: dir, env: cred.env, timeoutMs });
    if (r.ok || r.timedOut || !LOCAL_REF_RACE.test(r.stderr)) break;
    await new Promise((res) => setTimeout(res, 50 + Math.floor(Math.random() * 200)));
  }
  if (r.ok) {
    const p = await fetchHeadPath(dir);
    const ms = p ? await stat(p).then((s) => s.mtimeMs, () => null) : null;
    if (ms) { ownFetch.set(key, ms); lastGood.set(key, ms); }
    return { ok: true, fetchedAt: iso(ms) || iso(Date.now()), cached: false };
  }
  const fetchedAt = iso(await shownFetchedMs(dir, key, info.fetchUrls));   // this remote's last good fetch
  return {
    ok: false, kind: r.timedOut ? 'timeout' : classifyFetchError(r.stderr), timeoutMs, fetchedAt,
    error: scrubGitText(r.stderr) || (r.timedOut ? `git fetch timed out after ${timeoutMs} ms` : `git fetch exited ${r.code}`),
    ...(cred.error ? { credentialError: scrubGitText(cred.error, 300) } : {}),
  };
}

function startFetch(key, dir, info, timeoutMs, signal) {
  signal?.throwIfAborted();   // only here: others may wait for the fetch, and a Stop of this run is not theirs
  const p = runFetch(key, dir, info, timeoutMs)
    .then((r) => { if (r.ok) failed.delete(key); else failed.set(key, { at: Date.now(), result: r }); return r; })
    .finally(() => { if (inflight.get(key) === p) inflight.delete(key); });
  inflight.set(key, p);
  return p;
}

/**
 * `git fetch --prune --no-tags <remote>`, deduplicated per repository+remote inside this process, skipped when FETCH_HEAD is
 * younger than `maxAgeMs` (0 = always fetch). Throws instead of starting one once `signal` is aborted; one that runs goes on.
 * → { ok:true, fetchedAt, cached } | { ok:false, kind, error, fetchedAt }
 */
export async function fetchRemote(dir, { remote = 'origin', timeoutMs = INTERACTIVE_TIMEOUT_MS, maxAgeMs = 0, signal } = {}) {
  if (!dir) return { ok: false, kind: 'failed', error: 'projectDir is required' };
  const info = await remoteInfo(dir, remote);
  if (!info.ok) return info;
  const key = await repoKey(dir, remote);
  if (maxAgeMs > 0) {
    const at = await remoteFetchedMs(dir, key, info.fetchUrls);
    const fail = failed.get(key);
    // A failure newer than the last good FETCH_HEAD wins (a killed fetch can even touch FETCH_HEAD).
    if (fail && Date.now() - fail.at < maxAgeMs && (!at || fail.at >= at)) return { ...fail.result, cached: true };
    if (at && Date.now() - at < maxAgeMs && !(fail && fail.at >= at)) return { ok: true, fetchedAt: iso(at), cached: true };
  }
  const running = inflight.get(key);
  if (!running) return startFetch(key, dir, info, timeoutMs, signal);
  // Joining a LONGER-bounded fetch (the background tick's or a run's 60 s) must not stretch a
  // person's 8 s wait (v8): race it against this caller's own bound. The shared fetch continues.
  let bound = null;
  const shared = await Promise.race([running, new Promise((res) => {
    bound = setTimeout(() => res({ ok: false, kind: 'timeout', timeoutMs, joined: true,
      fetchedAt: null, error: `git fetch timed out after ${timeoutMs} ms` }), timeoutMs);
    bound.unref?.();
  })]);
  clearTimeout(bound);
  if (shared.joined) return { ...shared, fetchedAt: iso(await shownFetchedMs(dir, key, info.fetchUrls)) };
  // Joined a SHORTER-bounded fetch (a person's 8 s) that timed out: a longer caller (the run's
  // 60 s Sync stage) tries once on its own bound instead of inheriting the timeout.
  if (!shared.ok && shared.kind === 'timeout' && timeoutMs > (shared.timeoutMs || 0)) {
    return inflight.get(key) || startFetch(key, dir, info, timeoutMs, signal);
  }
  return shared;
}

/**
 * Fetch a pull request's head into the remote-tracking ref `refs/remotes/<remote>/worca-pr-<n>`, so a run can start
 * from `<remote>/worca-pr-<n>` (#711's PR review). GitHub serves every PR (a fork's too) at `refs/pull/<n>/head`;
 * Azure DevOps has no such ref, so its caller names the PR's source `branch` instead.
 * → { ok:true, ref, sha } | { ok:false, kind, error }
 */
export async function fetchPullHead(dir, { remote = 'origin', number, branch = null, timeoutMs = RUN_TIMEOUT_MS } = {}) {
  const n = Number(number);
  if (!dir || !Number.isSafeInteger(n) || n <= 0) return { ok: false, kind: 'failed', error: 'a project and a pull request number are required' };
  if (!isSafeRemoteName(remote)) return { ok: false, kind: 'failed', error: `invalid remote ${remote}` };
  if (branch !== null && !isSafeBranchName(branch)) return { ok: false, kind: 'failed', error: `invalid branch ${branch}` };
  const info = await remoteInfo(dir, remote);
  if (!info.ok) return info;
  const cred = await readCred(info);
  const local = `refs/remotes/${remote}/worca-pr-${n}`;
  const r = await _run(['fetch', '--no-tags', info.name, `+${branch ? `refs/heads/${branch}` : `refs/pull/${n}/head`}:${local}`], { cwd: dir, env: cred.env, timeoutMs });
  if (!r.ok) {
    return { ok: false, kind: r.timedOut ? 'timeout' : classifyFetchError(r.stderr),
      error: scrubGitText(r.stderr) || (r.timedOut ? `git fetch timed out after ${timeoutMs} ms` : `git fetch exited ${r.code}`) };
  }
  const sha = await _run(['rev-parse', '--verify', `${local}^{commit}`], { cwd: dir });
  return { ok: true, ref: `${remote}/worca-pr-${n}`, sha: sha.ok ? String(sha.stdout || '').trim() : null };
}

/** No network. The last failed fetch of `remote` when it is newer than its last good one (the
 *  rule fetchRemote's cache uses), else null: a status read must still read Offline after a
 *  background refresh or a Sync that could not fetch. Server clock on both sides. */
async function standingFailure(dir, remote) {
  const key = await repoKey(dir, remote);
  const fail = failed.get(key);
  if (!fail) return null;                  // the common case: no git spawn at all
  const info = await remoteInfo(dir, remote);
  if (!info.ok) return null;
  const at = await remoteFetchedMs(dir, key, info.fetchUrls);
  return !at || fail.at >= at ? fail.result : null;
}

// ── status ───────────────────────────────────────────────────────────────────
/** No network. How far refs/heads/<base> is from refs/remotes/<remote>/<base>; `uncompared: true` (state 'unknown', no
 *  counts) when git could not say. */
export async function syncStatus(dir, { base, remote = 'origin' } = {}) {
  if (!dir) return { ok: false, kind: 'failed', error: 'projectDir is required' };
  if (!isSafeBranchName(base)) return { ok: false, kind: 'bad-base', error: 'not a syncable branch name' };
  if (!isSafeRemoteName(remote)) return { ok: false, kind: 'bad-remote', error: 'invalid remote name' };
  const read = await Promise.all([
    shaOf(dir, `refs/heads/${base}`), shaOf(dir, `refs/remotes/${remote}/${base}`), lastFetchedMs(dir, remote),
    _run(['rev-parse', '--show-toplevel'], { cwd: dir }), _run(['rev-parse', '--is-shallow-repository'], { cwd: dir }),
    checkoutsOf(dir, base).catch(() => null), headRef(dir).catch(() => undefined),   // what is missing here is asked for again before anything moves
  ]).catch(noAnswer);
  if (read.error) return read;
  const [headSha, remoteSha, fetched, top, shallow, listed, head] = read;
  const checkouts = listed || [];
  const here = top.ok && top.stdout.trim() ? await canonPath(top.stdout.trim()) : null;
  const matchesHere = (p) => !!here && samePath(p, here);
  // dir's own HEAD is authoritative for "checked out HERE" — no path comparison involved. A
  // spelling mismatch must not make a person's own checkout read as "in use elsewhere", which
  // would stop Sync from ever fast-forwarding it (plan §0.5).
  const headIsBase = head === `refs/heads/${base}`;
  const checkedOutHere = headIsBase || checkouts.some(matchesHere);
  let checkedOutElsewhere = checkouts.filter((p) => !matchesHere(p));
  // HEAD here names the base but no line matched `here` (a spelling difference). git lets a branch be
  // checked out in ONE worktree, so a single remaining line is this one. Anything else stays
  // "elsewhere" → fastForward refuses with in-use (safe: nothing moves).
  if (headIsBase && !checkouts.some(matchesHere) && checkedOutElsewhere.length === 1) checkedOutElsewhere = [];
  const apart = headSha && remoteSha && headSha !== remoteSha ? await countApart(dir, base, remote) : { ahead: 0, behind: 0 };
  let dirtyCount = 0;
  if (checkedOutHere) {
    const st = await _run(['status', '--porcelain', '--untracked-files=no'], { cwd: dir });
    dirtyCount = st.ok ? st.stdout.split('\n').filter(Boolean).length : 0;
  }
  const out = {
    ok: true, base, remote, hasLocal: !!headSha, hasRemote: !!remoteSha, headSha, remoteSha, ahead: apart?.ahead ?? 0, behind: apart?.behind ?? 0,
    ...(apart ? {} : { uncompared: true }), dirty: dirtyCount > 0, dirtyCount, detached: head === null, checkedOutHere, checkedOutElsewhere, worktreesUnknown: listed === null,
    shallow: shallow.ok && shallow.stdout.trim() === 'true', fetchedAt: iso(fetched),
  };
  out.state = syncState(out);
  return out;
}

/** The commits on <remote>/<base> that <base> lacks, newest first (≤ 50). */
export async function incomingCommits(dir, { base, remote = 'origin', limit = 20 } = {}) {
  if (!isSafeBranchName(base) || !isSafeRemoteName(remote)) return [];
  const n = Math.min(Math.max(1, Math.trunc(Number(limit)) || 20), 50);
  const r = await _run(['log', '--no-color', `--max-count=${n}`, '--format=%H%x1f%ct%x1f%an%x1f%s',
    `refs/heads/${base}..refs/remotes/${remote}/${base}`, '--'], { cwd: dir });
  if (!r.ok) return [];
  return r.stdout.split('\n').filter(Boolean).map((line) => {
    const [sha, ct, author, subject] = line.split('\x1f');
    return { sha, at: iso(Number(ct) * 1000), author: String(author || '').slice(0, 120), subject: proseHead(subject || '', 200) };
  });
}

// ── writes (fast-forward only) ───────────────────────────────────────────────
/** Create refs/heads/<base> tracking <remote>/<base> when only the remote has it. Once `signal` is aborted it throws instead. */
export const ensureLocalBranch = answering(async (dir, { base, remote = 'origin', signal } = {}) => {
  if (!isSafeBranchName(base) || !isSafeRemoteName(remote)) return { ok: false, kind: 'bad-base', error: 'invalid branch or remote name' };
  if (await shaOf(dir, `refs/heads/${base}`)) return { ok: true, created: false };
  const target = await shaOf(dir, `refs/remotes/${remote}/${base}`);
  if (!target) return { ok: false, kind: 'missing', error: `${base} exists neither locally nor on ${remote}` };
  const r = mustAnswer(await runWrite(['branch', '--track', base, `refs/remotes/${remote}/${base}`], signal, { cwd: dir }), dir);
  if (!r.ok) return { ok: false, kind: 'failed', error: scrubGitText(r.stderr) };
  return { ok: true, created: true, from: null, to: target, commits: 0 };
});

/**
 * Fast-forward refs/heads/<base> to the LAST FETCHED <remote>/<base>. Refuses anything that
 * is not a fast-forward, a dirty checked-out base, and a base checked out in another worktree.
 * Checked out here + clean → `git merge --ff-only`; not checked out → CAS `git update-ref`. Neither starts once `signal` is aborted: it throws.
 */
export const fastForward = answering(async (dir, { base, remote = 'origin', signal } = {}) => {
  const s = await syncStatus(dir, { base, remote });
  if (!s.ok) return s;
  if (!s.hasRemote) return { ok: false, kind: 'no-upstream', error: `${remote}/${base} does not exist`, status: s };
  if (!s.hasLocal) return ensureLocalBranch(dir, { base, remote, signal });
  if (s.uncompared) return { ok: false, kind: 'failed', uncompared: true, error: `git could not compare ${base} with ${remote}/${base}`, status: s };
  if (s.behind === 0) return { ok: true, from: s.headSha, to: s.headSha, commits: 0, status: s };
  if (s.ahead > 0) return { ok: false, kind: 'diverged', ahead: s.ahead, behind: s.behind, status: s };
  const elsewhere = s.worktreesUnknown && !s.checkedOutHere ? await checkoutsOf(dir, base) : s.checkedOutElsewhere;
  if (!elsewhere || elsewhere.length) return { ok: false, kind: 'in-use', paths: elsewhere || [], status: s };
  let r;
  if (s.checkedOutHere) {
    if (s.dirty) return { ok: false, kind: 'dirty', dirtyCount: s.dirtyCount, status: s };
    // `merge` acts on whatever HEAD is NOW: re-check it (a person may have run `git checkout -b feat`
    // since syncStatus), and merge the SHA we measured, not the remote-tracking ref, which a fetch
    // in another process (an Ask child) can move in between. `to`/`commits` then stay exact, and
    // the harness re-points the diff base to exactly the commit HEAD moved to.
    // A blobless clone fetches the new files' blobs during the checkout: give the merge the same
    // read credential the fetch had (v8), or a private hosted repo fails every fast-forward.
    // Minting can take a network round trip, so HEAD is re-checked after it, right before the merge.
    const info = await remoteInfo(dir, remote);
    const cred = info.ok && (info.githubRepo || info.azure || info.bitbucket || info.bitbucketServer) ? await readCred(info) : null;
    if (await headRef(dir) !== `refs/heads/${base}`) return { ok: false, kind: 'in-use', paths: [], status: s };
    r = await runWrite(['merge', '--ff-only', '--no-stat', '-q', s.remoteSha], signal, { cwd: dir, timeoutMs: FF_TIMEOUT_MS, env: cred ? cred.env : null });
  } else {
    // Belt and braces: update-ref on a CHECKED-OUT branch would move HEAD under that checkout's index and files (they would
    // read as a staged revert of every upstream commit). Re-read right before writing, and refuse when anything has it.
    const [again, headNow] = await Promise.all([checkoutsOf(dir, base), headRef(dir)]);
    if (!again || again.length || headNow === `refs/heads/${base}`) return { ok: false, kind: 'in-use', paths: again, status: s };
    r = await runWrite(['update-ref', '-m', `worca sync: fast-forward ${base} to ${remote}/${base}`,
      `refs/heads/${base}`, s.remoteSha, s.headSha], signal, { cwd: dir });
  }
  if (!r.ok) {
    const e = String(r.stderr || '');
    // Re-read: the refusal usually means <base> moved meanwhile (a commit, or a lost update-ref
    // compare-and-swap), and the caller's message must show the counts as they are NOW.
    const now = await syncStatus(dir, { base, remote });
    const status = now.ok ? now : s;
    const kind = /would be overwritten|untracked working tree/i.test(e) ? 'dirty'
      : (/Not possible to fast-forward|diverg/i.test(e) || status.state === 'diverged') ? 'diverged' : 'failed';
    if (kind === 'failed') mustAnswer(r, dir);
    return { ok: false, kind, error: scrubGitText(e), ...(kind === 'diverged' ? { ahead: status.ahead, behind: status.behind } : {}), status };
  }
  return { ok: true, from: s.headSha, to: s.remoteSha, commits: s.behind };
});

/**
 * Fast-forward refs/heads/<base> to the LOCAL commit `to` — the merge back of a run on its
 * source branch (branch.sameAsSource). Same rules as fastForward: only ever a fast-forward;
 * a base checked out HERE (dir's own HEAD — pass the project dir, never the run worktree) moves
 * only when that checkout is clean (`git merge --ff-only --no-overwrite-ignore`: an ignored local file the
 * run's commits add is never replaced); a base checked out in ANOTHER worktree
 * is refused; otherwise a compare-and-swap update-ref. No network, no remote needed.
 * → { ok:true, from, to, commits } | { ok:false, kind:'bad-target'|'bad-base'|'missing'|'diverged'|'in-use'|'dirty'|'failed', error }
 */
export const fastForwardTo = answering(async (dir, { base, to, message = null } = {}) => {
  if (typeof to !== 'string' || !/^[0-9a-f]{40,64}$/.test(to)) return { ok: false, kind: 'bad-target', error: 'not a full commit id' };
  const s = await syncStatus(dir, { base });   // no network; works without any remote (hasRemote:false)
  if (!s.ok) return s;
  if (!s.hasLocal) return { ok: false, kind: 'missing', error: `${base} no longer exists` };
  if (s.headSha === to) return { ok: true, from: to, to, commits: 0 };
  const anc = mustAnswer(await _run(['merge-base', '--is-ancestor', s.headSha, to], { cwd: dir }), dir);
  if (!anc.ok) {
    return anc.code === 1
      ? { ok: false, kind: 'diverged', error: `${base} has new commits since the run started` }
      : { ok: false, kind: 'failed', error: scrubGitText(anc.stderr) || 'git merge-base failed' };
  }
  const elsewhere = s.worktreesUnknown && !s.checkedOutHere ? await checkoutsOf(dir, base) : s.checkedOutElsewhere;
  if (!elsewhere || elsewhere.length) {
    return { ok: false, kind: 'in-use', paths: elsewhere || [], error: `${base} is checked out in ${elsewhere?.join(', ') || 'another worktree'}` };
  }
  const busy = await operationRefusal(dir, base);
  if (busy) return busy;
  const commits = await commitsBetween(dir, s.headSha, to);
  let r;
  if (s.checkedOutHere) {
    if (s.dirty) return { ok: false, kind: 'dirty', error: `${base} is checked out in ${dir} with ${s.dirtyCount} uncommitted change(s)` };
    // As in fastForward: merge acts on whatever HEAD is NOW — re-check right before it.
    if (await headRef(dir) !== `refs/heads/${base}`) return { ok: false, kind: 'in-use', error: `${dir} switched branches meanwhile` };
    // --no-autostash: with merge.autoStash set, an edit made since the dirty check would be stashed
    // and re-applied, and a clash would leave conflict markers in the user's file.
    r = await _run(['merge', '--ff-only', '--no-overwrite-ignore', '--no-autostash', '--no-stat', '-q', to], { cwd: dir, timeoutMs: FF_TIMEOUT_MS });
  } else {
    // As in fastForward: update-ref on a checked-out branch would move HEAD under that checkout — re-read first.
    const [again, headNow] = await Promise.all([checkoutsOf(dir, base), headRef(dir)]);
    if (!again || again.length || headNow === `refs/heads/${base}`) return { ok: false, kind: 'in-use', paths: again || [], error: `${base} was checked out meanwhile` };
    // Raw update-ref skips git's own "used by worktree" guard, which also covers a rebase or bisect: re-check.
    const busyNow = await operationRefusal(dir, base);
    if (busyNow) return busyNow;
    r = await _run(['update-ref', '-m', message || `worca: fast-forward ${base}`, `refs/heads/${base}`, to, s.headSha], { cwd: dir });
  }
  if (!r.ok) {
    const e = String(r.stderr || '');
    // "cannot lock ref" is also plain lock contention: whether <base> MOVED is read, not parsed.
    const moved = (await shaOf(dir, `refs/heads/${base}`).catch(() => s.headSha)) !== s.headSha;
    const kind = /would be overwritten|untracked working tree/i.test(e) ? 'dirty'
      : (moved || /Not possible to fast-forward/i.test(e)) ? 'diverged' : 'failed';
    if (kind === 'failed') mustAnswer(r, dir);
    return { ok: false, kind, error: scrubGitText(e) || `git exited ${r.code}` };
  }
  // The merge acts on whatever HEAD is at that instant: a branch switch after the re-check above
  // would have fast-forwarded a different branch. Report merged only when <base> really holds `to`.
  if (s.checkedOutHere && await shaOf(dir, `refs/heads/${base}`) !== to) {
    return { ok: false, kind: 'in-use', error: `${dir} switched branches during the merge; ${base} did not move` };
  }
  return { ok: true, from: s.headSha, to, commits: commits ?? 0 };
});

// ── composite operations ─────────────────────────────────────────────────────
/**
 * mode 'status' (no network) | 'fetch' | 'ff' (fetch, then fast-forward when safe).
 * → { ok, ...status, fetch, ff, stale }. A failed fetch still answers from cached refs; mode
 * 'status' reports this process's standing fetch failure as stale too (no network).
 */
export async function syncRepo(dir, { base, remote = 'origin', mode = 'status', maxAgeMs = INTERACTIVE_TTL_MS, timeoutMs = INTERACTIVE_TIMEOUT_MS } = {}) {
  const f = mode === 'status' ? null : await fetchRemote(dir, { remote, maxAgeMs, timeoutMs });
  if (f && !f.ok && (f.kind === 'no-remote' || f.kind === 'bad-remote')) return { ok: false, kind: f.kind, error: f.error };
  const ff = mode === 'ff' ? await fastForward(dir, { base, remote }) : null;
  const s = await syncStatus(dir, { base, remote });
  const bad = f ? (f.ok ? null : f) : await standingFailure(dir, remote);
  const stale = !!bad;
  return { ...s, fetch: f, ff: ff ? { ok: ff.ok, kind: ff.kind, commits: ff.commits, from: ff.from, to: ff.to, error: ff.error } : null,
    stale, ...(stale ? { fetchError: { kind: bad.kind, message: bad.error } } : {}) };
}

/**
 * A run's own Sync stage for one member: fetch (maxAgeMs 0, long timeout), then decide.
 *   result: 'skipped' | 'no-upstream' | 'created' | 'up-to-date' | 'fetch-failed'
 *         | 'fast-forwarded' | 'remote-start' | 'diverged'
 * `startRef` (a SHA) is set only when the worktree must NOT branch off the local <base>
 * (diverged + onDiverged 'origin', dirty, in-use): the shared checkout is left untouched.
 */
export async function syncBaseForRun(dir, { base, remote = 'origin', timeoutMs = RUN_TIMEOUT_MS, onDiverged = 'fail', signal } = {}) {
  const log = [];
  const note = (line) => { log.push(scrubGitText(line, 300)); };
  if (!isSafeBranchName(base)) return { result: 'skipped', reason: 'not-a-branch', log };
  note(`git fetch --prune --no-tags ${remote}`);
  const f = await fetchRemote(dir, { remote, timeoutMs, maxAgeMs: 0, signal });
  signal?.throwIfAborted();
  if (!f.ok && (f.kind === 'no-remote' || f.kind === 'bad-remote')) { note(`no remote "${remote}"; nothing to sync`); return { result: 'skipped', reason: f.kind, log }; }
  note(f.ok ? `fetched ${remote} (${f.fetchedAt})` : `fetch failed (${f.kind}): ${f.error}; using the last fetch${f.fetchedAt ? ` (${f.fetchedAt})` : ''}`);
  const fetch = f.ok ? { ok: true, fetchedAt: f.fetchedAt } : { ok: false, kind: f.kind, error: f.error, fetchedAt: f.fetchedAt || null };
  try { await stat(join(dir, '.gitmodules')); note('submodules and LFS objects are not synced (out of scope for v1)'); } catch { /* none */ }
  const s = await syncStatus(dir, { base, remote });
  const common = { fetch, stale: !f.ok, from: s.headSha, remoteSha: s.remoteSha, ahead: s.ahead, behind: s.behind, shallow: s.shallow };
  if (!s.ok || s.uncompared) {
    note(`git could not compare ${base} with ${remote}/${base}; starting from the local ${base}, which may be behind`);
    return { result: 'skipped', reason: 'uncompared', ...common, to: s.headSha, log };
  }
  if (!s.hasRemote) { note(`${remote}/${base} does not exist; starting from the local ${base}`); return { result: 'no-upstream', ...common, to: s.headSha, log }; }
  if (!s.hasLocal) {
    const c = await ensureLocalBranch(dir, { base, remote, signal });
    note(c.ok ? `created local ${base} tracking ${remote}/${base} (${short(s.remoteSha)})` : `could not create ${base}: ${c.error}`);
    return c.ok ? { result: 'created', ...common, to: s.remoteSha, commits: 0, log } : { result: 'skipped', reason: c.kind, ...common, log };
  }
  const atLeast = s.shallow ? 'at least ' : '';
  if (s.behind === 0) {
    note(`${base} is up to date with ${remote}/${base}${s.ahead ? ` (${s.ahead} local commit(s) not on ${remote})` : ''}`);
    return { result: f.ok ? 'up-to-date' : 'fetch-failed', ...common, to: s.headSha, commits: 0, log };
  }
  if (s.ahead > 0) {
    note(`${base} has diverged from ${remote}/${base}: ${atLeast}${s.ahead} ahead, ${atLeast}${s.behind} behind`);
    if (onDiverged !== 'origin') return { result: 'diverged', ...common, log };
    note(`starting the run from ${remote}/${base} (${short(s.remoteSha)}); ${base} is left untouched`);
    return { result: 'remote-start', reason: 'diverged', startRef: s.remoteSha, ...common, to: s.remoteSha, commits: s.behind, log };
  }
  note(s.checkedOutHere ? `git merge --ff-only ${remote}/${base}` : `git update-ref refs/heads/${base} ${short(s.remoteSha)} (fast-forward, ${base} not checked out)`);
  const ff = await fastForward(dir, { base, remote, signal });
  if (ff.ok) {
    note(`fast-forwarded ${base} ${short(ff.from)}..${short(ff.to)} (${atLeast}${ff.commits} commit(s))`);
    // remoteSha = ff.to (v8): fastForward re-read the status, and an Ask child's fetch in between
    // would leave common.remoteSha behind `to`; resume / Ship it measure "moved since" from it.
    return { result: 'fast-forwarded', ...common, remoteSha: ff.to, to: ff.to, commits: ff.commits, log };
  }
  // Someone committed on <base> between syncStatus and the fast-forward: it is diverged NOW,
  // so the member's onDiverged applies (a 'fail' project must not silently start from the remote).
  if (ff.kind === 'diverged' && onDiverged !== 'origin') {
    note(`${base} diverged from ${remote}/${base} while syncing; nothing was moved`);
    // The counts from BEFORE the fast-forward read "0 ahead": report the re-read ones.
    return { result: 'diverged', ...common, ahead: ff.ahead ?? common.ahead, behind: ff.behind ?? common.behind, log };
  }
  note(`not moving ${base} (${ff.kind}${ff.kind === 'dirty' ? `: ${s.dirtyCount} changed file(s)` : ff.uncompared ? `: ${ff.error}` : ''}); the run starts from ${remote}/${base} (${short(s.remoteSha)}) in a fresh worktree`);
  return { result: 'remote-start', reason: ff.kind, startRef: s.remoteSha, ...common, to: s.remoteSha, commits: s.behind, log };
}

// ── base conflicts (#620) ────────────────────────────────────────────────────
export const BASE_CHECK_FETCH_TIMEOUT_MS = 20_000;
const MERGE_TREE_TIMEOUT_MS = 120_000;
const CONFLICT_FILES_CAP = 200;
const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** The read credential env for `remote` (GitHub/Azure/Bitbucket); null = this machine's git (fastForward's rule). */
async function readEnvFor(dir, remote) {
  const info = isSafeRemoteName(remote) ? await remoteInfo(dir, remote) : { ok: false };
  return info.ok && (info.githubRepo || info.azure || info.bitbucket || info.bitbucketServer) ? (await readCred(info)).env : null;
}

/** The largest blob readBlob reads, in bytes. */
export const BLOB_READ_MAX_BYTES = 1_000_000;

/**
 * One blob's text by its id, read with `remote`'s read credential: in a blobless clone (worca's own) a blob
 * the clone does not hold yet is fetched lazily from the promisor remote. Its size is asked first (`cat-file -s`),
 * and a blob over BLOB_READ_MAX_BYTES is answered `too-large` without being read. Never throws.
 * @returns {Promise<{ok:true, text:string}|{ok:false, kind:string, error:string}>}
 */
export async function readBlob(dir, oid, { remote = 'origin', timeoutMs = INTERACTIVE_TIMEOUT_MS } = {}) {
  if (!SHA_RE.test(oid || '')) return { ok: false, kind: 'bad-request', error: 'not an object id' };
  const opts = { cwd: dir, timeoutMs, env: await readEnvFor(dir, remote) };
  const failure = (r) => ({ ok: false, kind: r.timedOut ? 'timeout' : classifyFetchError(r.stderr), error: scrubGitText(r.stderr, 300) });
  const size = await _run(['cat-file', '-s', oid], opts);
  if (!size.ok) return failure(size);
  if (Number(size.stdout.trim()) > BLOB_READ_MAX_BYTES) {
    return { ok: false, kind: 'too-large', error: `blob is over ${BLOB_READ_MAX_BYTES} bytes` };
  }
  const r = await _run(['cat-file', 'blob', oid], opts);
  if (r.ok) return { ok: true, text: r.stdout };
  return failure(r);
}

/** Where the base lives: the fetched <remote>/<base> when present, else the local <base> (Q&A base-ref). */
async function baseTip(dir, base, remote) {
  const remoteSha = remote ? await shaOf(dir, `refs/remotes/${remote}/${base}`) : null;
  if (remoteSha) return { ref: `${remote}/${base}`, sha: remoteSha, remote };
  const localSha = await shaOf(dir, `refs/heads/${base}`);
  return localSha ? { ref: base, sha: localSha, remote: null } : null;
}

/** NUL-separated names, deduplicated (merge-tree --name-only can repeat a path). */
const nulNames = (s) => [...new Set(String(s || '').split('\0').filter(Boolean))];

/**
 * Would `feature` still merge into its base? Fetches <remote> (maxAgeMs as fetchRemote), then
 * `git merge-tree --write-tree` in `dir` (no checkout, no ref moves). Never throws.
 * → { status: 'up-to-date'|'clean'|'conflicts'|'error'|'no-branch', base, baseRef, remote, baseSha, headSha,
 *     feature, behind, files, fileCount, tree?, stale, fetchError?, kind?, error?, at }
 */
export async function checkBaseMerge(dir, { base, feature, remote = 'origin', fetch = true, maxAgeMs = 0,
  timeoutMs = BASE_CHECK_FETCH_TIMEOUT_MS } = {}) {
  const at = new Date().toISOString();
  const fail = (kind, error, extra = {}) => ({ status: 'error', kind, error: scrubGitText(error, 500), base: base ?? null,
    feature: feature ?? null, files: [], fileCount: 0, at, ...extra });
  if (!dir) return fail('failed', 'projectDir is required');
  if (!isSafeBranchName(base)) return fail('bad-base', `not a mergeable base branch: ${String(base).slice(0, 80)}`);
  if (!isSafeBranchName(feature)) return fail('bad-branch', `not a branch name: ${String(feature).slice(0, 80)}`);
  const r = isSafeRemoteName(remote) ? remote : 'origin';
  let fetchError = null;
  let useRemote = true;
  if (fetch) {
    const f = await fetchRemote(dir, { remote: r, timeoutMs, maxAgeMs });
    // No such remote: the local base is the base, nothing is stale. Any other failure: the last fetch.
    if (!f.ok && (f.kind === 'no-remote' || f.kind === 'bad-remote')) useRemote = false;
    else if (!f.ok) fetchError = { kind: f.kind, message: f.error };
  }
  // A run started from `origin/dev` records that name: its base is `dev` on origin (prBaseBranch).
  if (useRemote) base = await prBaseBranch(dir, base, [r]);
  const headSha = await shaOf(dir, `refs/heads/${feature}`).catch(noAnswer);
  if (headSha?.error) return fail('failed', headSha.error);
  if (!headSha) return { status: 'no-branch', base, feature, files: [], fileCount: 0, at };
  const tip = await baseTip(dir, base, useRemote ? r : null).catch(noAnswer);
  if (tip?.error) return fail('failed', tip.error, { headSha });
  if (!tip) return fail('missing-base', `${base} exists neither locally nor on ${r}`, { headSha });
  const common = { base, baseRef: tip.ref, remote: tip.remote, baseSha: tip.sha, headSha, feature, at,
    stale: !!fetchError, ...(fetchError ? { fetchError } : {}) };
  const behind = await commitsBetween(dir, headSha, tip.sha);
  if (behind === null) return fail('failed', 'could not count the base commits', common);
  if (behind === 0) return { status: 'up-to-date', behind: 0, files: [], fileCount: 0, ...common };
  const env = tip.remote ? await readEnvFor(dir, tip.remote) : null;
  const m = await _run(['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', headSha, tip.sha],
    { cwd: dir, timeoutMs: MERGE_TREE_TIMEOUT_MS, env });
  // `-z --name-only --no-messages` prints "<tree>\0" (clean, exit 0) or "<tree>\0<path>\0…" (conflicts, exit 1).
  // git ALSO exits 1 with an empty stdout for an object it cannot merge, so a result counts only with a tree OID.
  const [tree, ...rest] = nulNames(m.stdout);
  if (SHA_RE.test(tree || '') && m.code === 0) return { status: 'clean', behind, tree, files: [], fileCount: 0, ...common };
  if (SHA_RE.test(tree || '') && m.code === 1 && rest.length) {
    return { status: 'conflicts', behind, files: rest.slice(0, CONFLICT_FILES_CAP), fileCount: rest.length, ...common };
  }
  if (m.code === 129 || /usage: git merge-tree/.test(m.stderr)) {
    return fail('git-too-old', 'The conflict check needs git 2.38 or newer (git merge-tree --write-tree).', common);
  }
  return fail(m.timedOut ? 'timeout' : 'failed', m.stderr || `git merge-tree exited ${m.code}`, common);
}

/** Canonical worktree paths with refs/heads/<branch> checked out, null when git cannot list them; throws when it gave no answer (checkoutsOf). */
export const branchCheckouts = (dir, branch) => checkoutsOf(dir, branch);

/** A run's own merge on a machine with no git identity takes the run's, as its commits do (run-harness). */
const RUN_IDENTITY = Object.freeze({ GIT_AUTHOR_NAME: 'orchestrator', GIT_AUTHOR_EMAIL: 'orchestrator@local',
  GIT_COMMITTER_NAME: 'orchestrator', GIT_COMMITTER_EMAIL: 'orchestrator@local' });
const NO_IDENTITY_RE = /Author identity unknown|Committer identity unknown|tell me who you are|unable to auto-detect email|auto-detection is disabled/i;
/** Takes back the merge of `sha` that failed at `wt`, and no other: an agent can put a checkout there with a person's own merge. */
const abortMerge = async (wt, sha) => { if (await shaOf(wt, 'MERGE_HEAD').catch(() => null) === sha) await _run(['merge', '--abort'], { cwd: wt }); };

/**
 * Update branch (#620): a merge commit of `baseSha` into `feature`. Not checked out anywhere: commit-tree on the
 * merge-tree result + a compare-and-swap update-ref (no checkout moves). Checked out in ONE clean worktree that
 * is on the branch at `headSha`: `git merge --no-ff` there. `runIdentity` (a run's own merge): with no git identity
 * configured, merge as the run instead of failing. Never throws.
 * → { ok:true, from, to, via:'commit-tree'|'merge', path? } | { ok:false, kind:'in-use'|'dirty'|'moved'|'identity'|'not-clean'|'failed'|'bad-request', error, path? }
 */
export const mergeBaseInto = answering(async (dir, { feature, baseSha, headSha, baseRef, tree = null, remote = null, runIdentity = false } = {}) => {
  if (!isSafeBranchName(feature) || !SHA_RE.test(baseSha || '') || !SHA_RE.test(headSha || '')) {
    return { ok: false, kind: 'bad-request', error: 'invalid branch or commit' };
  }
  const message = `Merge ${baseRef || baseSha.slice(0, 10)} into ${feature}`;
  const holders = await checkoutsOf(dir, feature);
  if (holders === null || holders.length > 1) return { ok: false, kind: 'in-use', error: 'git could not tell where the branch is checked out' };
  if (holders.length === 1) {
    const wt = holders[0];
    if (await headRef(wt) !== `refs/heads/${feature}`) return { ok: false, kind: 'in-use', path: wt, error: `${wt} is not on ${feature}` };
    if (await shaOf(wt, 'HEAD') !== headSha) return { ok: false, kind: 'moved', error: `${feature} moved since the check` };
    const st = await _run(['status', '--porcelain', '--untracked-files=no'], { cwd: wt });
    if (!st.ok) return { ok: false, kind: 'failed', path: wt, error: failText(st, 'status') };
    if (st.stdout.trim()) return { ok: false, kind: 'dirty', path: wt, error: `${wt} has uncommitted changes` };
    const env = remote ? await readEnvFor(wt, remote) : null;
    const merge = async (e) => {
      const m = await _run(['merge', '--no-ff', '--no-edit', '-q', '-m', message, baseSha], { cwd: wt, timeoutMs: FF_TIMEOUT_MS, env: e });
      if (!m.ok) await abortMerge(wt, baseSha);
      return m;
    };
    let r = await merge(env);
    if (!r.ok && runIdentity && NO_IDENTITY_RE.test(r.stderr)) r = await merge({ ...(env || stripHostCredentials(process.env)), ...RUN_IDENTITY });
    if (!r.ok) return { ok: false, kind: 'failed', path: wt, error: scrubGitText(r.stderr) || `git merge exited ${r.code}` };
    return { ok: true, from: headSha, to: await shaOf(wt, 'HEAD').catch(() => null), via: 'merge', path: wt };
  }
  let t = tree;
  if (!t) {
    const m = await _run(['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', headSha, baseSha],
      { cwd: dir, timeoutMs: MERGE_TREE_TIMEOUT_MS, env: remote ? await readEnvFor(dir, remote) : null });
    [t] = nulNames(m.stdout);
    if (m.code !== 0 || !SHA_RE.test(t || '')) {
      return { ok: false, kind: m.code === 1 && SHA_RE.test(t || '') ? 'not-clean' : 'failed', error: scrubGitText(m.stderr) || 'the merge is not clean' };
    }
  }
  const commit = (env) => _run(['commit-tree', t, '-p', headSha, '-p', baseSha, '-m', message], { cwd: dir, env });
  let c = await commit(null);
  if (!c.ok && runIdentity && NO_IDENTITY_RE.test(c.stderr)) c = await commit({ ...stripHostCredentials(process.env), ...RUN_IDENTITY });
  if (!c.ok || !SHA_RE.test(c.stdout.trim())) {
    const identity = /Author identity unknown|tell me who you are|unable to auto-detect email/i.test(c.stderr);
    return { ok: false, kind: identity ? 'identity' : 'failed', error: scrubGitText(c.stderr) || 'git commit-tree failed' };
  }
  const to = c.stdout.trim();
  // Belt and braces (fastForward's rule): a checkout that appeared meanwhile must not see its ref move.
  const again = await checkoutsOf(dir, feature);
  if (!again || again.length) return { ok: false, kind: 'in-use', error: `${feature} was checked out meanwhile` };
  const u = mustAnswer(await _run(['update-ref', '-m', `worca: ${message}`, `refs/heads/${feature}`, to, headSha], { cwd: dir }), dir);
  if (!u.ok) return { ok: false, kind: 'moved', error: scrubGitText(u.stderr) || `${feature} moved since the check` };
  return { ok: true, from: headSha, to, via: 'commit-tree' };
});

/** Unmerged paths of a worktree's index (a merge in progress). */
async function unmergedFiles(wt) {
  const r = await _run(['diff', '--name-only', '--diff-filter=U', '-z'], { cwd: wt });
  return r.ok ? nulNames(r.stdout) : [];
}

/**
 * Resolve in a terminal (#620): start `git merge --no-ff --no-commit <baseSha>` in a run's checkout and leave the
 * conflicts for a person. A merge already in progress is reported as is (idempotent). Never throws.
 * → { ok:true, started, files } | { ok:false, kind:'in-use'|'dirty'|'failed', error }
 */
export const startConflictMerge = answering(async (wt, { feature, baseSha, baseRef, remote = null } = {}) => {
  if (!isSafeBranchName(feature) || !SHA_RE.test(baseSha || '')) return { ok: false, kind: 'failed', error: 'invalid branch or commit' };
  if (await headRef(wt) !== `refs/heads/${feature}`) return { ok: false, kind: 'in-use', error: `${wt} is not on ${feature}` };
  if (await shaOf(wt, 'MERGE_HEAD')) return { ok: true, started: false, files: await unmergedFiles(wt) };
  const st = await _run(['status', '--porcelain', '--untracked-files=no'], { cwd: wt });
  if (!st.ok) return { ok: false, kind: 'failed', error: failText(st, 'status') };
  if (st.stdout.trim()) return { ok: false, kind: 'dirty', error: `${wt} has uncommitted changes; commit or discard them first` };
  const env = remote ? await readEnvFor(wt, remote) : null;
  const r = await _run(['merge', '--no-ff', '--no-commit', '-m', `Merge ${baseRef || baseSha.slice(0, 10)} into ${feature}`, baseSha],
    { cwd: wt, timeoutMs: FF_TIMEOUT_MS, env });
  const files = await unmergedFiles(wt);
  if (!r.ok && !files.length) {
    await abortMerge(wt, baseSha);
    return { ok: false, kind: 'failed', error: scrubGitText(r.stderr) || `git merge exited ${r.code}` };
  }
  return { ok: true, started: true, files };
});

// Dangling step commits of the combine check only: a fixed identity, so the check never needs the person's user.name.
const COMBINE_STEP_IDENTITY = Object.freeze({ GIT_AUTHOR_NAME: 'worca', GIT_AUTHOR_EMAIL: 'worca@localhost',
  GIT_COMMITTER_NAME: 'worca', GIT_COMMITTER_EMAIL: 'worca@localhost' });

/**
 * One ship flow (slice 3): would a user group's member branches combine? Folds `git merge-tree --write-tree` over
 * `branches` in order in `dir` (no checkout, no ref moves): each step after the first merges into a dangling
 * commit-tree of the previous result, which nothing points at. Never throws.
 * → { status:'clean', tree, heads, branches, files:[], fileCount:0 }
 *   | { status:'conflicts', files, fileCount, branch, with }   (branch: the one that clashed with `with`)
 *   | { status:'no-branch', branch, files:[], fileCount:0 } | { status:'error', kind, error, files:[], fileCount:0 }
 */
export async function checkCombine(dir, { branches, remote = 'origin' } = {}) {
  const fail = (kind, error) => ({ status: 'error', kind, error: scrubGitText(error, 500), files: [], fileCount: 0 });
  if (!dir) return fail('failed', 'projectDir is required');
  if (!Array.isArray(branches) || branches.length < 2) return fail('bad-request', 'at least two branches are required');
  const bad = branches.find((b) => !isSafeBranchName(b));
  if (bad !== undefined) return fail('bad-branch', `not a branch name: ${String(bad).slice(0, 80)}`);
  const heads = [];
  for (const b of branches) {
    const sha = await shaOf(dir, `refs/heads/${b}`).catch(noAnswer);
    if (sha?.error) return fail('failed', sha.error);
    if (!sha) return { status: 'no-branch', branch: b, files: [], fileCount: 0 };
    heads.push(sha);
  }
  const env = await readEnvFor(dir, remote);            // a blobless clone fetches blobs lazily (NETWORK_CMDS)
  const stepEnv = { ...stripHostCredentials(process.env), ...COMBINE_STEP_IDENTITY };
  let acc = heads[0];
  let tree = null;
  for (let i = 1; i < heads.length; i++) {
    const m = await _run(['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', acc, heads[i]],
      { cwd: dir, timeoutMs: MERGE_TREE_TIMEOUT_MS, env });
    const [t, ...rest] = nulNames(m.stdout);
    // checkBaseMerge's reading: a result counts only with a tree OID (git exits 1 for an unknown object too).
    if (SHA_RE.test(t || '') && m.code === 1 && rest.length) {
      return { status: 'conflicts', files: rest.slice(0, CONFLICT_FILES_CAP), fileCount: rest.length,
        branch: branches[i], with: branches.slice(0, i) };
    }
    if (!(SHA_RE.test(t || '') && m.code === 0)) {
      if (m.code === 129 || /usage: git merge-tree/.test(m.stderr)) {
        return fail('git-too-old', 'The combine check needs git 2.38 or newer (git merge-tree --write-tree).');
      }
      return fail(m.timedOut ? 'timeout' : 'failed', m.stderr || `git merge-tree exited ${m.code}`);
    }
    tree = t;
    if (i < heads.length - 1) {
      const c = await _run(['commit-tree', t, '-p', acc, '-p', heads[i], '-m', 'worca combine check'], { cwd: dir, env: stepEnv });
      if (!c.ok || !SHA_RE.test(c.stdout.trim())) return fail('failed', c.stderr || 'git commit-tree failed');
      acc = c.stdout.trim();
    }
  }
  return { status: 'clean', tree, heads, branches: [...branches], files: [], fileCount: 0 };
}

/**
 * One ship flow (slice 3): put a clean checkCombine result on `branch` as ONE merge commit whose parents are every
 * distinct member head (in order) and whose tree is the result. Create-only: an existing branch whose tip has exactly
 * these parents is reused (a retried ship); any other existing branch is refused. No checkout moves. Never throws.
 * → { ok:true, sha, via:'created'|'reused' } | { ok:false, kind:'bad-request'|'exists'|'identity'|'failed', error }
 */
export const writeCombinedBranch = answering(async (dir, { branch, combine, message }) => {
  if (!isSafeBranchName(branch) || !combine || combine.status !== 'clean' || !SHA_RE.test(combine.tree || '')) {
    return { ok: false, kind: 'bad-request', error: 'a clean combine check and a branch name are required' };
  }
  const parents = [...new Set(combine.heads)];          // commit-tree drops a repeated parent; compare the same list
  const tip = await shaOf(dir, `refs/heads/${branch}`);
  if (tip) {
    const p = await _run(['rev-list', '--parents', '-n', '1', tip], { cwd: dir });
    const had = p.ok ? p.stdout.trim().split(/\s+/).slice(1) : [];
    const same = had.length === parents.length && parents.every((h, i) => had[i] === h);
    return same ? { ok: true, sha: tip, via: 'reused' }
      : { ok: false, kind: 'exists', error: `${branch} already exists with other commits: delete it, or rename the group` };
  }
  const c = await _run(['commit-tree', combine.tree, ...parents.flatMap((h) => ['-p', h]), '-m', message], { cwd: dir });
  if (!c.ok || !SHA_RE.test(c.stdout.trim())) {
    const identity = /Author identity unknown|tell me who you are|unable to auto-detect email/i.test(c.stderr);
    return { ok: false, kind: identity ? 'identity' : 'failed', error: scrubGitText(c.stderr) || 'git commit-tree failed' };
  }
  const sha = c.stdout.trim();
  // An empty old value: the ref must not exist, so a branch made meanwhile is never moved.
  const u = mustAnswer(await _run(['update-ref', '-m', `worca: ${message}`, `refs/heads/${branch}`, sha, ''], { cwd: dir }), dir);
  return u.ok ? { ok: true, sha, via: 'created' }
    : { ok: false, kind: 'exists', error: scrubGitText(u.stderr) || `${branch} was created meanwhile: try again` };
});

/** Resolve a user/model-named source: local ref first, then (after a TTL fetch) <remote>/<name>. Throws when git gave no answer. */
export async function resolveSourceRef(dir, name, { remote = 'origin', fetch = true, maxAgeMs = INTERACTIVE_TTL_MS, timeoutMs = INTERACTIVE_TIMEOUT_MS } = {}) {
  if (typeof name !== 'string' || !name || name.startsWith('-')) return { ok: false, kind: 'bad-ref' };
  if (await shaOf(dir, name)) {
    const st = isSafeBranchName(name) ? await syncStatus(dir, { base: name, remote }) : null;
    return { ok: true, ref: name, local: true, remoteOnly: false, ...(st && st.ok && st.hasRemote && !st.uncompared ? { behind: st.behind, ahead: st.ahead } : {}) };
  }
  if (!isSafeBranchName(name) || !isSafeRemoteName(remote)) return { ok: false, kind: 'missing' };
  const f = fetch ? await fetchRemote(dir, { remote, maxAgeMs, timeoutMs }) : null;
  if (await shaOf(dir, `refs/remotes/${remote}/${name}`)) {
    return { ok: true, ref: `${remote}/${name}`, local: false, remoteOnly: true, fetchedAt: f?.fetchedAt || null, stale: !!(f && !f.ok) };
  }
  // A name already spelled `<remote>/<branch>` that only this fetch brought in.
  if (name.startsWith(`${remote}/`) && await shaOf(dir, `refs/remotes/${name}`)) {
    return { ok: true, ref: name, local: false, remoteOnly: true, fetchedAt: f?.fetchedAt || null, stale: !!(f && !f.ok) };
  }
  return { ok: false, kind: f && !f.ok && f.kind !== 'no-remote' ? 'stale' : 'missing', ...(f && !f.ok ? { fetchError: { kind: f.kind, message: f.error } } : {}) };
}

/** Local + <remote> branches with tip facts and ahead/behind (for Ask list_branches). */
export async function listBranches(dir, { remote = 'origin', fresh = true, pattern = null, limit = 100, maxAgeMs = INTERACTIVE_TTL_MS, timeoutMs = INTERACTIVE_TIMEOUT_MS } = {}) {
  if (!dir) return { ok: false, kind: 'failed', error: 'projectDir is required' };
  const safeRemote = isSafeRemoteName(remote) ? remote : 'origin';
  const f = fresh ? await fetchRemote(dir, { remote: safeRemote, maxAgeMs, timeoutMs }) : null;
  // Without a fetch, ask git whether the remote exists at all (no network).
  const hasRemote = f ? !(!f.ok && (f.kind === 'no-remote' || f.kind === 'bad-remote'))
    : (await remoteInfo(dir, safeRemote)).ok;
  const fmt = '%(refname)%1f%(objectname)%1f%(committerdate:iso-strict)%1f%(authorname)%1f%(subject)';
  const r = await _run(['for-each-ref', `--format=${fmt}`, 'refs/heads/', `refs/remotes/${safeRemote}/`], { cwd: dir });
  if (!r.ok) return { ok: false, kind: 'failed', error: scrubGitText(r.stderr) };
  const byName = new Map();
  for (const line of r.stdout.split('\n')) {
    if (!line) continue;
    const [ref, sha, at, author, subject] = line.split('\x1f');
    let name, side;
    if (ref.startsWith('refs/heads/')) { name = ref.slice(11); side = 'local'; }
    else { name = ref.slice(`refs/remotes/${safeRemote}/`.length); side = 'remote'; if (name === 'HEAD') continue; }
    const e = byName.get(name) || { name };
    e[side] = { sha, at, author, subject };
    byName.set(name, e);
  }
  const needle = typeof pattern === 'string' && pattern ? pattern.toLowerCase() : null;
  // iso-strict dates carry per-commit offsets, so compare instants, not strings.
  const when = (e) => Date.parse((e.local || e.remote).at) || 0;
  const all = [...byName.values()].filter((e) => !needle || e.name.toLowerCase().includes(needle))
    .sort((a, b) => when(b) - when(a) || a.name.localeCompare(b.name));
  const cap = Math.min(Math.max(1, Math.trunc(Number(limit)) || 100), 200);
  const rows = await mapWithCap(all.slice(0, cap), 8, async (e) => {
    const tip = e.local || e.remote;
    // null counts: git could not say.
    const { ahead, behind } = !e.local || !e.remote || e.local.sha === e.remote.sha ? { ahead: 0, behind: 0 }
      : await countApart(dir, e.name, safeRemote) ?? { ahead: null, behind: null };
    return { name: e.name, hasLocal: !!e.local, hasRemote: !!e.remote, sha: tip.sha, ...(e.remote && e.local ? { remoteSha: e.remote.sha } : {}),
      ahead, behind, at: tip.at, author: tip.author, subject: tip.subject };
  });
  const cur = await _run(['symbolic-ref', '-q', '--short', 'HEAD'], { cwd: dir });
  return {
    ok: true, remote: hasRemote ? safeRemote : null, current: cur.ok ? cur.stdout.trim() : null, branches: rows,
    total: all.length, truncated: all.length > rows.length, fetchedAt: iso(await lastFetchedMs(dir, safeRemote)),
    stale: !!(f && !f.ok && hasRemote), ...(f && !f.ok && hasRemote ? { fetchError: { kind: f.kind, message: f.error } } : {}),
  };
}

/**
 * Normalize the harness's `opts.sync` (absent → disabled: CLI, resume and tests keep today's
 * behaviour). Shape the server passes (plan §5.4):
 *   { members: { [projectKey]: { enabled, remote, onDiverged, policySource } }, timeoutMs }
 * memberFor(key) → { enabled, remote, onDiverged:'origin'|'fail', policySource } (never throws).
 */
export function runSyncOptions(input) {
  const o = input && typeof input === 'object' ? input : {};
  const members = o.members && typeof o.members === 'object' ? o.members : {};
  const memberFor = (projectKey) => {
    const m = members[projectKey] && typeof members[projectKey] === 'object' ? members[projectKey] : {};
    return {
      enabled: m.enabled === true,
      remote: isSafeRemoteName(m.remote) ? m.remote : 'origin',
      onDiverged: m.onDiverged === 'origin' ? 'origin' : 'fail',
      policySource: ['user', 'schedule', 'setting'].includes(m.policySource) ? m.policySource : 'setting',
    };
  };
  return {
    enabled: Object.keys(members).some((k) => memberFor(k).enabled),
    memberFor,
    timeoutMs: Number.isFinite(o.timeoutMs) && o.timeoutMs > 0 ? o.timeoutMs : RUN_TIMEOUT_MS,
  };
}

// Test seam: swap the git runner. Mirrors git-info.mjs#_testing.
export const _testing = {
  defaultRun,
  QUIET_ENV,
  NETWORK_CMDS,
  setRunner(fn) { _runner = typeof fn === 'function' ? fn : defaultRun; },
  reset() { _runner = defaultRun; inflight.clear(); failed.clear(); ownFetch.clear(); lastGood.clear(); },
  /** Forget this process's fetch memory only (simulates another process; the runner stays). */
  forgetProcess() { inflight.clear(); failed.clear(); ownFetch.clear(); lastGood.clear(); },
};
