import { stat, realpath, readdir } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { devNull } from 'node:os';
import { samePath } from './project-kind.mjs';
import { gitEnvFor, stripHostCredentials } from './host-credentials.mjs';
import { worcaHome } from './projects.mjs';
import { parseRemoteUrl, prBaseBranch, listRemotes, resolveRemoteUrl, pushEnv } from './git-info.mjs';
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
export { SYNC_EXECUTION_ID } from '../shared/graph/constants.mjs';
const LOCAL_TIMEOUT_MS = 30_000;
const FF_TIMEOUT_MS = 120_000;
const LOCAL_REF_RACE = /cannot lock ref|incorrect old value provided|unable to update local ref|Unable to create '[^']*\.lock'/;
const QUIET_ENV = Object.freeze({ LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', GIT_PAGER: 'cat', GIT_OPTIONAL_LOCKS: '0' });

const NETWORK_CMDS = new Set(['fetch', 'merge', 'merge-tree', 'cat-file']);
export function hookFreeArgs() {
  let dir = devNull;
  if (process.platform === 'win32') { try { dir = join(worcaHome(), 'no-hooks'); } catch {} }
  return ['-c', `core.hooksPath=${dir}`, '-c', 'core.fsmonitor=false', '-c', 'http.sslVerify=true'];
}
async function defaultRun(args, { cwd, timeoutMs = LOCAL_TIMEOUT_MS, env = null, startSignal } = {}) {
  const fullEnv = { ...(env || stripHostCredentials(process.env)), ...QUIET_ENV };
  return { timedOut: false, ...await runGit(cwd, args, { timeout: timeoutMs, fullEnv, startSignal, kill: 'term', group: NETWORK_CMDS.has(args[0]) }) };
}
let _runner = defaultRun; const _run = (args, o) => (gitAvailable() ? _runner(args, o) : Promise.resolve({ ...gitMissingResult(), timedOut: false }));
const runWrite = (args, signal, o) => _run(args, { ...o, startSignal: signal }).then((r) => { if (!r.ok) signal?.throwIfAborted(); return r; });
const inflight = new Map();
const failed = new Map();
const ownFetch = new Map();
const lastGood = new Map();

export function isSafeRemoteName(s) {
  return typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(s);
}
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

async function shaOf(dir, ref) {
  const r = mustAnswer(await _run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: dir }), dir);
  return r.ok && r.stdout.trim() ? r.stdout.trim() : null;
}
async function headRef(dir) {
  const r = mustAnswer(await _run(['symbolic-ref', '-q', 'HEAD'], { cwd: dir }), dir);
  return r.ok ? r.stdout.trim() : null;
}
const noAnswer = (err) => ({ ok: false, kind: 'failed', uncompared: true, error: scrubGitText(err.message) });
const answering = (fn) => (...args) => fn(...args).catch((err) => { if (err.code === 'NO_ANSWER') return noAnswer(err); throw err; });
const failText = (r, what) => scrubGitText(r.stderr) || (r.timedOut ? `git ${what} took too long` : `git ${what} exited ${r.code}`);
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
export function fetchHeadUrls(url) {
  const trim = (s) => s.replace(/\/+$/, '').replace(/\.git$/, '');
  const noCred = String(url || '').trim().replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]+@/i, '$1');
  return [...new Set([trim(noCred), trim(noCred.replace(/^[^@/:]+@(?=[^/:]+:)/, ''))])].filter(Boolean);
}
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
async function shownFetchedMs(dir, key, urls) {
  return (await remoteFetchedMs(dir, key, urls)) ?? lastGood.get(key) ?? null;
}
async function lastFetchedMs(dir, remote, info = null) {
  if (!info?.ok || info.name !== remote) info = await remoteInfo(dir, remote);
  return info.ok ? shownFetchedMs(dir, await repoKey(dir, remote), info.fetchUrls) : null;
}
export async function lastFetchedAt(dir, { remote = 'origin', info = null } = {}) {
  return dir && isSafeRemoteName(remote) ? iso(await lastFetchedMs(dir, remote, info)) : null;
}
export async function commitInfo(dir, ref) {
  const r = await _run(['log', '-1', '--no-color', '--format=%H%x1f%ct', ref, '--'], { cwd: dir });
  if (!r.ok || !r.stdout.trim()) return null;
  const [sha, ct] = r.stdout.trim().split('\x1f');
  return { sha, at: iso(Number(ct) * 1000) };
}
export async function commitsBetween(dir, from, to) {
  if (!from || !to || /^-/.test(from) || /^-/.test(to)) return null;
  const r = await _run(['rev-list', '--count', `${from}..${to}`, '--'], { cwd: dir });
  if (!r.ok) return null;
  const n = Number.parseInt(r.stdout.trim(), 10);
  return Number.isFinite(n) ? n : null;
}
async function canonPath(p) { return resolve(await realpath(p).catch(() => p)); }

