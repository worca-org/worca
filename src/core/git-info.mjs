import { spawn } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdtemp, mkdir, writeFile, rm, rename, stat } from 'node:fs/promises';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, isAbsolute, dirname, resolve, resolve as resolvePath } from 'node:path';
import { readGitPointer } from './git-pointer.mjs';
import { copyRegularFile, readRegularText, readRegularTextSync } from './regular-file.mjs';
import { githubEnv, credentialEnv } from './github-credentials.mjs';
import { gitEnvFor, githubOnlyEnv, hostLookupNeeded, stripAllForgesExcept, stripHostCredentials } from './host-credentials.mjs';
import { parseRemoteUrl, parseGithubPrUrl, remoteRepoSlug, sshUrlHost, forgeOf, forgeOfPrUrl, FORGE_LABEL } from './forge.mjs';
import { createGithubPr, ownerRepo, ownerRepoOfPrUrl, ciLogTail, rollupChecks, prMergeStatus, clearProvenanceCache } from './pr/github.mjs';
import { createBranchUpstream } from './branch-upstream.mjs';
import * as azurePr from './pr/azure.mjs';
import { readAzureCredentials } from './azure-credentials.mjs';
import { parseAzurePrUrl } from '../shared/azure-remote.mjs';
import * as bitbucketPr from './pr/bitbucket.mjs';
import { readBitbucketCredentials } from './bitbucket-credentials.mjs';
import { parseBitbucketPrUrl } from '../shared/bitbucket-remote.mjs';
import * as giteaPr from './pr/gitea.mjs';
import * as forgejoPr from './pr/forgejo.mjs';
import * as codebergPr from './pr/codeberg.mjs';
import { giteaHosts, giteaConfigured } from './gitea-credentials.mjs';
import { forgejoHosts, forgejoConfigured } from './forgejo-credentials.mjs';
import { codebergConfigured } from './codeberg-credentials.mjs';
import { parseGiteaPrUrl } from '../shared/gitea-remote.mjs';
import { parseCodebergPrUrl } from '../shared/codeberg-remote.mjs';
import * as bbServerPr from './pr/bitbucket-server.mjs';
import { parseBitbucketServerPrUrl } from '../shared/bitbucket-server-remote.mjs';
import { readBitbucketServerCredentials, bitbucketServerHosts } from './bitbucket-server-credentials.mjs';
import { gitAvailable, gitMissingResult, notSeenBy } from './git-available.mjs';
import { guardedGitEnv } from './git-guard.mjs';
import { gaveNoAnswer, mustAnswer, runGit, GIT_ENV_DROP } from './git-run.mjs';
import { limitTracking, limitBlocked, noteLimited, isRateLimitText, probeGhReset, RateLimitedError, _testing as limitsTesting } from './host-rate-limit.mjs';
import { forgetPrStatus, _testing as prStatusTesting } from './pr-status-cache.mjs';
export { parseRemoteUrl, remoteRepoSlug, sameRepo } from './forge.mjs';
export { prHeadRef, normalizeMergeable, prVerdictOf, latestChecks, rollupChecks, prMergeStatus, baseChecks, PR_WATCH_LOG_BYTES, tailBytes } from './pr/github.mjs';

async function defaultRun(cmd, args, { cwd, timeout = 0, env = null } = {}) {
  if (cmd === 'git') {
    const r = await runGit(cwd, args, { timeout, fullEnv: env });
    return r.timedOut ? { ...r, stderr: `git timed out after ${timeout} ms` } : r;
  }
  if (cmd === 'gh') env = stripAllForgesExcept('github', env || process.env);
  if (cwd && cmd === 'gh') {
    try { env = await guardedGitEnv(cwd, { env }); }
    catch (err) { return { ok: false, stdout: '', stderr: err.message, code: -1 }; }
  }
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env } : {}) });
    } catch (err) {
      resolve({ ok: false, stdout: '', stderr: err.message, code: -1 });
      return;
    }
    let stdout = '', stderr = '';
    let settled = false;
    const done = (val) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); resolve(val); };
    const timer = timeout > 0
      ? setTimeout(() => { try { child.kill('SIGKILL'); } catch {} done({ ok: false, stdout, stderr: `${cmd} timed out after ${timeout} ms`, code: -1 }); }, timeout)
      : null;
    child.stdout?.on('data', (b) => (stdout += b.toString()));
    child.stderr?.on('data', (b) => (stderr += b.toString()));
    child.on('error', (err) => done({ ok: false, stdout, stderr: stderr || err.message, code: -1 }));
    child.on('close', (code) => done({ ok: code === 0, stdout, stderr, code: code ?? -1 }));
  });
}

export async function gitOutput(cwd, args, { timeout = 10_000 } = {}) {
  const r = await _run('git', args, { cwd, timeout });
  return r.ok ? r.stdout : null;
}

export const DIFF_TIMEOUT_MS = 120_000;

