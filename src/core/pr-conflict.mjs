import { devNull, tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, relative, isAbsolute } from 'node:path';
import { forgeOfRepo } from './automations.mjs';
import { cleanText } from './pr-post.mjs';
import { runGit } from './git-run.mjs';
import { guardedWorktreeAdd } from './git-guard.mjs';
import { fetchRefs as defaultFetchRefs, hookFreeArgs, startConflictMerge, remoteInfo, scrubGitText } from './git-sync.mjs';
import { gitEnvFor, hostLookupNeeded, githubOnlyEnv } from './host-credentials.mjs';
import { parseRemoteUrl } from './forge.mjs';
import { worcaHome } from './home.mjs';
import { killTree } from './graph/script-runner.mjs';
import { isSafeBranchName } from '../shared/branch-name.mjs';
import { repoFileError } from '../shared/repo-file.mjs';
import { runShellStep } from './workflow-tests/shell-step.mjs';

export const RESOLVE_LIMITS = Object.freeze({ attemptsPerPr: 2, perDay: 10, capUsd: 5, lineChars: 300, files: 50, staleMs: 10 * 60_000, pausedMs: 60 * 60_000, unreadMs: 60 * 60_000, gitMs: 120_000, fetchMs: 10 * 60_000 });
export const COMMAND_TEXT = '/worca fix conflicts';
export const WRITE_ROLES = Object.freeze(['admin', 'maintain', 'write']);

const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const SHA_RE = /^[0-9a-f]{40,64}$/i;
const EXIT = { yes: 0, refused: 3, unknown: 1 };
export const exitOf = (status) => EXIT[status] ?? 1;

export function mergeableOf(pr) {
  if (pr?.mergeable === false || pr?.mergeable_state === 'dirty') return 'CONFLICTING';
  return pr?.mergeable === true ? 'MERGEABLE' : 'UNKNOWN';
}

const REFUSALS = {
  fork: () => 'I can\'t fix the conflicts here: this pull request comes from a fork.',
  closed: () => 'I can\'t fix the conflicts: this pull request is closed.',
  merged: () => 'I can\'t fix the conflicts: this pull request is merged.',
  'no-conflict': ({ base }) => `There is nothing to fix: this branch no longer conflicts with \`${base || 'its base'}\`.`,
  'watch-busy': () => 'Watch PR is already fixing this pull request, so I\'ll leave the conflicts to it.',
  attempts: () => `I won't try again: this pull request already had ${RESOLVE_LIMITS.attemptsPerPr} attempts.`,
  'daily-cap': () => `I can't start now: this rule already made ${RESOLVE_LIMITS.perDay} attempts today.`,
  busy: () => 'I can\'t start now: another fix is at work. Reply again once it is done.',
  'monthly-budget': () => 'I can\'t start now: the rule\'s monthly budget is reached.',
  moved: () => `The branch moved while I read it. Reply \`${COMMAND_TEXT}\` again to retry.`,
  'no-project': () => 'I can\'t fix the conflicts here: this rule has no project checkout on this machine.',
  'not-github': () => 'I can\'t fix the conflicts here: fixing conflicts works on GitHub only.',
  'not-allowed': () => 'I can\'t fix the conflicts: the person who asked has no write access.',
  'no-tests': ({ path, base }) => (path ? `I can't fix the conflicts here: \`${path}\` is not on \`${base}\`.` : 'I can\'t fix the conflicts here: this rule names no tests file.'),
  'bad-tests': ({ path, base, error }) => `I can't fix the conflicts: \`${path}\` on \`${base}\` is not valid: ${error}.`,
  'workflow-files': () => 'I can\'t fix the conflicts: files under `.github/` are in conflict, and I don\'t resolve those.',
  binary: ({ files }) => `I can't fix the conflicts: ${files} are not text files.`,
  'marker-size': ({ files }) => `I can't fix the conflicts: the attribute \`conflict-marker-size\` is set for ${files}, and I don't resolve those.`,
};
export const refusalText = (reason, ctx = {}) => (REFUSALS[reason] || (() => 'I can\'t fix the conflicts right now.'))(ctx);