async function checkoutsOf(dir, base) {
  const r = mustAnswer(await _run(['worktree', 'list', '--porcelain'], { cwd: dir }), dir);
  if (!r.ok) return null;
  const out = [];
  let cur = null;
  for (const line of (r.ok ? r.stdout : '').split(/\r?\n/)) {
    if (line.startsWith('worktree ')) cur = line.slice('worktree '.length).trim();
    else if (line.trim() === `branch refs/heads/${base}` && cur) out.push(await canonPath(cur));
  }
  return out;
}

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
async function operationRefusal(dir, base) {
  const busy = await operationOn(dir, base);
  if (busy === null) throw unsaid(`git did not say whether ${base} is in the middle of a rebase or a bisect`);
  return busy ? { ok: false, kind: 'in-use', error: `${base} is in the middle of ${busy}: finish or abort it first` } : null;
}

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
  return Object.defineProperty(info, 'url', { value: url });
}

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
  const fetchedAt = iso(await shownFetchedMs(dir, key, info.fetchUrls));
  return {
    ok: false, kind: r.timedOut ? 'timeout' : classifyFetchError(r.stderr), timeoutMs, fetchedAt,
    error: scrubGitText(r.stderr) || (r.timedOut ? `git fetch timed out after ${timeoutMs} ms` : `git fetch exited ${r.code}`),
    ...(cred.error ? { credentialError: scrubGitText(cred.error, 300) } : {}),
  };
}

function startFetch(key, dir, info, timeoutMs, signal) {
  signal?.throwIfAborted();
  const p = runFetch(key, dir, info, timeoutMs)
    .then((r) => { if (r.ok) failed.delete(key); else failed.set(key, { at: Date.now(), result: r }); return r; })
    .finally(() => { if (inflight.get(key) === p) inflight.delete(key); });
  inflight.set(key, p);
  return p;
}

export async function fetchRemote(dir, { remote = 'origin', timeoutMs = INTERACTIVE_TIMEOUT_MS, maxAgeMs = 0, signal } = {}) {
  if (!dir) return { ok: false, kind: 'failed', error: 'projectDir is required' };
  const info = await remoteInfo(dir, remote);
  if (!info.ok) return info;
  const key = await repoKey(dir, remote);
  if (maxAgeMs > 0) {
    const at = await remoteFetchedMs(dir, key, info.fetchUrls);
    const fail = failed.get(key);
    if (fail && Date.now() - fail.at < maxAgeMs && (!at || fail.at >= at)) return { ...fail.result, cached: true };
    if (at && Date.now() - at < maxAgeMs && !(fail && fail.at >= at)) return { ok: true, fetchedAt: iso(at), cached: true };
  }
  const running = inflight.get(key);
  if (!running) return startFetch(key, dir, info, timeoutMs, signal);
  let bound = null;
  const shared = await Promise.race([running, new Promise((res) => {
    bound = setTimeout(() => res({ ok: false, kind: 'timeout', timeoutMs, joined: true,
      fetchedAt: null, error: `git fetch timed out after ${timeoutMs} ms` }), timeoutMs);
    bound.unref?.();
  })]);
  clearTimeout(bound);
  if (shared.joined) return { ...shared, fetchedAt: iso(await shownFetchedMs(dir, key, info.fetchUrls)) };
  if (!shared.ok && shared.kind === 'timeout' && timeoutMs > (shared.timeoutMs || 0)) {
    return inflight.get(key) || startFetch(key, dir, info, timeoutMs, signal);
  }
  return shared;
}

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