const ghRunsGit = (args) => args[0] === 'pr' && (args[1] === 'create' || (!args.includes('--repo') && !/^https?:\/\//.test(String(args[2] ?? ''))));
let _runner = defaultRun; const _run = (cmd, args, o) => ((cmd === 'git' || (cmd === 'gh' && ghRunsGit(args))) && !gitAvailable() ? Promise.resolve(gitMissingResult()) : _runner(cmd, args, o));
let _ghCache = null;

const defaultGhHost = (env) => String((env || process.env).GH_HOST || 'github.com').trim() || 'github.com';

async function ghHostOf(args, { cwd = null, env = null } = {}) {
  const named = args.indexOf('--hostname');
  if (named >= 0) return String(args[named + 1]);
  if (args[0] === 'api') return defaultGhHost(env);
  const url = args.find((a) => /^https?:\/\//.test(String(a)));
  if (parseGithubPrUrl(url, { lenient: true })) return 'github.com';
  if (url) { try { return new URL(url).hostname; } catch {} }
  const at = args.indexOf('--repo');
  if (at >= 0) { const parts = String(args[at + 1]).split('/'); return parts.length > 2 ? parts[0] : defaultGhHost(env); }
  return (await projectHost(cwd)) || defaultGhHost(env);
}

const heldText = (key, until) => `API rate limit exceeded: ${new RateLimitedError({ ...key, retryAt: until }).message}`;

async function noteGhLimit(key, env = null) {
  const open = limitBlocked(key);
  if (open) return open;
  const resetAt = await probeGhReset(key, (args) => _run('gh', args, env ? { env } : {}));
  return noteLimited(key, { resetAt });
}

async function ghRead(resource, args, opts = {}) {
  if (!limitTracking()) return _run('gh', args, opts);
  const key = { host: await ghHostOf(args, opts), resource };
  const blocked = limitBlocked(key);
  if (blocked) return { ok: false, stdout: '', code: -1, rateLimited: blocked, stderr: heldText(key, blocked.until) };
  const r = await _run('gh', args, opts);
  if (r.ok || !isRateLimitText(r.stderr)) return r;
  return { ...r, rateLimited: await noteGhLimit(key, opts.env) };
}

async function ghWrite(resource, args, opts = {}) {
  const r = await _run('gh', args, opts);
  if (!r.ok && limitTracking() && isRateLimitText(r.stderr)) await noteGhLimit({ host: await ghHostOf(args, opts), resource }, opts.env);
  return r;
}

export function parseShortstat(out) {
  const ins = /(\d+)\s+insertion/.exec(String(out || ''));
  const del = /(\d+)\s+deletion/.exec(String(out || ''));
  return { added: ins ? Number(ins[1]) : 0, removed: del ? Number(del[1]) : 0 };
}

export async function diffShortstat(projectDir, source, feature) {
  if (!projectDir || !source || !feature) return { added: 0, removed: 0 };
  const snap = await refSnapshot(projectDir);
  const a = snap && resolveName(snap, source), b = snap && resolveName(snap, feature);
  const key = a && b ? `${projectDir}\0${a}...${b}` : null;
  if (key && shortstatCache.has(key)) return { ...shortstatCache.get(key) };
  const r = await _run('git', ['diff', '--shortstat', `${source}...${feature}`], { cwd: projectDir });
  if (!r.ok) return { added: 0, removed: 0 };
  const out = parseShortstat(r.stdout);
  if (key) { if (shortstatCache.size >= 2000) shortstatCache.clear(); shortstatCache.set(key, out); }
  return { ...out };
}
const shortstatCache = new Map();
const SHA = /^[0-9a-f]{40,64}$/i;
function resolveName(snap, name) {
  if (SHA.test(name)) return name.toLowerCase();
  if (!/^[\w./-]+$/.test(name) || /(^|\/)HEAD$|\.\./.test(name)) return null;
  for (const ref of [`refs/${name}`, `refs/tags/${name}`, `refs/heads/${name}`, `refs/remotes/${name}`, `refs/remotes/${name}/HEAD`]) {
    if (snap.has(ref)) return ref.startsWith('refs/tags/') ? null : snap.get(ref);
  }
  return null;
}

export async function commitFilesSince(projectDir, fromSha, toRef, { max = 2000, timeout = 10_000 } = {}) {
  if (!projectDir || typeof fromSha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(fromSha)) return null;
  if (typeof toRef !== 'string' || !toRef || toRef.startsWith('-')) return null;
  const r = await _run('git', ['-c', 'core.quotePath=false', 'log', '--format=%x1e%H', '--name-only', '--no-renames', '-n', String(max), `${fromSha}..${toRef}`, '--'], { cwd: projectDir, timeout });
  if (!r.ok) return null;
  const commits = [];
  for (const chunk of String(r.stdout || '').split('\x1e')) {
    const lines = chunk.split('\n').map((l) => l.replace(/\r$/, ''));
    const sha = (lines.shift() || '').trim();
    if (!sha) continue;
    commits.push({ sha, files: lines.filter((l) => l !== '') });
  }
  return { commits };
}

export async function commitsAhead(projectDir, source, feature, { timeout = 0 } = {}) {
  if (!projectDir || !source || !feature) return null;
  const snap = await refSnapshot(projectDir);
  const a = snap && resolveName(snap, source), b = snap && resolveName(snap, feature);
  if (a && b && a === b) return 0;
  const key = a && b ? `${projectDir}\0${a}..${b}` : null;
  if (key && aheadCache.has(key)) return aheadCache.get(key);
  const r = await _run('git', ['rev-list', '--count', `${source}..${feature}`], { cwd: projectDir, ...(timeout > 0 ? { timeout } : {}) });
  if (!r.ok) return null;
  const n = Number.parseInt(String(r.stdout || '').trim(), 10);
  if (!Number.isInteger(n) || n < 0) return null;
  if (key) { if (aheadCache.size >= 2000) aheadCache.clear(); aheadCache.set(key, n); }
  return n;
}
const aheadCache = new Map();

export async function diffNameStatus(projectDir, base, head, pathspecs = [], { env = null, onFail = null } = {}) {
  if (!projectDir || !base) return [];
  const args = ['-c', 'core.quotePath=false', 'diff', '--name-status', '-M', '-l0', base, ...(head ? [head] : []), '--', ...pathspecs];
  const r = await _run('git', args, { cwd: projectDir, timeout: DIFF_TIMEOUT_MS, ...(env ? { env } : {}) });
  if (!r.ok) { onFail?.(r.stderr); return []; }
  const out = [];
  for (const line of r.stdout.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    const status = parts[0][0];
    if (status === 'R' || status === 'C') {
      out.push({ status, from: parts[1], path: parts[2] });
    } else {
      out.push({ status, path: parts[1] });
    }
  }
  return out;
}

export async function diffNumstat(projectDir, base, head, pathspecs = [], { env = null } = {}) {
  const m = new Map();
  if (!projectDir || !base) return m;
  const args = ['-c', 'core.quotePath=false', 'diff', '--numstat', '-M', '-l0', base, ...(head ? [head] : []), '--', ...pathspecs];
  const r = await _run('git', args, { cwd: projectDir, timeout: DIFF_TIMEOUT_MS, ...(env ? { env } : {}) });
  if (!r.ok) return m;
  for (const line of r.stdout.split('\n')) {
    if (!line.trim()) continue;
    const [a, d, ...rest] = line.split('\t');
    const path = rest[rest.length - 1];
    const binary = a === '-' || d === '-';
    m.set(path, { added: binary ? 0 : Number(a) || 0, removed: binary ? 0 : Number(d) || 0, binary });
  }
  return m;
}

// Why: A person's diff settings can drop a file's header, and then a secret file passes
// as part of the one before it.
const PINNED_DIFF_SHAPE = ['--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'];

export async function diffPatch(projectDir, base, head, pathspecs = [], { env = null } = {}) {
  if (!projectDir || !base) return '';
  // Why: Past git's rename limit, a rename out of a credential file turns into a delete
  // and an add, and its content shows under the new harmless name.
  const args = ['-c', 'core.quotePath=false', 'diff', '-M', '-l0', '--submodule=short', ...PINNED_DIFF_SHAPE, base, ...(head ? [head] : []), '--', ...pathspecs];
  const r = await _run('git', args, { cwd: projectDir, timeout: DIFF_TIMEOUT_MS, ...(env ? { env } : {}) });
  return r.ok ? r.stdout : '';
}

export async function untrackedFiles(projectDir, pathspecs = [], { env = null } = {}) {
  if (!projectDir) return [];
  const args = ['-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard', '-z', '--', '.', ...pathspecs];
  const r = await _run('git', args, { cwd: projectDir, timeout: DIFF_TIMEOUT_MS, ...(env ? { env } : {}) });
  if (!r.ok) return [];
  return r.stdout.split('\0').filter(Boolean);
}

export async function untrackedPatch(projectDir, relPath, { env = null } = {}) {
  const args = ['-c', 'core.quotePath=false', 'diff', '--no-index', ...PINNED_DIFF_SHAPE, '--', '/dev/null', relPath];
  const r = await _run('git', args, { cwd: projectDir, timeout: DIFF_TIMEOUT_MS, ...(env ? { env } : {}) });
  const patch = r.code === 0 || r.code === 1 ? r.stdout : '';
  const binary = /^Binary files /m.test(patch);
  let added = 0;
  if (!binary) for (const line of patch.split('\n')) if (line.startsWith('+') && !line.startsWith('+++')) added += 1;
  return { patch, added, binary };
}

export async function uncommittedPatch(dir, { base = 'HEAD', outFile, scratchObjects = false } = {}) {
  if (!dir || !outFile) return { ok: false, step: 'path', message: 'dir and outFile are required' };
  const env = { ...process.env };
  for (const k of GIT_ENV_DROP) delete env[k];
  let tmp = null;
  try {
    tmp = await mkdtemp(join(tmpdir(), 'worca-uncommitted-'));
    const run = (args) => _run('git', args, { cwd: dir, timeout: DIFF_TIMEOUT_MS, env });
    const fail = (step, r) => ({ ok: false, step, message: String(r.stderr || '').trim() || `git exited ${r.code}` });
    const fromBase = async () => {
      await rm(env.GIT_INDEX_FILE, { force: true });
      return run(['read-tree', base]);
    };
    // Why: Once GIT_INDEX_FILE is set, git answers this with that path and not with the folder's own index.
    const real = await _run('git', ['rev-parse', '--git-path', 'index'], { cwd: dir, env });
    const realPath = real.ok ? real.stdout.trim() : '';
    if (scratchObjects) {
      const o = await _run('git', ['rev-parse', '--git-path', 'objects'], { cwd: dir, env });
      const objPath = o.ok ? o.stdout.trim() : '';
      if (!objPath) return fail('objects', o);
      env.GIT_OBJECT_DIRECTORY = join(tmp, 'objects');
      await mkdir(env.GIT_OBJECT_DIRECTORY, { recursive: true });
      env.GIT_ALTERNATE_OBJECT_DIRECTORIES = isAbsolute(objPath) ? objPath : join(dir, objPath);
    }
    // Why: add -A must go to a copy of the index: on the real one it would stage a
    // person's work and mark merge conflicts as resolved.
    env.GIT_INDEX_FILE = join(tmp, 'index');
    let seeded = false;
    if (realPath) {
      seeded = await copyRegularFile(isAbsolute(realPath) ? realPath : join(dir, realPath), env.GIT_INDEX_FILE, { keepTime: true })
        .then(() => true, () => false);
    }
    if (!seeded) {
      const rt = await fromBase();
      if (!rt.ok) return fail('read-tree', rt);
    }
    let add = await run(['add', '-A']);
    if (!add.ok && seeded) {
      const rt = await fromBase();
      if (!rt.ok) return fail('read-tree', rt);
      add = await run(['add', '-A']);
    }
    if (!add.ok) return fail('add', add);
    const part = `${outFile}.part`;
    const diff = await run(['-c', 'core.quotePath=false', 'diff', '--cached', '--binary', '--no-textconv', '--submodule=short',
      ...PINNED_DIFF_SHAPE, `--output=${part}`, base, '--']);
    if (!diff.ok) {
      await rm(part, { force: true }).catch(() => {});
      return fail('diff', diff);
    }
    const { size: bytes } = await stat(part);
    if (!bytes) {
      await rm(part, { force: true }).catch(() => {});
      return { ok: true, file: null, bytes: 0, missed: notSeenBy(add) };
    }
    await rename(part, outFile);
    return { ok: true, file: outFile, bytes, missed: notSeenBy(add) };
  } catch (e) {
    return { ok: false, step: 'io', message: e?.message || String(e) };
  } finally {
    if (tmp) await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

const refScope = new AsyncLocalStorage();
export function withRefSnapshot(fn) { return refScope.run(new Map(), fn); }
function refScopeOnce(key, make) {
  const scope = refScope.getStore();
  if (!scope) return null;
  if (!scope.has(key)) scope.set(key, make());
  return scope.get(key);
}
export const parseRefTips = (out) => new Map(String(out || '').split(/\r?\n/).map((l) => l.trim().split(' ')).filter((p) => p.length === 2));
export const scopedRefTips = (projectDir) => (refScope.getStore() ? refSnapshot(projectDir) : null);
function refSnapshot(projectDir) {
  if (!projectDir) return null;
  return refScopeOnce(`git-info\0${refKey(projectDir)}`, () => readRefTips(projectDir));
}
const refKey = (dir) => { const r = resolvePath(String(dir)); return process.platform === 'win32' ? r.toLowerCase() : r; };

const REF_TTL_MS = 15_000;
const refRacy = { ms: 2_000 };
const REF_MAX_DIRS = 4_000;
const REF_CACHE_MAX = 256;
const refTipsCache = new Map();
let refReads = 0;

function commonGitDir(dir) {
  try {
    for (let top = realpathSync.native(resolvePath(dir)); ;) {
      const dotGit = join(top, '.git');
      if (existsSync(dotGit)) {
        let gitDir = dotGit;
        if (!existsSync(join(dotGit, 'HEAD'))) {
          const pointer = readGitPointer(dotGit);
          if (!pointer) return null;
          gitDir = resolvePath(top, pointer);
        }
        const cd = join(gitDir, 'commondir');
        return existsSync(cd) ? resolvePath(gitDir, readRegularTextSync(cd, { follow: true }).trim()) : gitDir;
      }
      if (existsSync(join(top, 'HEAD')) && existsSync(join(top, 'objects')) && existsSync(join(top, 'refs'))) {
        const cd = join(top, 'commondir');
        return existsSync(cd) ? resolvePath(top, readRegularTextSync(cd, { follow: true }).trim()) : top;
      }
      const up = dirname(top);
      if (up === top) return null;
      top = up;
    }
  } catch { return null; }
}

function refsStamp(dir, startedAtMs) {
  if (process.env.GIT_DIR || process.env.GIT_COMMON_DIR || process.env.GIT_WORK_TREE) return null;
  const common = commonGitDir(dir);
  if (!common || existsSync(join(common, 'reftable'))) return null;
  const floor = BigInt(Math.floor(startedAtMs - refRacy.ms)) * 1_000_000n;
  const parts = [common];
  let dirs = 0;
  const one = (p, isDirExpected) => {
    let st;
    try { st = statSync(p, { bigint: true }); } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') { parts.push(`${p}\0-`); return 'absent'; }
      return null;
    }
    if (st.mtimeNs >= floor || st.ctimeNs >= floor) return null;
    if (isDirExpected && !st.isDirectory()) return null;
    parts.push(`${p}\0${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`);
    return 'ok';
  };
  const walk = (p) => {
    const r = one(p, true);
    if (r === null) return false;
    if (r === 'absent') return true;
    if (++dirs > REF_MAX_DIRS) return false;
    let ents;
    try { ents = readdirSync(p, { withFileTypes: true }); } catch { return false; }
    for (const e of ents) if (e.isDirectory() && !walk(join(p, e.name))) return false;
    return true;
  };
  if (one(join(common, 'packed-refs'), false) === null) return null;
  if (one(join(common, 'refs'), true) === null) return null;
  for (const ns of ['heads', 'remotes', 'tags']) if (!walk(join(common, 'refs', ns))) return null;
  return parts.join('\n');
}

async function readRefTips(projectDir) {
  const key = refKey(projectDir);
  const cacheable = _runner === defaultRun;
  const startedAt = Date.now();
  const stamp = cacheable ? refsStamp(projectDir, startedAt) : null;
  const hit = stamp && refTipsCache.get(key);
  if (hit && hit.stamp === stamp && startedAt - hit.at < REF_TTL_MS) return hit.tips;
  const running = stamp && refTipsInflight.get(key);
  if (running && running.stamp === stamp) return running.promise;
  const promise = (async () => {
    refReads += 1;
    const r = await _run('git', ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/remotes', 'refs/tags'], { cwd: projectDir });
    const tips = r.ok ? parseRefTips(r.stdout) : null;
    if (stamp && tips) {
      if (refTipsCache.size >= REF_CACHE_MAX && !refTipsCache.has(key)) refTipsCache.delete(refTipsCache.keys().next().value);
      refTipsCache.set(key, { stamp, tips, at: startedAt });
    } else refTipsCache.delete(key);
    return tips;
  })();
  if (stamp) {
    const entry = { stamp, promise };
    refTipsInflight.set(key, entry);
    promise.finally(() => { if (refTipsInflight.get(key) === entry) refTipsInflight.delete(key); }).catch(() => {});
  }
  return promise;
}
const refTipsInflight = new Map();

export async function branchExists(projectDir, branch, { must = false } = {}) {
  if (!projectDir || !branch) return false;
  const snap = await refSnapshot(projectDir);
  if (snap) return snap.has(`refs/heads/${branch}`);
  const r = await _run('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: projectDir });
  return gaveNoAnswer(must ? mustAnswer(r, projectDir) : r, projectDir) ? null : r.ok && !!r.stdout.trim();
}

export async function hasGh({ fresh = false } = {}) {
  if (_ghCache !== null && !fresh) return _ghCache;
  const r = await _run('gh', ['--version']);
  _ghCache = r.ok;
  return _ghCache;
}

async function pushEnv(projectDir, remote) {
  if (!hostLookupNeeded({ push: true })) return githubOnlyEnv('write', { repo: null });
  const u = await _run('git', ['remote', 'get-url', '--push', remote], { cwd: projectDir, env: stripHostCredentials(process.env) });
  const url = u.ok ? String(u.stdout || '').trim().split(/\r?\n/)[0] : '';
  return parseRemoteUrl(url) ? gitEnvFor('write', url) : githubOnlyEnv('write', { repo: null });
}

export function isRemotePackFailure(stderr) {
  return /unpack failed|index-pack (?:failed|abnormal exit)|pack has bad object|inflate: data stream error|bad pack header|unpacker error|did not receive expected object/i.test(String(stderr || ''));
}

async function gcRunning(projectDir) {
  const r = await _run('git', ['rev-parse', '--git-common-dir'], { cwd: projectDir });
  if (!r.ok) return false;
  const common = r.stdout.trim();
  let text;
  try { text = await readRegularText(join(isAbsolute(common) ? common : join(projectDir, common), 'gc.pid')); } catch { return false; }
  const pid = Number.parseInt(String(text).trim().split(/\s+/)[0], 10);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

async function waitForGc(projectDir, { maxMs = 120_000, stepMs = 2_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  const until = now() + maxMs;
  while (now() < until && await gcRunning(projectDir)) await sleep(stepMs);
}

export async function pushBranch(projectDir, branch, remote = 'origin', { gcWait = {} } = {}) {
  const r0 = remote || 'origin';
  const cred = await pushEnv(projectDir, r0);
  if (cred.error) return { ok: false, stderr: cred.error };
  const r = await _run('git', ['push', '-u', r0, branch], { cwd: projectDir, env: cred.env });
  if (r.ok) await forgetPrStatus({ projectDir, head: branch });
  if (r.ok || !isRemotePackFailure(r.stderr)) return { ok: r.ok, stderr: (r.stderr || '').trim() };
  await waitForGc(projectDir, gcWait);
  const again = await _run('git', ['push', '--no-thin', '-u', r0, branch], { cwd: projectDir, env: cred.env });
  if (again.ok) {
    await forgetPrStatus({ projectDir, head: branch });
    return { ok: true, stderr: (again.stderr || '').trim(), retried: true };
  }
  return {
    ok: false,
    retried: true,
    stderr: `${(again.stderr || '').trim()}\n(the remote could not read the pack git sent, twice; a second push waited for ` +
      'any running git gc and sent a self-contained pack. Check the local repository with `git fsck --full`.)',
  };
}

const ISSUE_URL_RE = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/issues\/([1-9]\d*)\/?(?:[?#].*)?$/i;

export function parseGithubIssueUrl(url) {
  if (typeof url !== 'string') return null;
  const m = ISSUE_URL_RE.exec(url.trim());
  return m ? { owner: m[1], repo: m[2], number: Number(m[3]) } : null;
}

const CLOSING_KEYWORD = '(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function issueClosingLine({ sourceUrl, baseRepo = null, body = '' } = {}) {
  const issue = parseGithubIssueUrl(sourceUrl);
  if (!issue) return '';
  const slug = `${issue.owner}/${issue.repo}`;
  const inBase = typeof baseRepo === 'string' && baseRepo.toLowerCase() === slug.toLowerCase();
  const n = issue.number;
  const refs = [`${escapeRe(slug)}#${n}`, `https://github\\.com/${escapeRe(slug)}/issues/${n}`];
  if (inBase) refs.push(`#${n}`);
  const already = new RegExp(`(?<![\\w-])${CLOSING_KEYWORD}:?\\s+(?:${refs.join('|')})(?!\\d)`, 'i');
  if (already.test(String(body ?? ''))) return '';
  return inBase ? `Closes #${n}` : `Closes ${slug}#${n}`;
}

const PROMPT_ISSUE_RE = new RegExp(
  'https://github\\.com/([\\w.-]+)/([\\w.-]+)/issues/(\\d+)'
  + '|(?<![\\w/.-])([\\w.-]+)/([\\w.-]+)#(\\d+)'
  + `|\\b(?:issues?|${CLOSING_KEYWORD}|refs?|see|part of|related to):?\\s+#(\\d+)`,
  'gi',
);
const BODY_ISSUE_RE = new RegExp(
  `\\b(?:${CLOSING_KEYWORD}|refs?|part of|related to):?\\s+(?:(?:[\\w.-]+/[\\w.-]+)?#\\d+|https://github\\.com/[\\w.-]+/[\\w.-]+/issues/\\d+)`, 'i');

export function promptIssueRefLine({ prompt = '', baseRepo = null, body = '' } = {}) {
  if (typeof baseRepo !== 'string' || !baseRepo.includes('/')) return '';
  if (BODY_ISSUE_RE.test(String(body ?? ''))) return '';
  const base = baseRepo.toLowerCase();
  const nums = [];
  for (const m of String(prompt ?? '').matchAll(PROMPT_ISSUE_RE)) {
    const slug = m[1] ? `${m[1]}/${m[2]}` : m[4] ? `${m[4]}/${m[5]}` : base;
    const n = Number(m[3] || m[6] || m[7]);
    if (slug.toLowerCase() === base && n > 0 && !nums.includes(n)) nums.push(n);
    if (nums.length === 5) break;
  }
  return nums.length ? `Refs ${nums.map((n) => `#${n}`).join(', ')}` : '';
}

export const ISSUE_LABELS = Object.freeze(['bug', 'ai']);

const LABEL_REJECTED = /could not add label|label .*not found|must have (?:admin|push|triage)/i;

function ghFailureKind(stderr) {
  const s = String(stderr || '');
  if (/gh auth login|not logged in|authentication|HTTP 401|bad credentials/i.test(s)) return 'auth';
  return 'failed';
}

export async function createIssue({ repo, title, body = '', labels = ISSUE_LABELS }) {
  if (!repo) return { ok: false, kind: 'no-repo', error: 'no GitHub repository is configured' };
  if (!(await hasGh())) {
    return { ok: false, kind: 'no-gh', error: 'the GitHub CLI (gh) is not installed' };
  }

  let dir = null;
  try {
    dir = await mkdtemp(join(tmpdir(), 'worca-issue-'));
    const file = join(dir, 'body.md');
    await writeFile(file, String(body), 'utf8');

    const base = ['issue', 'create', '--repo', repo, '--title', title || 'Run report',
      '--body-file', file];
    const withLabels = [...base, ...labels.flatMap((l) => ['--label', l])];

    let labeled = labels.length > 0;
    let r = labeled ? await _run('gh', withLabels) : await _run('gh', base);
    if (!r.ok && labeled && LABEL_REJECTED.test(r.stderr || '')) {
      labeled = false;
      r = await _run('gh', base);
    }
    if (r.ok) {
      const url = ((r.stdout || '').trim().split(/\r?\n/).pop() || '').trim();
      return { ok: true, url, labeled };
    }
    return { ok: false, kind: ghFailureKind(r.stderr),
             error: (r.stderr || '').trim() || `gh exited ${r.code}` };
  } catch (err) {
    return { ok: false, kind: 'failed', error: err && err.message ? err.message : String(err) };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function readPrBody({ projectDir = null, prUrl } = {}) {
  if (!prUrl) return { ok: false, error: 'prUrl is required' };
  const r = await ghRead('graphql', ['pr', 'view', prUrl, '--json', 'body', '-q', '.body'],
    { cwd: projectDir || undefined, env: (await githubEnv('read', { repo: ownerRepoOfPrUrl(prUrl) })).env });
  if (!r.ok) return { ok: false, error: (r.stderr || '').trim() || `gh exited ${r.code}` };
  return { ok: true, body: String(r.stdout || '').replace(/\r?\n$/, '') };
}

export async function editPrBody({ projectDir = null, prUrl, body } = {}) {
  if (!prUrl) return { ok: false, error: 'prUrl is required' };
  const cred = await githubEnv('write', { repo: ownerRepoOfPrUrl(prUrl) });
  if (cred.error) return { ok: false, error: cred.error };
  const r = await _run('gh', ['pr', 'edit', prUrl, '--body', String(body ?? '')], { cwd: projectDir || undefined, env: cred.env });
  return r.ok ? { ok: true } : { ok: false, error: (r.stderr || '').trim() || `gh exited ${r.code}` };
}

export async function ghRepoAccess({ repo } = {}) {
  const slug = ownerRepo(repo);
  if (!slug) return { ok: false, error: 'repo is required' };
  const cred = await githubEnv('write', { repo: slug });
  if (cred.error) return { ok: false, error: cred.error };
  const r = await _run('gh', ['api', `repos/${slug}`, '--jq', '.permissions'], { env: cred.env, timeout: 30_000 });
  if (!r.ok) return { ok: false, error: (r.stderr || '').trim() || `gh exited ${r.code}` };
  let perms = null;
  try { perms = JSON.parse(String(r.stdout || '').trim() || 'null'); } catch { perms = null; }
  return { ok: true, canPush: perms && typeof perms === 'object' ? perms.push === true : null };
}

export async function ghForkRepo({ repo, waitMs = 60_000, stepMs = 2_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const slug = ownerRepo(repo);
  if (!slug) return { ok: false, error: 'repo is required' };
  const cred = await githubEnv('write', { repo: slug });
  if (cred.error) return { ok: false, error: cred.error };
  const r = await _run('gh', ['api', '-X', 'POST', `repos/${slug}/forks`, '-F', 'default_branch_only=true', '--jq', '.full_name'],
    { env: cred.env, timeout: 60_000 });
  const full = String(r.stdout || '').trim();
  if (!r.ok || !/^[^/\s]+\/[^/\s]+$/.test(full)) return { ok: false, error: (r.stderr || '').trim() || `gh exited ${r.code}` };
  const until = Date.now() + waitMs;
  for (;;) {
    const v = await _run('gh', ['api', `repos/${full}`, '--jq', '.full_name'], { env: cred.env, timeout: 30_000 });
    if (v.ok && String(v.stdout || '').trim()) break;
    if (Date.now() >= until) return { ok: false, error: `the fork ${full} was not ready after ${Math.round(waitMs / 1000)} s; try again in a minute` };
    await sleep(stepMs);
  }
  const [owner, name] = full.split('/');
  return { ok: true, owner, repo: name, slug: full };
}

export async function listRemotes(projectDir) {
  if (!projectDir) return { ok: false, remotes: [], error: 'projectDir is required' };
  const r = await _run('git', ['remote', '-v'], { cwd: projectDir });
  if (!r.ok) return { ok: false, remotes: [], error: (r.stderr || '').trim() || `git exited ${r.code}` };
  const byName = new Map();
  for (const raw of (r.stdout || '').split(/\r?\n/)) {
    const m = /^(\S+)\t(.+?)\s+\((fetch|push)\)$/.exec(raw.trim());
    if (!m) continue;
    const [, name, url, kind] = m;
    const e = byName.get(name) || { name, fetchUrl: null, pushUrl: null };
    if (kind === 'fetch') e.fetchUrl = url; else e.pushUrl = url;
    byName.set(name, e);
  }
  const remotes = await Promise.all([...byName.values()].map(async (e) => {
    const url = parseRemoteUrl(e.pushUrl) ? e.pushUrl : e.fetchUrl;
    const parsed = await resolveSshAlias(url, parseRemoteUrl(url));
    return {
      ...e,
      host: parsed?.host ?? null, owner: parsed?.owner ?? null, repo: parsed?.repo ?? null,
      slug: remoteRepoSlug(parsed),
      forge: forgeOf(parsed), org: parsed?.org ?? null, project: parsed?.project ?? null,
    };
  }));
  return { ok: true, remotes };
}

const sshAliasCache = new Map();
const SSH_ALIAS_TIMEOUT_MS = 3_000;
const HOST_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

export async function resolveRemoteUrl(url) {
  return resolveSshAlias(url, parseRemoteUrl(url));
}

async function resolveSshAlias(url, parsed) {
  if (!parsed || forgeOf(parsed)) return parsed;
  const ssh = sshUrlHost(url);
  if (!ssh || !HOST_NAME_RE.test(ssh.host)) return parsed;
  const key = ssh.host.toLowerCase();
  if (!sshAliasCache.has(key)) {
    const lookup = _run('ssh', ['-G', '--', ssh.host], { timeout: SSH_ALIAS_TIMEOUT_MS }).then((r) => {
      if (!r.ok) throw new Error('ssh -G failed');
      const real = (/^hostname\s+(\S+)\s*$/im.exec(r.stdout || '') || [])[1];
      return real && HOST_NAME_RE.test(real) && real.toLowerCase() !== key ? real : null;
    }).catch(() => {
      if (sshAliasCache.get(key) === lookup) sshAliasCache.delete(key);
      return null;
    });
    sshAliasCache.set(key, lookup);
  }
  const real = await sshAliasCache.get(key);
  return (real && parseRemoteUrl(ssh.withHost(real))) || parsed;
}

export async function listRemoteBranches(projectDir, remoteNames = []) {
  if (!projectDir) return { ok: false, byRemote: {}, error: 'projectDir is required' };
  const r = await _run('git', ['for-each-ref', '--format=%(refname)', 'refs/remotes/'], { cwd: projectDir });
  if (!r.ok) return { ok: false, byRemote: {}, error: (r.stderr || '').trim() || `git exited ${r.code}` };
  const names = [...remoteNames].sort((a, b) => b.length - a.length);
  const byRemote = Object.fromEntries(remoteNames.map((n) => [n, []]));
  for (const raw of (r.stdout || '').split(/\r?\n/)) {
    const rest = raw.trim().startsWith('refs/remotes/') ? raw.trim().slice('refs/remotes/'.length) : '';
    const name = rest && names.find((n) => rest.startsWith(`${n}/`));
    const branch = name ? rest.slice(name.length + 1) : '';
    if (branch && branch !== 'HEAD') byRemote[name].push(branch);
  }
  return { ok: true, byRemote };
}

export async function prBaseBranch(projectDir, name, remoteNames = []) {
  if (!projectDir || typeof name !== 'string') return name;
  const remote = [...remoteNames].sort((a, b) => b.length - a.length).find((n) => name.startsWith(`${n}/`));
  if (!remote || name.length === remote.length + 1) return name;
  const r = await _run('git', ['for-each-ref', '--format=%(refname)', `refs/heads/${name}`, `refs/remotes/${name}`], { cwd: projectDir });
  if (!r.ok) return name;
  const refs = new Set((r.stdout || '').split(/\r?\n/).map((s) => s.trim()));
  return !refs.has(`refs/heads/${name}`) && refs.has(`refs/remotes/${name}`) ? name.slice(remote.length + 1) : name;
}

const GH_CHIP_TIMEOUT_MS = 10_000;
const ghChipPr = (n) => {
  if (!n || typeof n.title !== 'string') return null;
  const state = n.state === 'MERGED' ? 'merged' : n.state === 'CLOSED' ? 'closed' : n.state === 'OPEN' ? (n.isDraft ? 'draft' : 'open') : null;
  return state ? { kind: 'pr', title: n.title, state } : null;
};
const ghChipIssue = (n) => {
  if (!n || typeof n.title !== 'string') return null;
  const state = n.state === 'OPEN' ? 'open' : n.state === 'CLOSED' ? 'closed' : null;
  return state ? { kind: 'issue', title: n.title, state } : null;
};

export async function ghItemSummaries({ repo, numbers, timeout = GH_CHIP_TIMEOUT_MS }) {
  const out = new Map();
  const [owner, name, extra] = String(repo || '').split('/');
  const list = [...new Set(Array.isArray(numbers) ? numbers : [])].filter((n) => Number.isSafeInteger(n) && n > 0 && n < 1e9);
  if (!owner || !name || extra !== undefined || !list.length || !(await hasGh())) return out;
  const aliases = list.map((n) => `p${n}: pullRequest(number: ${n}) { title state isDraft } i${n}: issue(number: ${n}) { title state }`);
  const query = `query { r: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${aliases.join(' ')} } }`;
  const cred = await githubEnv('read', { repo: `${owner}/${name}` });
  // Why: A failed token must not fall back to the gh login of the person who runs the server.
  if (cred.error) return out;

  const r = await ghRead('graphql', ['api', 'graphql', '--hostname', 'github.com', '-f', `query=${query}`], { timeout, env: cred.env });
  let body = null;
  try { body = JSON.parse(r.stdout || 'null'); } catch { body = null; }
  const node = body && body.data && body.data.r;
  if (!node || typeof node !== 'object') return out;
  for (const n of list) { const it = ghChipPr(node[`p${n}`]) || ghChipIssue(node[`i${n}`]); if (it) out.set(n, it); }
  return out;
}

export const { branchPushedTo, branchUpstream, publishedHead, prSearchTarget } = createBranchUpstream({ run: _run, listRemotes, scopedRefTips, refScopeOnce, refKey });
const githubPr = createGithubPr({ run: _run, ghRead, ghWrite, ghUsable, hasGh });
export const { prChecks: ghPrChecks, prWatchSnapshot: ghPrWatchSnapshot, failedBuildLog: ghFailedJobLog,
  replyToThread: ghReplyToThread, prComment: ghPrComment } = githubPr;

const restFailure = (e) => ({ ok: false,
  reason: ['rate-limited', 'auth', 'network'].includes(e?.kind) ? e.kind : e?.kind === 'timeout' ? 'network' : 'failed',
  ...(Number.isFinite(e?.retryAt) ? { retryAt: e.retryAt } : {}) });

async function restLookup(pr, { searchTarget, prUrl, baseRepo, includeClosed }) {
  const strip = (p) => (p ? { state: p.state, url: p.url, number: p.number, isDraft: p.isDraft === true, mergeable: p.mergeable || 'UNKNOWN' } : null);
  const recorded = prUrl ? await pr.viewPr({ prUrl, withMergeable: true, strict: true }) : null;
  if (recorded && (recorded.state === 'OPEN' || recorded.state === 'MERGED')) return strip(recorded);
  const { head } = await searchTarget();
  const found = await pr.findPrForBranch({ head, baseRepo, includeClosed, withMergeable: !prUrl, strict: true });
  if (!prUrl || (found && found.state !== 'CLOSED')) return strip(found);
  if (!includeClosed) return null;
  return strip(recorded?.state === 'CLOSED' ? recorded : found);
}

const restForge = (forge, pr, { parse, configured }) => ({
  forge, label: FORGE_LABEL[forge], rest: true, configured,
  available: (remote) => pr.available({ host: remote?.host }), forkRefusal: pr.forkRefusal,
  createPr: (opts) => pr.createPr(opts),
  async lookup({ searchTarget, prUrl, baseRepo, includeClosed }) {
    try { return { ok: true, pr: await restLookup(pr, { searchTarget, prUrl, baseRepo: prUrl ? parse(prUrl) : baseRepo, includeClosed }) }; }
    catch (e) { return restFailure(e); }
  },
  async prMergeable({ head, prUrl, baseRepo }) {
    const found = prUrl ? await pr.viewPr({ prUrl, withMergeable: true }) : await pr.findPrForBranch({ head, baseRepo, withMergeable: true });
    return found?.mergeable || 'UNKNOWN';
  },
  prLifecycleState: async ({ prUrl }) => (await pr.viewPr({ prUrl }))?.state || null,
  async prBaseOf(opts) {
    let snap = null;
    try { snap = await pr.prWatchSnapshot(opts); } catch { snap = null; }
    const base = snap && snap.ok && snap.pr ? snap.pr.base : null;
    return typeof base === 'string' && base ? { ok: true, base } : { ok: false, reason: 'failed' };
  },
  async prChecks({ prUrl }) {
    const f = await pr.prCheckFacts({ prUrl });
    if (!f) return null;
    const checks = rollupChecks(f.items, { baseFailing: f.baseFailing });
    return { checks, mergeable: f.mergeable, base: f.base,
      status: prMergeStatus({ checks, mergeable: f.mergeable, mergeState: f.mergeState, reviewDecision: f.reviewDecision, draft: f.draft, base: f.base }) };
  },
  prWatchSnapshot: (opts) => pr.prWatchSnapshot(opts),
  async failedBuildLog(opts) {
    const r = await pr.failedBuildLog(opts);
    return r.ok ? { ok: true, text: ciLogTail(String(r.text || '')) } : r;
  },
  replyToThread: (opts) => pr.replyToThread(opts),
  prComment: (opts) => pr.prComment(opts),
});

const FORGES = {
  github: { forge: 'github', label: FORGE_LABEL.github, rest: false, configured: () => hasGh(), ...githubPr },
  azure: restForge('azure', azurePr, { parse: parseAzurePrUrl, configured: () => readAzureCredentials().mode !== 'none' }),
  bitbucket: restForge('bitbucket', bitbucketPr, { parse: parseBitbucketPrUrl, configured: () => readBitbucketCredentials().mode !== 'none' }),
  'bitbucket-server': restForge('bitbucket-server', bbServerPr, { parse: parseBitbucketServerPrUrl,
    configured: () => readBitbucketServerCredentials().mode !== 'none' && bitbucketServerHosts(process.env).size > 0 }),
  gitea: restForge('gitea', giteaPr, { parse: (url) => parseGiteaPrUrl(url, giteaHosts()), configured: () => giteaConfigured() }),
  forgejo: restForge('forgejo', forgejoPr, { parse: (url) => parseGiteaPrUrl(url, forgejoHosts()), configured: () => forgejoConfigured() }),
  codeberg: restForge('codeberg', codebergPr, { parse: parseCodebergPrUrl, configured: () => codebergConfigured() }),
};

const adapterFor = (remoteOrUrl) => FORGES[typeof remoteOrUrl === 'string' ? forgeOfPrUrl(remoteOrUrl) : forgeOf(remoteOrUrl)] || FORGES.github;

const restCredential = () => Object.values(FORGES).some((f) => f.rest && f.configured());

export const prProviderFor = (remote) => {
  const forge = adapterFor(remote);
  return { ...forge, available: () => forge.available(remote) };
};

export async function prHostsAvailable() {
  return Object.fromEntries(await Promise.all(Object.entries(FORGES).map(async ([forge, f]) => [forge, await f.configured()])));
}
export async function anyPrHost() { return Object.values(await prHostsAvailable()).some(Boolean); }

async function prBaseRemote(projectDir) {
  const rl = await listRemotes(projectDir);
  if (!rl.ok || !rl.remotes.length) return null;
  return rl.remotes.find((r) => r.name === 'upstream') || rl.remotes.find((r) => r.name === 'origin') || rl.remotes[0];
}
const hostCache = new Map();
export function projectHost(projectDir) {
  if (!projectDir) return Promise.resolve(null);
  const key = resolve(projectDir);
  if (!hostCache.has(key)) {
    const host = prBaseRemote(projectDir).then((r) => r?.host || null);
    hostCache.set(key, host);
    host.then((h) => { if (!h && hostCache.get(key) === host) hostCache.delete(key); });
  }
  return hostCache.get(key);
}
async function restBaseRemote(projectDir) {
  if (!projectDir || !restCredential()) return null;
  const r = await prBaseRemote(projectDir);
  return adapterFor(r).rest ? r : null;
}

export const ghHasLogin = async (host) => (await _run('gh', ['auth', 'token', '--hostname', host], { env: credentialEnv('read') })).ok;

export async function projectHasPrHost(projectDir) {
  if (!(await anyPrHost())) return false;
  const rl = await listRemotes(projectDir);
  if (!rl.ok || !rl.remotes.length) return true;
  const rest = await restBaseRemote(projectDir);
  if (rest) return adapterFor(rest).configured();
  if (!(await hasGh())) return false;
  for (const r of rl.remotes) {
    if (forgeOf(r) === 'github' || (r.host && !adapterFor(r).rest && (await ghHasLogin(r.host)))) return true;
  }
  return false;
}

async function ghUsable() {
  return !restCredential() || hasGh();
}

export async function createPr(opts) {
  const r = await adapterFor(opts.baseRemote).createPr({ ...opts, baseRepo: opts.baseRemote, pushRepo: opts.pushRemote || null });
  if (r.ok) await forgetPrStatus({ projectDir: opts.projectDir, head: opts.head, url: r.url || null });
  return r;
}

export async function prMergeable(opts = {}) {
  if (opts.prUrl) return adapterFor(opts.prUrl).prMergeable(opts);
  const baseRepo = adapterFor(opts.baseRemote).rest ? opts.baseRemote : await restBaseRemote(opts.projectDir);
  return adapterFor(baseRepo).prMergeable({ ...opts, baseRepo });
}

export async function findPrForBranch(opts) {
  const r = await lookupPrForBranch(opts);
  return r.ok ? r.pr : null;
}

export async function lookupPrForBranch({ projectDir, head, prUrl = null, withVerdict = false, includeClosed = false, base = null, published = null } = {}) {
  if (!projectDir || !head) return { ok: true, pr: null };
  const baseRepo = prUrl ? null : await restBaseRemote(projectDir);
  const adapter = adapterFor(prUrl || baseRepo);
  const searchTarget = () => prSearchTarget({ projectDir, head, base, published, withOwner: !adapter.rest });
  return adapter.lookup({ projectDir, searchTarget, prUrl, baseRepo, withVerdict, includeClosed });
}

export async function prLifecycleState({ projectDir, prUrl }) {
  if (!projectDir || !prUrl) return null;
  return adapterFor(prUrl).prLifecycleState({ projectDir, prUrl });
}

export async function prBaseOf({ projectDir = null, prUrl } = {}) {
  if (!prUrl) return { ok: false, reason: 'failed' };
  return adapterFor(prUrl).prBaseOf({ projectDir, prUrl });
}

export async function latestTag(projectDir) {
  if (!projectDir) return null;
  const r = await _run('git', ['describe', '--tags', '--abbrev=0'], { cwd: projectDir });
  const t = r.ok ? String(r.stdout || '').trim() : '';
  return t || null;
}

export async function createDraftRelease({ projectDir = null, prUrl, tag, target = null } = {}) {
  const repo = ownerRepoOfPrUrl(prUrl);
  if (!repo) return { ok: false, error: 'a draft release needs a GitHub pull request' };
  const cred = await githubEnv('write', { repo });
  if (cred.error) return { ok: false, error: cred.error };
  const args = ['release', 'create', String(tag), '--draft', '--repo', repo, '--title', String(tag), '--generate-notes',
    ...(target ? ['--target', String(target)] : [])];
  const r = await _run('gh', args, { cwd: projectDir || undefined, env: cred.env });
  if (!r.ok) return { ok: false, error: (r.stderr || '').trim() || `gh exited ${r.code}` };
  const url = String(r.stdout || '').trim().split(/\r?\n/).pop() || null;
  return { ok: true, url };
}

export async function branchTips(projectDir, branch, remote) {
  if (!projectDir || !branch) return null;
  const refs = [`refs/heads/${branch}`, ...(remote ? [`refs/remotes/${remote}/${branch}`] : [])];
  const snap = await refSnapshot(projectDir);
  if (snap) return { local: snap.get(refs[0]) || null, remote: remote ? snap.get(refs[1]) || null : null };
  const r = await _run('git', ['for-each-ref', '--format=%(refname) %(objectname)', ...refs], { cwd: projectDir });
  if (!r.ok) return null;
  const sha = new Map((r.stdout || '').split(/\r?\n/).map((l) => l.trim().split(' ')).filter((p) => p.length === 2));
  return { local: sha.get(refs[0]) || null, remote: remote ? sha.get(refs[1]) || null : null };
}

export async function tipsRelation(projectDir, local, remote) {
  if (!projectDir || !local || !remote) return null;
  if (local === remote) return 'same';
  const sha = /^[0-9a-f]{40,64}$/i;
  const key = sha.test(local) && sha.test(remote) ? `${remote}...${local}` : null;
  if (key && relationCache.has(key)) return relationCache.get(key);
  const r = await _run('git', ['rev-list', '--left-right', '--count', `${remote}...${local}`], { cwd: projectDir });
  const m = r.ok && /^(\d+)\s+(\d+)\s*$/.exec(r.stdout || '');
  if (!m) return null;
  const behind = Number(m[1]) > 0;
  const ahead = Number(m[2]) > 0;
  const rel = ahead && behind ? 'diverged' : ahead ? 'ahead' : behind ? 'behind' : 'same';
  if (key) { if (relationCache.size >= 2000) relationCache.clear(); relationCache.set(key, rel); }
  return rel;
}
const relationCache = new Map();

export async function restoreBranchFromRemote(projectDir, branch, remote) {
  const r = await _run('git', ['branch', '--', branch, `refs/remotes/${remote}/${branch}`], { cwd: projectDir });
  return r.ok;
}

export function prWatchSnapshot(opts = {}) { return adapterFor(opts.prUrl).prWatchSnapshot(opts); }
export function prWatchJobLog(opts = {}) { return adapterFor(opts.prUrl).failedBuildLog(opts); }
export function prWatchReply(opts = {}) { return adapterFor(opts.prUrl).replyToThread(opts); }
export function prWatchComment(opts = {}) { return adapterFor(opts.prUrl).prComment(opts); }
export function prChecks({ projectDir, prUrl } = {}) { return adapterFor(prUrl).prChecks({ projectDir, prUrl }); }

export async function commitMessages(projectDir, from, to, { max = 200 } = {}) {
  if (!projectDir || !from || !to) return [];
  const r = await _run('git', ['log', '--no-merges', '--reverse', `--max-count=${max}`, '--format=%x1e%s%x1f%b', `${from}..${to}`, '--'],
    { cwd: projectDir, timeout: DIFF_TIMEOUT_MS });
  if (!r.ok) return [];
  return String(r.stdout || '').split('\x1e').slice(1).map((rec) => {
    const [subject = '', body = ''] = rec.split('\x1f');
    return { subject: subject.trim(), body: body.trim() };
  }).filter((c) => c.subject);
}

export async function commitSubjects(projectDir, from, to) {
  if (!projectDir || !from || !to) return { ok: false, subjects: [], error: 'projectDir, from and to are required' };
  const r = await _run('git', ['log', '--format=%s', `${from}..${to}`], { cwd: projectDir });
  return r.ok ? { ok: true, subjects: String(r.stdout || '').split(/\r?\n/).filter(Boolean) }
    : { ok: false, subjects: [], error: (r.stderr || '').trim() || `git exited ${r.code}` };
}

export async function leftoverMarkers(projectDir, { from, to, files = [] } = {}) {
  if (!projectDir || !from || !to) return { ok: false, error: 'projectDir, from and to are required' };
  const paths = (files || []).filter((f) => typeof f === 'string' && f && !f.startsWith('-'));
  const d = await _run('git', ['diff', '--check', from, to, ...(paths.length ? ['--', ...paths] : [])], { cwd: projectDir });
  if (!d.ok && d.code !== 2) return { ok: false, error: (d.stderr || '').trim() || `git exited ${d.code}` };
  const markers = String(d.stdout || '').split(/\r?\n/).filter((l) => /: leftover conflict marker$/.test(l))
    .map((l) => l.replace(/: leftover conflict marker$/, ''));
  return { ok: true, markers };
}

export async function checkConflictMerge(projectDir, { baseSha, from, to } = {}) {
  if (!projectDir || !baseSha || !from || !to) return { ok: false, error: 'projectDir, baseSha, from and to are required' };
  const anc = await _run('git', ['merge-base', '--is-ancestor', baseSha, to], { cwd: projectDir });
  if (!anc.ok && anc.code !== 1) return { ok: false, error: (anc.stderr || '').trim() || `git exited ${anc.code}` };
  const m = await leftoverMarkers(projectDir, { from, to });
  if (!m.ok) return m;
  return { ok: true, merged: anc.ok, markers: m.markers };
}

export async function refHoldsCommit(projectDir, { ref, sha } = {}) {
  if (!projectDir || !ref || !sha) return { ok: false, error: 'projectDir, ref and sha are required' };
  const failed = (r) => ({ ok: false, error: (r.stderr || '').trim() || `git exited ${r.code}` });
  if (!ref.startsWith('refs/') || !/^[0-9a-f]{4,64}$/i.test(sha)) return { ok: false, error: 'not a full ref name and a commit sha' };
  for (const name of [ref, sha]) {
    const r = await _run('git', ['rev-parse', '--verify', '-q', `${name}^{commit}`], { cwd: projectDir });
    if (r.code === 1) return { ok: true, holds: false };
    if (!r.ok) return failed(r);
  }
  const anc = await _run('git', ['merge-base', '--is-ancestor', sha, ref], { cwd: projectDir });
  if (!anc.ok && anc.code !== 1) return failed(anc);
  return { ok: true, holds: anc.ok };
}

export function parseGhInclude(out) {
  const s = String(out || '');
  const m = /^HTTP\/[\d.]+ (\d{3})[^\n]*\r?\n((?:[^\r\n]+\r?\n)*)\r?\n([\s\S]*)$/.exec(s);
  if (!m) return { status: null, headers: {}, text: s };
  const headers = {};
  for (const line of m[2].split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return { status: Number(m[1]), headers, text: m[3] };
}

const GH_ACCEPT = new Set(['application/vnd.github+json', 'application/vnd.github.full+json']);
export async function ghApi({ role = 'read', repo = null, method = 'GET', path, body = null, etag = null, timeout = 30_000, asPerson = true, accept = 'application/vnd.github+json' } = {}) {
  if (!GH_ACCEPT.has(accept)) return { ok: false, status: null, class: 'failed', error: 'unsupported Accept type' };
  if (!path) return { ok: false, status: null, class: 'failed', error: 'path is required' };
  const cred = await githubEnv(role, { repo: ownerRepo(repo), asPerson });
  if (cred.error) return { ok: false, status: null, class: 'auth', error: cred.error };
  const limitKey = (resource) => ({ host: defaultGhHost(cred.env), resource });
  if (method === 'GET') {
    const key = limitKey('core');
    const blocked = limitBlocked(key);
    if (blocked) return { ok: false, status: null, class: 'rate-limit', error: heldText(key, blocked.until), resetAt: blocked.until };
  }
  const args = ['api', '--include', '-X', method, '-H', `Accept: ${accept}`, path];
  if (etag) args.push('-H', `If-None-Match: ${etag}`);
  let dir = null;
  if (body != null) {
    dir = await mkdtemp(join(tmpdir(), 'worca-ghapi-'));
    const file = join(dir, 'body.json');
    await writeFile(file, JSON.stringify(body));
    args.push('--input', file);
  }
  let r;
  try { r = await _run('gh', args, { env: cred.env, timeout }); }
  finally { if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {}); }
  const res = parseGhInclude(r.stdout);
  if (res.status === 304) return { ok: true, status: 304, notModified: true, json: null, etag };
  if (r.ok && res.status && res.status < 300) {
    let parsed = null;
    try { parsed = res.text.trim() ? JSON.parse(res.text) : null; } catch { parsed = null; }
    return { ok: true, status: res.status, json: parsed, etag: res.headers.etag || null, link: res.headers.link || null };
  }
  const err = (r.stderr || '').trim() || res.text.trim().slice(0, 300) || `gh exited ${r.code}`;
  const limited = res.status === 429 || (res.status === 403 && res.headers['x-ratelimit-remaining'] === '0') || /rate limit/i.test(err);
  if (!limited) return { ok: false, status: res.status, class: ghFailureKind(err), error: err };
  const failure = { ok: false, status: res.status, class: 'rate-limit', error: err };
  if (!limitTracking()) return failure;
  const key = limitKey(res.headers['x-ratelimit-resource'] === 'graphql' ? 'graphql' : 'core');
  const retryAfter = res.headers['retry-after'] ?? null;
  const remaining = res.headers['x-ratelimit-remaining'];
  const secondary = remaining != null && remaining !== '0';
  const reset = res.headers['x-ratelimit-reset'];
  let resetAt = !secondary && reset ? Number(reset) * 1000 : null;
  if (retryAfter == null && !secondary && !Number.isFinite(resetAt)) {
    resetAt = await probeGhReset(key, (a) => _run('gh', a, { env: cred.env }));
  }
  const { until } = noteLimited(key, { retryAfter, resetAt, ...(secondary ? { fallbackMs: 60_000 } : {}) });
  return { ...failure, resetAt: until };
}

export const _testing = {
  defaultRun,
  setRunner(fn) {
    _runner = typeof fn === 'function' ? fn : defaultRun; _ghCache = null; sshAliasCache.clear(); hostCache.clear(); clearProvenanceCache();
    if (_runner !== defaultRun) { limitsTesting.suspendUnlessDir(); prStatusTesting.suspendUnlessDir(); }
  },
  reset() {
    _runner = defaultRun; _ghCache = null; sshAliasCache.clear(); hostCache.clear(); relationCache.clear(); shortstatCache.clear(); aheadCache.clear();
    refTipsCache.clear(); refTipsInflight.clear(); clearProvenanceCache();
    limitsTesting.reset(); prStatusTesting.reset();
  },
  refReads: () => refReads,
  clearRefTips() { refTipsCache.clear(); refTipsInflight.clear(); },
  setRefRacyMs(ms) { const prev = refRacy.ms; refRacy.ms = ms; return prev; },
};