const FAIL_WHY = {
  moved: () => 'the branch moved while I worked',
  commits: (x) => x || 'the run did not leave exactly one merge commit',
  markers: (x) => x || 'conflict markers are left in the files',
  unrelated: (x) => x || 'the merge changed files that have nothing to do with the conflicts',
  'setup-failed': (x) => x || 'the setup of the tests failed',
  'tests-failed': (x) => x || 'the tests failed',
  'tests-timeout': (x) => x || 'the tests ran out of time',
  'push-unknown': (x) => `I can't tell whether the merge was pushed: ${x || 'I could not read the branch'}`,
  'file-kind': (x) => x || 'a conflicted file changed its kind',
  'rule-off': () => 'the rule or its option to fix conflicts is off',
  'not-allowed': () => 'the person who asked has no write access any more',
  interrupted: () => 'Worca stopped before it finished; nothing was pushed',
  'workflow-files': () => 'files under `.github/` are in conflict',
  binary: (x) => x || 'files in conflict are not text files',
  'marker-size': (x) => x || 'the attribute `conflict-marker-size` is set for files in conflict',
  'push-refused': (x) => x || 'the push was refused',
  'run-failed': (x) => x || 'the run did not finish',
  'cost-cap': (x) => x || 'the run reached its cost cap',
  'fetch-failed': (x) => x || 'I could not read the branches',
  'start-refused': (x) => x || 'the run could not start',
  closed: () => 'the pull request is not open any more',
  'pr-unread': () => 'I could not read the pull request',
  'permission-unread': () => 'I could not read the permissions of the person who asked',
  'branch-names': () => 'the branch names are not usable',
  'no-tests': () => 'the rule names no tests file any more',
  'bad-tests': (x) => x || 'the tests file is not valid',
  'git-failed': (x) => x || 'git failed',
  'not-verified': (x) => x || 'the commit is not a merge of the head and the base',
  'remote-unread': (x) => x || 'I could not read the branch on the remote',
  'push-failed': (x) => (x ? `the push failed: ${x}` : 'the push failed'),
};
export const failText = (reason, extra) => (FAIL_WHY[reason] || ((x) => x || 'something went wrong'))(extra ? cleanText(String(extra)).slice(0, 600) : '');

export const listFiles = (files) => files.slice(0, 10).map((f) => `\`${f}\``).join(', ');

function result(part, status, reason, facts = {}, { detail = null, ctx = {}, prefer = 'refusal' } = {}) {
  let message;
  if (status === 'yes') message = facts.message || 'ok';
  else if (prefer === 'refusal' && REFUSALS[reason]) message = refusalText(reason, ctx);
  else message = failText(reason, detail);
  const { message: _drop, ...rest } = facts;
  return { part, status, reason, message, ...(detail ? { detail } : {}), ...rest };
}

export function limitReason(counts, limits = RESOLVE_LIMITS) {
  if (!counts) return null;
  if (counts.attemptsOnPr >= limits.attemptsPerPr) return 'attempts';
  if (counts.today >= limits.perDay) return 'daily-cap';
  if (counts.running >= 1) return 'busy';
  if (counts.budgetReached) return 'monthly-budget';
  return null;
}

const prFacts = (pr) => ({
  number: pr.number ?? null, state: pr.state, merged: Boolean(pr.merged || pr.merged_at), title: pr.title || '', url: pr.html_url || null,
  head: { sha: pr.head?.sha || null, ref: pr.head?.ref || null, repo: pr.head?.repo?.full_name || null },
  base: { ref: pr.base?.ref || null, repo: pr.base?.repo?.full_name || null },
  fork: pr.head?.repo?.full_name !== pr.base?.repo?.full_name, mergeable: mergeableOf(pr),
});

export async function conflictCheck({ host, repo, number, login, counts = null, limits = RESOLVE_LIMITS, projectDir = null }) {
  const part = 'check';
  if (forgeOfRepo(repo) !== 'github') return result(part, 'refused', 'not-github');
  if (!String(login || '').trim()) return result(part, 'refused', 'not-allowed');
  let perm;
  try { perm = await host.permission({ projectDir, repo, login }); } catch { perm = null; }
  if (!perm?.ok) return result(part, 'unknown', 'permission-unread');
  const role = String(perm.role || '').toLowerCase();
  if (!WRITE_ROLES.includes(role)) return result(part, 'refused', 'not-allowed', { permission: { login, role } });
  let got;
  try { got = await host.getPr({ projectDir, repo, number }); } catch { got = null; }
  if (!got?.ok || !got.pr) return result(part, 'unknown', 'pr-unread', { permission: { login, role } });
  const pr = prFacts(got.pr);
  const facts = { pr, permission: { login, role } };
  const base = pr.base.ref;
  if (pr.state !== 'open') return result(part, 'refused', pr.merged ? 'merged' : 'closed', facts);
  if (pr.fork) return result(part, 'refused', 'fork', facts);
  const limited = limitReason(counts, limits);
  if (limited) return result(part, 'refused', limited, facts);
  if (pr.mergeable === 'MERGEABLE') return result(part, 'refused', 'no-conflict', facts, { ctx: { base } });
  if (!isSafeBranchName(base) || !isSafeBranchName(pr.head.ref) || !pr.head.sha) return result(part, 'refused', 'branch-names', facts);
  return result(part, 'yes', null, { ...facts, message: 'the conflicts can be fixed' });
}