const refFailure = (r, what, timeoutMs) => ({ ok: false, kind: r.timedOut ? 'timeout' : classifyFetchError(r.stderr),
  error: scrubGitText(r.stderr) || (r.timedOut ? `git ${what} timed out after ${timeoutMs} ms` : `git ${what} exited ${r.code}`) });

export async function fetchRefs(dir, { remote = 'origin', refspecs = [], timeoutMs = RUN_TIMEOUT_MS } = {}) {
  if (!dir || !Array.isArray(refspecs) || !refspecs.length) return { ok: false, kind: 'failed', error: 'a project and refspecs are required' };
  const info = await remoteInfo(dir, remote);
  if (!info.ok) return info;
  const cred = await readCred(info);
  const r = await _run(['fetch', '--no-tags', info.name, ...refspecs], { cwd: dir, env: cred.env, timeoutMs });
  return r.ok ? { ok: true } : refFailure(r, 'fetch', timeoutMs);
}

export async function remoteBranchSha(dir, { remote = 'origin', branch, timeoutMs = RUN_TIMEOUT_MS } = {}) {
  if (!dir || !isSafeBranchName(branch)) return { ok: false, kind: 'failed', error: `invalid branch ${branch}` };
  const info = await remoteInfo(dir, remote);
  if (!info.ok) return info;
  const cred = await readCred(info);
  const r = await _run(['ls-remote', info.name, `refs/heads/${branch}`], { cwd: dir, env: cred.env, timeoutMs });
  if (!r.ok) return refFailure(r, 'ls-remote', timeoutMs);
  const line = String(r.stdout || '').split(/\r?\n/).find((l) => l.endsWith(`\trefs/heads/${branch}`));
  return { ok: true, sha: line ? line.split('\t')[0] : null };
}

export async function pushCommitTo(dir, { remote = 'origin', sha, branch, timeoutMs = RUN_TIMEOUT_MS } = {}) {
  if (!dir || !/^[0-9a-f]{40,64}$/i.test(String(sha || '')) || !isSafeBranchName(branch)) return { ok: false, stderr: 'a commit and a branch are required' };
  if (!isSafeRemoteName(remote)) return { ok: false, stderr: `invalid remote ${remote}` };
  const cred = await pushEnv(dir, remote);
  if (cred.error) return { ok: false, stderr: cred.error };
  const r = await _run(['push', remote, `${sha}:refs/heads/${branch}`], { cwd: dir, env: cred.env, timeoutMs });
  return { ok: r.ok, stderr: scrubGitText(r.stderr || '') };
}

async function standingFailure(dir, remote) {
  const key = await repoKey(dir, remote);
  const fail = failed.get(key);
  if (!fail) return null;
  const info = await remoteInfo(dir, remote);
  if (!info.ok) return null;
  const at = await remoteFetchedMs(dir, key, info.fetchUrls);
  return !at || fail.at >= at ? fail.result : null;
}

