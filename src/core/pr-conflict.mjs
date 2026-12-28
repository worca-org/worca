import { devNull, tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { forgeOfRepo } from './automations.mjs';
import { cleanText } from './pr-post.mjs';
import { runGit } from './git-run.mjs';
import { fetchRefs as defaultFetchRefs, remoteBranchSha as defaultRemoteBranchSha, pushCommitTo as defaultPushCommitTo, hookFreeArgs, startConflictMerge } from './git-sync.mjs';
import { isSafeBranchName } from '../shared/branch-name.mjs';
import { repoFileError } from '../shared/repo-file.mjs';
import { runShellStep } from './workflow-tests/shell-step.mjs';

export const RESOLVE_LIMITS = Object.freeze({ attemptsPerPr: 2, perDay: 10, capUsd: 5, lineChars: 300, files: 50, staleMs: 10 * 60_000, pausedMs: 60 * 60_000, gitMs: 120_000 });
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
  'push-unknown': () => 'I can\'t tell whether the merge was pushed: Worca stopped and could not read the branch',
  interrupted: () => 'Worca stopped before it finished; nothing was pushed',
  'workflow-files': () => 'files under `.github/` are in conflict',
  binary: (x) => x || 'files in conflict are not text files',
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
  'push-failed': (x) => x || 'the push failed',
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

export const conflictGit = (args, { cwd, env = {}, timeout = RESOLVE_LIMITS.gitMs } = {}) => runGit(cwd, [...hookFreeArgs(), ...args],
  { hooks: false, guard: true, timeout, env: { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', ...env } });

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
const MARKER_RE = /^(?:<{7,}|\|{7,}|={7,}|>{7,})(?: |\r?$)/m;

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

async function unfit(git, dir, conflicted, revs) {
  const workflow = conflicted.filter((p) => p.startsWith('.github/'));
  if (workflow.length) return { reason: 'workflow-files', files: workflow };
  const binary = [];
  for (const p of conflicted) {
    for (const rev of revs) if (await notPlainText(git, dir, rev, p)) { binary.push(p); break; }
  }
  return binary.length ? { reason: 'binary', files: binary } : null;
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
  return { PATH: base.PATH, LANG: base.LANG || 'C.UTF-8', CI: 'true', HOME: home, TMPDIR: tmp };
}

async function runTests({ dir, commit, tests, testsInto, runShell, git, fail, broken }) {
  if (!testsInto || existsSync(testsInto)) return { stop: broken('the folder for the tests is not free') };
  const added = await git(['worktree', 'add', '--detach', testsInto, commit], { cwd: dir });
  if (!added.ok) return { stop: broken(String(added.stderr || '').trim().slice(0, 300) || 'git worktree add failed') };
  const homes = [];
  try {
    const home = await mkdtemp(join(tmpdir(), 'worca-fix-home-')); homes.push(home);
    const tmp = await mkdtemp(join(tmpdir(), 'worca-fix-tmp-')); homes.push(tmp);
    const env = fixTestEnv({ home, tmp });
    const t0 = Date.now();
    for (const [kind, command] of [['setup', tests.setup], ['test', tests.test]]) {
      if (!command) continue;
      const left = tests.timeoutMs - (Date.now() - t0);
      const r = left > 0 ? await runShell({ command, cwd: testsInto, env, timeoutMs: left }) : { ok: false, timedOut: true, exitCode: null };
      if (r.ok) continue;
      const name = kind === 'setup' ? 'setup-failed' : 'tests-failed';
      if (r.timedOut) return { stop: fail('tests-timeout', `\`${command}\` ran out of time after ${minutesText(tests.timeoutMs)}`) };
      return { stop: fail(name, `\`${command}\` exited ${r.exitCode ?? 'without a code'}${r.tail ? `: ${String(r.tail).split(/\r?\n/).slice(-3).join(' | ').slice(0, 300)}` : ''}`) };
    }
    return { ms: Date.now() - t0 };
  } finally {
    try { await git(['worktree', 'remove', '--force', testsInto], { cwd: dir }); } catch {}
    try { await rm(testsInto, { recursive: true, force: true }); } catch {}
    try { await git(['worktree', 'prune'], { cwd: dir }); } catch {}
    for (const d of homes) { try { await rm(d, { recursive: true, force: true }); } catch {} }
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
  if (unfitFiles) return stop('refused', unfitFiles.reason, { files: unfitFiles.files }, { ctx: { files: listFiles(unfitFiles.files) } });
  const made = await git(['branch', branch, headSha], { cwd: dir });
  if (!made.ok) return stop('unknown', 'git-failed', { stage: 'branch' }, { detail: made.stderr });
  madeBranch = true;
  let worktree = null;
  if (into) {
    const add = await git(['worktree', 'add', into, branch], { cwd: dir });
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

export async function conflictVerify({ dir, headSha, baseSha, commit, prHead, git = conflictGit, tests = null, testsInto = null, runShell = runShellStep }) {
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
  const unfitFiles = await unfit(git, dir, plain.conflicted, [headSha, baseSha]);
  if (unfitFiles) return fail(unfitFiles.reason, unfitFiles.reason === 'binary' ? `${listFiles(unfitFiles.files)} are not text files` : null, { files: unfitFiles.files });
  const marked = [];
  for (const p of plain.conflicted) {
    const e = await entryOf(git, dir, newSha, p);
    if (e.error) return broken(e.error);
    if (e.missing) continue;
    const blob = await git(['cat-file', 'blob', e.sha], { cwd: dir });
    if (!blob.ok) return broken(String(blob.stderr || '').trim().slice(0, 300) || 'git cat-file failed');
    if (MARKER_RE.test(String(blob.stdout))) marked.push(p);
  }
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
    const r = await runTests({ dir, commit: newSha, tests, testsInto, runShell, git, fail, broken });
    if (r.stop) return r.stop;
    ran = { setup: tests.setup, test: tests.test, ms: r.ms };
  }
  const tree = await out(['rev-parse', `${newSha}^{tree}`]);
  const changed = String(await out(['diff', '-z', '--name-only', '--no-ext-diff', '--no-textconv', headSha, newSha]) ?? '').split('\0').filter(Boolean);
  return result(part, 'yes', null, { message: 'the merge is clean', commit: newSha, tree, conflicted: plain.conflicted, changed, tests: ran });
}

export async function conflictPush({ dir, remote = 'origin', branch, headSha, baseSha, commit, git = conflictGit,
  remoteBranchSha = defaultRemoteBranchSha, pushCommitTo = defaultPushCommitTo }) {
  const part = 'push';
  const stop = (status, reason, detail = null, facts = {}) => result(part, status, reason, facts, { detail, prefer: 'fail' });
  if (!isSafeBranchName(branch) || !SHA_RE.test(String(headSha || '')) || !SHA_RE.test(String(baseSha || '')) || !SHA_RE.test(String(commit || ''))) {
    return stop('unknown', 'git-failed', 'the branch and the commits must be valid');
  }
  const there = await remoteBranchSha(dir, { remote, branch });
  if (!there?.ok) return stop('unknown', 'remote-unread', there?.error);
  if (there.sha !== headSha) return stop('refused', 'moved');
  const r = await git(['rev-list', '--parents', '-n1', commit], { cwd: dir });
  const parents = r.ok ? String(r.stdout || '').trim().split(/\s+/).slice(1) : [];
  if (parents.length !== 2 || parents[0] !== headSha || parents[1] !== baseSha) return stop('refused', 'not-verified');
  const pushed = await pushCommitTo(dir, { remote, sha: commit, branch });
  if (!pushed?.ok) {
    const why = String(pushed?.stderr || '').trim().slice(0, 300);
    return /non-fast-forward|fetch first|stale info|\[rejected\]/i.test(why) ? stop('refused', 'moved') : stop('unknown', 'push-failed', why);
  }
  const now = await remoteBranchSha(dir, { remote, branch });
  return result(part, 'yes', null, { message: 'pushed', commit, branch, from: headSha, after: now?.ok ? now.sha : null });
}