const KEPT_GIT_KEYS = new Set(['GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_SSH_VARIANT']);
const HOST_CONFIG_KEYS = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM'];
const cleanGitEnv = (env) => Object.fromEntries(Object.entries(env || {}).filter(([k]) => !k.startsWith('GIT_') || KEPT_GIT_KEYS.has(k)));
const hostConfigEnv = (env) => Object.fromEntries(HOST_CONFIG_KEYS.filter((k) => env?.[k] !== undefined).map((k) => [k, env[k]]));
const FRESH_ENV = Object.freeze({ GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull, GIT_NO_REPLACE_OBJECTS: '1', GIT_ATTR_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' });

const { GIT_CONFIG_NOSYSTEM: _noSystem, GIT_CONFIG_GLOBAL: _noGlobal, ...NETWORK_ENV } = FRESH_ENV;

export const conflictGit = (args, { cwd, env = {}, timeout = RESOLVE_LIMITS.gitMs, network = false } = {}) => runGit(cwd, [...hookFreeArgs(), ...args],
  { hooks: false, guard: true, timeout, fullEnv: { ...cleanGitEnv(process.env), ...(network ? hostConfigEnv(process.env) : {}), ...env, ...(network ? NETWORK_ENV : FRESH_ENV) } });

const firstError = (r, fallback) => scrubGitText(String(r?.stderr || '').trim() || fallback, 300).slice(0, 300);
const quietRemove = (dir) => rm(dir, { recursive: true, force: true }).catch(() => {});

export async function credEnv(role, url) {
  const base = cleanGitEnv(process.env);
  if (!parseRemoteUrl(url)) return { env: base, error: null };
  if (role === 'read') return gitEnvFor('read', url, { readAsPerson: true, base });
  return hostLookupNeeded({ push: true }) ? gitEnvFor('write', url, { base }) : githubOnlyEnv('write', { repo: null });
}

export async function remoteAddress({ dir, remote = 'origin', git = conflictGit } = {}) {
  const info = await remoteInfo(dir, remote);
  if (!info.ok) return { ok: false, error: 'I could not read the remote\'s address' };
  const pushed = await git(['remote', 'get-url', '--push', remote], { cwd: dir });
  const pushUrl = pushed.ok ? String(pushed.stdout || '').trim().split(/\r?\n/)[0] : '';
  return { ok: true, fetchUrl: info.url, pushUrl: pushUrl || info.url };
}

export async function makeFreshRepo({ sources = [], git = conflictGit, root = tmpdir() } = {}) {
  const dir = await mkdtemp(join(root, 'worca-fix-repo-'));
  const bad = async (error) => { await quietRemove(dir); return { ok: false, error }; };
  const init = await git(['init', '--bare', '--quiet', '--template=', '.'], { cwd: dir });
  if (!init.ok) return bad(firstError(init, 'git init failed'));
  for (const [key, value] of [['core.hooksPath', devNull], ['core.attributesFile', devNull], ['core.sparseCheckout', 'false'], ['core.useReplaceRefs', 'false'], ['core.fsmonitor', 'false']]) {
    const set = await git(['config', key, value], { cwd: dir });
    if (!set.ok) return bad(firstError(set, 'git config failed'));
  }
  for (const source of sources) {
    if (!source.shas.length || !source.from || String(source.from).startsWith('-')) return bad('a source for the new repository is not usable');
    const fetched = await git(['fetch', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', source.from, ...source.shas.map((sha) => `${sha}:refs/worca/${sha}`)],
      { cwd: dir, env: source.env || {}, timeout: RESOLVE_LIMITS.fetchMs, network: true });
    if (!fetched.ok) return bad(firstError(fetched, 'git fetch failed'));
  }
  for (const sha of sources.flatMap((x) => x.shas)) {
    const there = await git(['cat-file', '-e', `${sha}^{commit}`], { cwd: dir });
    if (!there.ok) return bad(`the commit ${sha.slice(0, 7)} did not arrive`);
  }
  return { ok: true, dir };
}

export async function remoteHead({ dir, url, env = {}, ref, git = conflictGit } = {}) {
  const r = await git(['ls-remote', url, ref], { cwd: dir, env, timeout: RESOLVE_LIMITS.fetchMs, network: true });
  if (!r.ok) return { ok: false, error: firstError(r, 'git ls-remote failed') };
  const line = String(r.stdout || '').split(/\r?\n/).find((l) => l.endsWith(`\t${ref}`));
  return { ok: true, sha: line ? line.split('\t')[0] : null };
}

export async function pushTo({ dir, url, env = {}, sha, branch, git = conflictGit } = {}) {
  if (!SHA_RE.test(String(sha || '')) || !isSafeBranchName(branch) || !url || String(url).startsWith('-')) return { ok: false, stderr: 'a commit, a branch and an address are required' };
  const r = await git(['push', '--no-follow-tags', url, `${sha}:refs/heads/${branch}`], { cwd: dir, env, timeout: RESOLVE_LIMITS.fetchMs, network: true });
  return { ok: r.ok, stderr: scrubGitText(r.stderr || '', 300) };
}

const minutesText = (ms) => { const n = Math.max(1, Math.round(ms / 60_000)); return `${n} minute${n === 1 ? '' : 's'}`; };
const lines = (text) => String(text || '').split(/\r?\n/).filter(Boolean);

export async function conflictedFiles(dir, headSha, baseSha, git = conflictGit) {
  const r = await git(['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', headSha, baseSha], { cwd: dir });
  const parts = String(r.stdout || '').split('\0');
  const tree = parts[0]?.trim();
  if ((!r.ok && r.code !== 1) || !/^[0-9a-f]{40,64}$/i.test(tree || '')) return { ok: false, error: String(r.stderr || '').trim().slice(0, 300) || 'git merge-tree failed' };
  const conflicted = [];
  for (const name of parts.slice(1)) { if (!name) break; conflicted.push(name); }
  return { ok: true, tree, conflicted };
}

const PLAIN_MODES = new Set(['100644', '100755']);
const MAX_BLOB = 8 * 1024 * 1024;
const hasMarkers = (text) => /^(?:<{7,}|\|{7,}|>{7,})(?: |\r?$)/m.test(text);

async function entryOf(git, dir, rev, path) {
  const r = await git(['ls-tree', '-z', rev, '--', path], { cwd: dir });
  if (!r.ok) return { error: String(r.stderr || '').trim().slice(0, 300) || 'git ls-tree failed' };
  const m = /^(\d+) (\w+) ([0-9a-f]+)\t/.exec(String(r.stdout || ''));
  return m ? { mode: m[1], sha: m[3] } : { missing: true };
}

async function notPlainText(git, dir, rev, path) {
  const e = await entryOf(git, dir, rev, path);
  if (e.missing) return false;
  if (e.error) return true;
  if (!PLAIN_MODES.has(e.mode)) return true;
  const size = await git(['cat-file', '-s', e.sha], { cwd: dir });
  if (!size.ok || Number(String(size.stdout).trim()) > MAX_BLOB) return true;
  const blob = await git(['cat-file', 'blob', e.sha], { cwd: dir });
  return !blob.ok || String(blob.stdout).slice(0, 8000).includes('\0');
}

async function markerSized(git, dir, conflicted, revs) {
  if (!conflicted.length) return { files: [] };
  const folder = await mkdtemp(join(tmpdir(), 'worca-fix-attr-'));
  try {
    const env = { GIT_INDEX_FILE: join(folder, 'index') };
    const hit = new Set();
    for (const rev of revs) {
      const read = await git(['read-tree', rev], { cwd: dir, env });
      if (!read.ok) return { error: firstError(read, 'git read-tree failed') };
      const attr = await git(['-c', `core.attributesFile=${devNull}`, 'check-attr', '--cached', '-z', 'conflict-marker-size', '--', ...conflicted], { cwd: dir, env });
      if (!attr.ok) return { error: firstError(attr, 'git check-attr failed') };
      const toks = String(attr.stdout || '').split('\0');
      for (let i = 0; i + 2 < toks.length; i += 3) if (toks[i + 2] !== 'unspecified') hit.add(toks[i]);
    }
    return { files: conflicted.filter((p) => hit.has(p)) };
  } finally { await quietRemove(folder); }
}

async function unfit(git, dir, conflicted, revs, attrRevs = revs) {
  const workflow = conflicted.filter((p) => p.startsWith('.github/'));
  if (workflow.length) return { reason: 'workflow-files', files: workflow };
  const binary = [];
  for (const p of conflicted) {
    for (const rev of revs) if (await notPlainText(git, dir, rev, p)) { binary.push(p); break; }
  }
  if (binary.length) return { reason: 'binary', files: binary };
  const sized = await markerSized(git, dir, conflicted, attrRevs);
  if (sized.error) return { error: sized.error };
  return sized.files.length ? { reason: 'marker-size', files: sized.files } : null;
}

const FIX_KEYS = ['version', 'setup', 'test', 'timeoutMs'];

export function validateFixConfig(obj) {
  const errors = [];
  const err = (m) => errors.push(`fix.json: ${m}`);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, errors: ['fix.json: must be an object'] };
  for (const k of Object.keys(obj)) if (!FIX_KEYS.includes(k)) err(`unknown key "${k}"`);
  if (obj.version !== 1) err('"version" must be 1');
  if (typeof obj.test !== 'string' || !obj.test.trim()) err('"test" must be a non-empty string');
  else if (obj.test.length > 2000) err('"test" must be at most 2000 characters');
  if (obj.setup !== undefined && (typeof obj.setup !== 'string' || obj.setup.length > 2000)) err('"setup" must be a string of at most 2000 characters');
  if (obj.timeoutMs !== undefined && (!Number.isInteger(obj.timeoutMs) || obj.timeoutMs < 1000 || obj.timeoutMs > 7_200_000)) err('"timeoutMs" must be a whole number from 1000 to 7200000');
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { version: 1, setup: obj.setup ?? '', test: obj.test, timeoutMs: obj.timeoutMs ?? 1_800_000 } };
}

export async function readFixConfig({ dir, baseSha, path, git = conflictGit }) {
  const part = 'tests';
  const ctx = { path: path || '', base: String(baseSha || '').slice(0, 7) };
  if (!path) return result(part, 'refused', 'no-tests', {}, { ctx });
  const bad = (error) => result(part, 'refused', 'bad-tests', {}, { ctx: { ...ctx, error }, detail: error });
  const pathError = repoFileError(path);
  if (pathError) return bad(`the path ${pathError}`);
  const e = await entryOf(git, dir, baseSha, path);
  if (e.error) return result(part, 'unknown', 'git-failed', {}, { detail: e.error, prefer: 'fail' });
  if (e.missing) return result(part, 'refused', 'no-tests', {}, { ctx });
  if (!PLAIN_MODES.has(e.mode)) return bad('it is not a regular file');
  const size = await git(['cat-file', '-s', e.sha], { cwd: dir });
  if (!size.ok) return result(part, 'unknown', 'git-failed', {}, { detail: size.stderr, prefer: 'fail' });
  if (Number(String(size.stdout).trim()) > 64 * 1024) return bad('it is larger than 64 KiB');
  const blob = await git(['cat-file', 'blob', e.sha], { cwd: dir });
  if (!blob.ok) return result(part, 'unknown', 'git-failed', {}, { detail: blob.stderr, prefer: 'fail' });
  let parsed;
  try { parsed = JSON.parse(String(blob.stdout)); } catch (err) { return bad(`fix.json: ${err.message}`); }
  const v = validateFixConfig(parsed);
  if (!v.ok) return bad(v.errors[0]);
  return result(part, 'yes', null, { message: 'the tests are named', config: v.value, path });
}

export function fixTestEnv({ home, tmp, base = process.env }) {
  return { PATH: base.PATH, LANG: base.LANG || 'C.UTF-8', CI: 'true', HOME: home, TMPDIR: tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
}

const STOP_GRACE_MS = 6000;
const LEFT_OPEN_MS = 500;

function insideHome() {
  let home;
  try { home = worcaHome(); } catch { return false; }
  const rel = relative(home, tmpdir());
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

async function runTests({ dir, commit, tests, runShell, git, fail, broken }) {
  if (insideHome()) return { stop: broken('the temporary folder is inside Worca\'s home') };
  const folders = [];
  const children = [];
  const recorder = (...args) => {
    const child = spawn(...args);
    children.push(child);
    let timer = null;
    child.once('exit', () => {
      timer = setTimeout(() => { killTree(child); child.stdout?.destroy(); child.stderr?.destroy(); }, LEFT_OPEN_MS);
    });
    child.once('close', () => clearTimeout(timer));
    return child;
  };
  const endChildren = () => { for (const child of children) killTree(child); };
  try {
    const clone = await mkdtemp(join(tmpdir(), 'worca-fix-tests-')); folders.push(clone);
    const init = await git(['init', '--quiet', '--template=', '.'], { cwd: clone });
    if (!init.ok) return { stop: broken(firstError(init, 'git init failed')) };
    const got = await git(['fetch', '--no-tags', '--no-write-fetch-head', dir, `${commit}:refs/worca/tests`], { cwd: clone, timeout: RESOLVE_LIMITS.fetchMs });
    if (!got.ok) return { stop: broken(firstError(got, 'git fetch failed')) };
    const out = await git(['checkout', '--quiet', '--detach', commit], { cwd: clone });
    if (!out.ok) return { stop: broken(firstError(out, 'git checkout failed')) };
    const home = await mkdtemp(join(tmpdir(), 'worca-fix-home-')); folders.push(home);
    const tmp = await mkdtemp(join(tmpdir(), 'worca-fix-tmp-')); folders.push(tmp);
    const env = fixTestEnv({ home, tmp });
    const t0 = Date.now();
    for (const [kind, command] of [['setup', tests.setup], ['test', tests.test]]) {
      if (!command) continue;
      const left = tests.timeoutMs - (Date.now() - t0);
      let r = { ok: false, timedOut: true, exitCode: null };
      if (left > 0) {
        let timer;
        const deadline = new Promise((done) => { timer = setTimeout(() => done({ ok: false, timedOut: true, exitCode: null }), left + STOP_GRACE_MS); });
        try { r = await Promise.race([runShell({ command, cwd: clone, env, timeoutMs: left, spawnImpl: recorder }), deadline]); } finally { clearTimeout(timer); }
      }
      endChildren();
      if (r.ok) continue;
      const name = kind === 'setup' ? 'setup-failed' : 'tests-failed';
      if (r.timedOut) return { stop: fail('tests-timeout', `\`${command}\` ran out of time after ${minutesText(tests.timeoutMs)}`) };
      return { stop: fail(name, `\`${command}\` exited ${r.exitCode ?? 'without a code'}${r.tail ? `: ${String(r.tail).split(/\r?\n/).slice(-3).join(' | ').slice(0, 300)}` : ''}`) };
    }
    return { ms: Date.now() - t0 };
  } finally {
    endChildren();
    for (const d of folders) await quietRemove(d);
  }
}

const privateRefs = (id) => [`refs/worca-resolve/${id}/head`, `refs/worca-resolve/${id}/base`];
export const resolveBranchOf = (id) => `worca-resolve/${id}`;
const revOf = async (git, dir, rev) => {
  const r = await git(['rev-parse', '--verify', `${rev}^{commit}`], { cwd: dir });
  return r.ok ? String(r.stdout || '').trim() : null;
};

export async function dropResolveRefs(dir, id, git = conflictGit) {
  for (const ref of privateRefs(id)) { try { await git(['update-ref', '-d', ref], { cwd: dir }); } catch {} }
}

export async function conflictPrepare({ dir, remote = 'origin', number, base, headSha, id, into = null, git = conflictGit, fetchRefs = defaultFetchRefs }) {
  const part = 'prepare';
  if (!ID_RE.test(String(id || '')) || !isSafeBranchName(base) || !SHA_RE.test(String(headSha || '')) || !Number.isInteger(Number(number))) {
    return result(part, 'refused', 'branch-names');
  }
  const [headRef, baseRef] = privateRefs(id);
  const branch = resolveBranchOf(id);
  let madeBranch = false;
  const undo = async () => {
    await dropResolveRefs(dir, id, git);
    if (madeBranch) { try { await git(['branch', '-D', branch], { cwd: dir }); } catch {} }
  };
  const stop = async (status, reason, facts, o) => { await undo(); return result(part, status, reason, facts, o); };
  const f = await fetchRefs(dir, { remote, refspecs: [`+refs/pull/${Number(number)}/head:${headRef}`, `+refs/heads/${base}:${baseRef}`] });
  if (!f?.ok) return stop('unknown', 'fetch-failed', { stage: 'fetch' }, { detail: f?.error });
  const fetchedHead = await revOf(git, dir, headRef);
  const baseSha = await revOf(git, dir, baseRef);
  if (!fetchedHead || !baseSha) return stop('unknown', 'fetch-failed', { stage: 'fetch' }, { detail: 'the fetched branches are not there' });
  if (fetchedHead !== headSha) return stop('refused', 'moved', { headSha, baseSha });
  const merged = await conflictedFiles(dir, headSha, baseSha, git);
  if (!merged.ok) return stop('unknown', 'git-failed', { stage: 'merge-tree' }, { detail: merged.error });
  if (!merged.conflicted.length) return stop('refused', 'no-conflict', { headSha, baseSha }, { ctx: { base } });
  const unfitFiles = await unfit(git, dir, merged.conflicted, [headSha, baseSha]);
  if (unfitFiles?.error) return stop('unknown', 'git-failed', { stage: 'attributes' }, { detail: unfitFiles.error });
  if (unfitFiles) return stop('refused', unfitFiles.reason, { files: unfitFiles.files }, { ctx: { files: listFiles(unfitFiles.files) } });
  const made = await git(['branch', branch, headSha], { cwd: dir });
  if (!made.ok) return stop('unknown', 'git-failed', { stage: 'branch' }, { detail: made.stderr });
  madeBranch = true;
  let worktree = null;
  if (into) {
    const add = await guardedWorktreeAdd(dir, into, branch, { configArgs: hookFreeArgs(), env: { ...cleanGitEnv(process.env), ...FRESH_ENV } });
    if (!add.ok) return stop('unknown', 'git-failed', { stage: 'worktree' }, { detail: String(add.stderr || '').trim().slice(0, 300) });
    worktree = into;
    const started = await startConflictMerge(into, { feature: branch, baseSha, baseRef: base });
    if (!started?.ok) {
      await git(['worktree', 'remove', '--force', into], { cwd: dir });
      return stop('unknown', 'git-failed', { stage: 'merge' }, { detail: started?.error });
    }
  }
  return result(part, 'yes', null, { message: 'the branch is ready', id, branch, refs: { head: headRef, base: baseRef }, headSha, baseSha, conflicted: merged.conflicted, worktree });
}

export async function conflictVerify({ dir, headSha, baseSha, commit, prHead, git = conflictGit, tests = null, runShell = runShellStep }) {
  const part = 'verify';
  const fail = (reason, detail, facts) => result(part, 'refused', reason, facts, { detail, prefer: 'fail' });
  const broken = (detail) => result(part, 'unknown', 'git-failed', {}, { detail, prefer: 'fail' });
  const out = async (args) => { const r = await git(args, { cwd: dir }); return r.ok ? String(r.stdout || '').trim() : null; };
  if (!SHA_RE.test(String(headSha || '')) || !SHA_RE.test(String(baseSha || ''))) return broken('the head and the base must be full commit ids');
  const newSha = await revOf(git, dir, commit);
  if (!newSha) return broken(`the commit ${String(commit).slice(0, 40)} is not there`);
  if (prHead !== headSha) return fail('moved', null);
  const count = await out(['rev-list', '--count', '--first-parent', `${headSha}..${newSha}`]);
  const parents = (await out(['rev-list', '--parents', '-n1', newSha]) || '').split(/\s+/).slice(1);
  if (count !== '1') return fail('commits', `the run made ${count ?? 'an unknown number of'} commits instead of one merge`);
  if (parents.length !== 2 || parents[0] !== headSha || parents[1] !== baseSha) return fail('commits', 'the commit is not a merge of the head and the base');
  const anc = await git(['merge-base', '--is-ancestor', baseSha, newSha], { cwd: dir });
  if (!anc.ok && anc.code !== 1) return broken(String(anc.stderr || '').trim().slice(0, 300) || `git exited ${anc.code}`);
  if (!anc.ok) return fail('markers', 'the merge does not contain the base');
  const plain = await conflictedFiles(dir, headSha, baseSha, git);
  if (!plain.ok) return fail('unrelated', plain.error);
  const unfitFiles = await unfit(git, dir, plain.conflicted, [headSha, baseSha], [headSha, baseSha, newSha]);
  if (unfitFiles?.error) return broken(unfitFiles.error);
  if (unfitFiles) {
    const detail = { binary: `${listFiles(unfitFiles.files)} are not text files`, 'marker-size': `the attribute \`conflict-marker-size\` is set for ${listFiles(unfitFiles.files)}` }[unfitFiles.reason] || null;
    return fail(unfitFiles.reason, detail, { files: unfitFiles.files });
  }
  const marked = [];
  const kinds = [];
  const gone = [];
  for (const p of plain.conflicted) {
    const e = await entryOf(git, dir, newSha, p);
    if (e.error) return broken(e.error);
    const sides = [await entryOf(git, dir, headSha, p), await entryOf(git, dir, baseSha, p)];
    if (sides.some((x) => x.error)) return broken(sides.find((x) => x.error).error);
    if (e.missing) { if (!sides.some((x) => x.missing)) gone.push(p); continue; }
    if (!PLAIN_MODES.has(e.mode) || !sides.some((x) => x.mode === e.mode)) { kinds.push(p); continue; }
    const blob = await git(['cat-file', 'blob', e.sha], { cwd: dir });
    if (!blob.ok) return broken(String(blob.stderr || '').trim().slice(0, 300) || 'git cat-file failed');
    if (hasMarkers(String(blob.stdout))) marked.push(p);
  }
  if (kinds.length) return fail('file-kind', `${listFiles(kinds)} must stay regular files with the mode of the head or the base`, { files: kinds });
  if (gone.length) return fail('file-kind', `${listFiles(gone)} ${gone.length === 1 ? 'is' : 'are'} missing in the merge, but the head and the base both have ${gone.length === 1 ? 'it' : 'them'}`, { files: gone });
  if (marked.length) return fail('markers', `conflict markers are left in ${listFiles(marked)}`);
  const diff = await git(['diff-tree', '-r', '-z', '--raw', '--no-renames', '--ignore-submodules=none', plain.tree, newSha], { cwd: dir });
  if (!diff.ok) return broken(String(diff.stderr || '').trim().slice(0, 300) || `git exited ${diff.code}`);
  const allow = new Set(plain.conflicted);
  const toks = String(diff.stdout || '').split('\0');
  const extra = [];
  for (let i = 0; i + 1 < toks.length; i += 2) if (toks[i].startsWith(':') && !allow.has(toks[i + 1])) extra.push(toks[i + 1]);
  if (extra.length) return fail('unrelated', `the merge changed files that have nothing to do with the conflicts: ${listFiles(extra)}`);
  let ran = null;
  if (tests) {
    const r = await runTests({ dir, commit: newSha, tests, runShell, git, fail, broken });
    if (r.stop) return r.stop;
    ran = { setup: tests.setup, test: tests.test, ms: r.ms };
  }
  const tree = await out(['rev-parse', `${newSha}^{tree}`]);
  const changed = String(await out(['diff', '-z', '--name-only', '--no-ext-diff', '--no-textconv', headSha, newSha]) ?? '').split('\0').filter(Boolean);
  return result(part, 'yes', null, { message: `the merge ${newSha.slice(0, 7)} is clean`, commit: newSha, tree, conflicted: plain.conflicted, changed, tests: ran });
}

export async function conflictPush({ dir, url, env = {}, branch, headSha, baseSha, commit, git = conflictGit, remoteHead: readHead = remoteHead, pushTo: push = pushTo }) {
  const part = 'push';
  const stop = (status, reason, detail = null, facts = {}) => result(part, status, reason, facts, { detail, prefer: 'fail' });
  if (!url || !isSafeBranchName(branch) || !SHA_RE.test(String(headSha || '')) || !SHA_RE.test(String(baseSha || '')) || !SHA_RE.test(String(commit || ''))) {
    return stop('unknown', 'git-failed', 'the address, the branch and the commits must be valid');
  }
  const ref = `refs/heads/${branch}`;
  const there = await readHead({ dir, url, env, ref, git });
  if (!there?.ok) return stop('unknown', 'remote-unread', there?.error);
  if (there.sha !== headSha) return stop('refused', 'moved');
  const verified = await conflictVerify({ dir, headSha, baseSha, commit, prHead: there.sha, git });
  if (verified.status !== 'yes') return stop('refused', verified.status === 'unknown' ? 'not-verified' : verified.reason, verified.detail);
  const pushed = await push({ dir, url, env, sha: verified.commit, branch, git });
  if (!pushed?.ok) {
    const why = String(pushed?.stderr || '').trim().slice(0, 300);
    return /non-fast-forward|fetch first|stale info|\[rejected\]/i.test(why) ? stop('refused', 'moved') : stop('unknown', 'push-failed', why);
  }
  const now = await readHead({ dir, url, env, ref, git });
  return result(part, 'yes', null, { message: 'pushed', commit: verified.commit, branch, from: headSha, after: now?.ok ? now.sha : null });
}

export async function conflictPushed({ dir, url, env = {}, branch, number, commit, git = conflictGit, remoteHead: readHead = remoteHead }) {
  const places = [['branch', `refs/heads/${branch}`], ['pull', `refs/pull/${Number(number)}/head`]];
  let unread = null;
  const tips = [];
  for (const [where, ref] of places) {
    const r = await readHead({ dir, url, env, ref, git });
    if (!r?.ok) { unread = r?.error || 'the remote could not be read'; continue; }
    if (r.sha) tips.push({ where, sha: r.sha });
  }
  for (const tip of tips) {
    if (tip.sha === commit) return { status: 'yes', sha: tip.sha, where: tip.where };
    const got = await git(['fetch', '--no-tags', '--no-write-fetch-head', url, `${tip.sha}:refs/worca/tip-${tip.where}`], { cwd: dir, env, timeout: RESOLVE_LIMITS.fetchMs, network: true });
    if (!got.ok) { unread = firstError(got, 'git fetch failed'); continue; }
    const inside = await git(['merge-base', '--is-ancestor', commit, tip.sha], { cwd: dir });
    if (inside.ok) return { status: 'yes', sha: tip.sha, where: tip.where };
    const known = await git(['cat-file', '-e', `${commit}^{commit}`], { cwd: dir });
    if (inside.code !== 1 && known.ok) unread = firstError(inside, 'git merge-base failed');
  }
  return unread ? { status: 'unknown', detail: unread } : { status: 'refused' };
}

export async function conflictPushFrom({ dir, remote = 'origin', branch, headSha, baseSha, commit, git = conflictGit }) {
  const stop = (status, reason, detail) => result('push', status, reason, {}, { detail, prefer: 'fail' });
  if (!SHA_RE.test(String(headSha || '')) || !SHA_RE.test(String(baseSha || '')) || !SHA_RE.test(String(commit || ''))) return stop('unknown', 'git-failed', 'the branch and the commits must be valid');
  const address = await remoteAddress({ dir, remote, git });
  if (!address.ok) return stop('unknown', 'remote-unread', address.error);
  const read = await credEnv('read', address.fetchUrl);
  if (read.error) return stop('unknown', 'fetch-failed', read.error);
  const fresh = await makeFreshRepo({ git, sources: [{ from: address.fetchUrl, env: read.env, shas: [headSha, baseSha] }, { from: dir, shas: [commit] }] });
  if (!fresh.ok) return stop('unknown', 'fetch-failed', fresh.error);
  try {
    const write = await credEnv('write', address.pushUrl);
    if (write.error) return stop('unknown', 'push-failed', write.error);
    return await conflictPush({ dir: fresh.dir, url: address.pushUrl, env: write.env, branch, headSha, baseSha, commit, git });
  } finally { await quietRemove(fresh.dir); }
}