export async function syncStatus(dir, { base, remote = 'origin' } = {}) {
  if (!dir) return { ok: false, kind: 'failed', error: 'projectDir is required' };
  if (!isSafeBranchName(base)) return { ok: false, kind: 'bad-base', error: 'not a syncable branch name' };
  if (!isSafeRemoteName(remote)) return { ok: false, kind: 'bad-remote', error: 'invalid remote name' };
  const read = await Promise.all([
    shaOf(dir, `refs/heads/${base}`), shaOf(dir, `refs/remotes/${remote}/${base}`), lastFetchedMs(dir, remote),
    _run(['rev-parse', '--show-toplevel'], { cwd: dir }), _run(['rev-parse', '--is-shallow-repository'], { cwd: dir }),
    checkoutsOf(dir, base).catch(() => null), headRef(dir).catch(() => undefined),
  ]).catch(noAnswer);
  if (read.error) return read;
  const [headSha, remoteSha, fetched, top, shallow, listed, head] = read;
  const checkouts = listed || [];
  const here = top.ok && top.stdout.trim() ? await canonPath(top.stdout.trim()) : null;
  const matchesHere = (p) => !!here && samePath(p, here);
  const headIsBase = head === `refs/heads/${base}`;
  const checkedOutHere = headIsBase || checkouts.some(matchesHere);
  let checkedOutElsewhere = checkouts.filter((p) => !matchesHere(p));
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

export const ensureLocalBranch = answering(async (dir, { base, remote = 'origin', signal } = {}) => {
  if (!isSafeBranchName(base) || !isSafeRemoteName(remote)) return { ok: false, kind: 'bad-base', error: 'invalid branch or remote name' };
  if (await shaOf(dir, `refs/heads/${base}`)) return { ok: true, created: false };
  const target = await shaOf(dir, `refs/remotes/${remote}/${base}`);
  if (!target) return { ok: false, kind: 'missing', error: `${base} exists neither locally nor on ${remote}` };
  const r = mustAnswer(await runWrite(['branch', '--track', base, `refs/remotes/${remote}/${base}`], signal, { cwd: dir }), dir);
  if (!r.ok) return { ok: false, kind: 'failed', error: scrubGitText(r.stderr) };
  return { ok: true, created: true, from: null, to: target, commits: 0 };
});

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
    const info = await remoteInfo(dir, remote);
    const cred = info.ok && (info.githubRepo || info.azure || info.bitbucket || info.bitbucketServer) ? await readCred(info) : null;
    if (await headRef(dir) !== `refs/heads/${base}`) return { ok: false, kind: 'in-use', paths: [], status: s };
    r = await runWrite(['merge', '--ff-only', '--no-stat', '-q', s.remoteSha], signal, { cwd: dir, timeoutMs: FF_TIMEOUT_MS, env: cred ? cred.env : null });
  } else {
    const [again, headNow] = await Promise.all([checkoutsOf(dir, base), headRef(dir)]);
    if (!again || again.length || headNow === `refs/heads/${base}`) return { ok: false, kind: 'in-use', paths: again, status: s };
    r = await runWrite(['update-ref', '-m', `worca sync: fast-forward ${base} to ${remote}/${base}`,
      `refs/heads/${base}`, s.remoteSha, s.headSha], signal, { cwd: dir });
  }
  if (!r.ok) {
    const e = String(r.stderr || '');
    const now = await syncStatus(dir, { base, remote });
    const status = now.ok ? now : s;
    const kind = /would be overwritten|untracked working tree/i.test(e) ? 'dirty'
      : (/Not possible to fast-forward|diverg/i.test(e) || status.state === 'diverged') ? 'diverged' : 'failed';
    if (kind === 'failed') mustAnswer(r, dir);
    return { ok: false, kind, error: scrubGitText(e), ...(kind === 'diverged' ? { ahead: status.ahead, behind: status.behind } : {}), status };
  }
  return { ok: true, from: s.headSha, to: s.remoteSha, commits: s.behind };
});

export const fastForwardTo = answering(async (dir, { base, to, message = null } = {}) => {
  if (typeof to !== 'string' || !/^[0-9a-f]{40,64}$/.test(to)) return { ok: false, kind: 'bad-target', error: 'not a full commit id' };
  const s = await syncStatus(dir, { base });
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
    if (await headRef(dir) !== `refs/heads/${base}`) return { ok: false, kind: 'in-use', error: `${dir} switched branches meanwhile` };
    r = await _run(['merge', '--ff-only', '--no-overwrite-ignore', '--no-autostash', '--no-stat', '-q', to], { cwd: dir, timeoutMs: FF_TIMEOUT_MS });
  } else {
    const [again, headNow] = await Promise.all([checkoutsOf(dir, base), headRef(dir)]);
    if (!again || again.length || headNow === `refs/heads/${base}`) return { ok: false, kind: 'in-use', paths: again || [], error: `${base} was checked out meanwhile` };
    const busyNow = await operationRefusal(dir, base);
    if (busyNow) return busyNow;
    r = await _run(['update-ref', '-m', message || `worca: fast-forward ${base}`, `refs/heads/${base}`, to, s.headSha], { cwd: dir });
  }
  if (!r.ok) {
    const e = String(r.stderr || '');
    const moved = (await shaOf(dir, `refs/heads/${base}`).catch(() => s.headSha)) !== s.headSha;
    const kind = /would be overwritten|untracked working tree/i.test(e) ? 'dirty'
      : (moved || /Not possible to fast-forward/i.test(e)) ? 'diverged' : 'failed';
    if (kind === 'failed') mustAnswer(r, dir);
    return { ok: false, kind, error: scrubGitText(e) || `git exited ${r.code}` };
  }
  if (s.checkedOutHere && await shaOf(dir, `refs/heads/${base}`) !== to) {
    return { ok: false, kind: 'in-use', error: `${dir} switched branches during the merge; ${base} did not move` };
  }
  return { ok: true, from: s.headSha, to, commits: commits ?? 0 };
});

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
  try { await stat(join(dir, '.gitmodules')); note('submodules and LFS objects are not synced (out of scope for v1)'); } catch {}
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
    return { result: 'fast-forwarded', ...common, remoteSha: ff.to, to: ff.to, commits: ff.commits, log };
  }
  if (ff.kind === 'diverged' && onDiverged !== 'origin') {
    note(`${base} diverged from ${remote}/${base} while syncing; nothing was moved`);
    return { result: 'diverged', ...common, ahead: ff.ahead ?? common.ahead, behind: ff.behind ?? common.behind, log };
  }
  note(`not moving ${base} (${ff.kind}${ff.kind === 'dirty' ? `: ${s.dirtyCount} changed file(s)` : ff.uncompared ? `: ${ff.error}` : ''}); the run starts from ${remote}/${base} (${short(s.remoteSha)}) in a fresh worktree`);
  return { result: 'remote-start', reason: ff.kind, startRef: s.remoteSha, ...common, to: s.remoteSha, commits: s.behind, log };
}

export const BASE_CHECK_FETCH_TIMEOUT_MS = 20_000;
const MERGE_TREE_TIMEOUT_MS = 120_000;
const CONFLICT_FILES_CAP = 200;
const SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

async function readEnvFor(dir, remote) {
  const info = isSafeRemoteName(remote) ? await remoteInfo(dir, remote) : { ok: false };
  return info.ok && (info.githubRepo || info.azure || info.bitbucket || info.bitbucketServer) ? (await readCred(info)).env : null;
}

export const BLOB_READ_MAX_BYTES = 1_000_000;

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

async function baseTip(dir, base, remote) {
  const remoteSha = remote ? await shaOf(dir, `refs/remotes/${remote}/${base}`) : null;
  if (remoteSha) return { ref: `${remote}/${base}`, sha: remoteSha, remote };
  const localSha = await shaOf(dir, `refs/heads/${base}`);
  return localSha ? { ref: base, sha: localSha, remote: null } : null;
}

const nulNames = (s) => [...new Set(String(s || '').split('\0').filter(Boolean))];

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
    if (!f.ok && (f.kind === 'no-remote' || f.kind === 'bad-remote')) useRemote = false;
    else if (!f.ok) fetchError = { kind: f.kind, message: f.error };
  }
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

export const branchCheckouts = (dir, branch) => checkoutsOf(dir, branch);

const RUN_IDENTITY = Object.freeze({ GIT_AUTHOR_NAME: 'orchestrator', GIT_AUTHOR_EMAIL: 'orchestrator@local',
  GIT_COMMITTER_NAME: 'orchestrator', GIT_COMMITTER_EMAIL: 'orchestrator@local' });
const NO_IDENTITY_RE = /Author identity unknown|Committer identity unknown|tell me who you are|unable to auto-detect email|auto-detection is disabled/i;
const abortMerge = async (wt, sha) => { if (await shaOf(wt, 'MERGE_HEAD').catch(() => null) === sha) await _run(['merge', '--abort'], { cwd: wt }); };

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
  const again = await checkoutsOf(dir, feature);
  if (!again || again.length) return { ok: false, kind: 'in-use', error: `${feature} was checked out meanwhile` };
  const u = mustAnswer(await _run(['update-ref', '-m', `worca: ${message}`, `refs/heads/${feature}`, to, headSha], { cwd: dir }), dir);
  if (!u.ok) return { ok: false, kind: 'moved', error: scrubGitText(u.stderr) || `${feature} moved since the check` };
  return { ok: true, from: headSha, to, via: 'commit-tree' };
});

async function unmergedFiles(wt) {
  const r = await _run(['diff', '--name-only', '--diff-filter=U', '-z'], { cwd: wt });
  return r.ok ? nulNames(r.stdout) : [];
}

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

const COMBINE_STEP_IDENTITY = Object.freeze({ GIT_AUTHOR_NAME: 'worca', GIT_AUTHOR_EMAIL: 'worca@localhost',
  GIT_COMMITTER_NAME: 'worca', GIT_COMMITTER_EMAIL: 'worca@localhost' });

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
  const env = await readEnvFor(dir, remote);
  const stepEnv = { ...stripHostCredentials(process.env), ...COMBINE_STEP_IDENTITY };
  let acc = heads[0];
  let tree = null;
  for (let i = 1; i < heads.length; i++) {
    const m = await _run(['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', acc, heads[i]],
      { cwd: dir, timeoutMs: MERGE_TREE_TIMEOUT_MS, env });
    const [t, ...rest] = nulNames(m.stdout);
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

export const writeCombinedBranch = answering(async (dir, { branch, combine, message }) => {
  if (!isSafeBranchName(branch) || !combine || combine.status !== 'clean' || !SHA_RE.test(combine.tree || '')) {
    return { ok: false, kind: 'bad-request', error: 'a clean combine check and a branch name are required' };
  }
  const parents = [...new Set(combine.heads)];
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
  const u = mustAnswer(await _run(['update-ref', '-m', `worca: ${message}`, `refs/heads/${branch}`, sha, ''], { cwd: dir }), dir);
  return u.ok ? { ok: true, sha, via: 'created' }
    : { ok: false, kind: 'exists', error: scrubGitText(u.stderr) || `${branch} was created meanwhile: try again` };
});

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
  if (name.startsWith(`${remote}/`) && await shaOf(dir, `refs/remotes/${name}`)) {
    return { ok: true, ref: name, local: false, remoteOnly: true, fetchedAt: f?.fetchedAt || null, stale: !!(f && !f.ok) };
  }
  return { ok: false, kind: f && !f.ok && f.kind !== 'no-remote' ? 'stale' : 'missing', ...(f && !f.ok ? { fetchError: { kind: f.kind, message: f.error } } : {}) };
}

export async function listBranches(dir, { remote = 'origin', fresh = true, pattern = null, limit = 100, maxAgeMs = INTERACTIVE_TTL_MS, timeoutMs = INTERACTIVE_TIMEOUT_MS } = {}) {
  if (!dir) return { ok: false, kind: 'failed', error: 'projectDir is required' };
  const safeRemote = isSafeRemoteName(remote) ? remote : 'origin';
  const f = fresh ? await fetchRemote(dir, { remote: safeRemote, maxAgeMs, timeoutMs }) : null;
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
  const when = (e) => Date.parse((e.local || e.remote).at) || 0;
  const all = [...byName.values()].filter((e) => !needle || e.name.toLowerCase().includes(needle))
    .sort((a, b) => when(b) - when(a) || a.name.localeCompare(b.name));
  const cap = Math.min(Math.max(1, Math.trunc(Number(limit)) || 100), 200);
  const rows = await mapWithCap(all.slice(0, cap), 8, async (e) => {
    const tip = e.local || e.remote;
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

export const _testing = {
  defaultRun,
  QUIET_ENV,
  NETWORK_CMDS,
  setRunner(fn) { _runner = typeof fn === 'function' ? fn : defaultRun; },
  reset() { _runner = defaultRun; inflight.clear(); failed.clear(); ownFetch.clear(); lastGood.clear(); },
  forgetProcess() { inflight.clear(); failed.clear(); ownFetch.clear(); lastGood.clear(); },
};
