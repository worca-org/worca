import { devNull } from 'node:os';
import { forgeOfRepo } from './automations.mjs';
import { cleanText } from './pr-post.mjs';
import { runGit } from './git-run.mjs';
import { fetchRefs as defaultFetchRefs, remoteBranchSha as defaultRemoteBranchSha, pushCommitTo as defaultPushCommitTo, hookFreeArgs, startConflictMerge } from './git-sync.mjs';
import { isSafeBranchName } from '../shared/branch-name.mjs';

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
};
export const refusalText = (reason, ctx = {}) => (REFUSALS[reason] || (() => 'I can\'t fix the conflicts right now.'))(ctx);

const FAIL_WHY = {
  moved: () => 'the branch moved while I worked',
  commits: (x) => x || 'the run did not leave exactly one merge commit',
  markers: (x) => x || 'conflict markers are left in the files',
  unrelated: (x) => x || 'the merge changed files that have nothing to do with the conflicts',
  tests: (x) => x || 'the run did not say which tests ran',
  'push-refused': (x) => x || 'the push was refused',
  'run-failed': (x) => x || 'the run did not finish',
  'cost-cap': (x) => x || 'the run reached its cost cap',
  'fetch-failed': (x) => x || 'I could not read the branches',
  'start-refused': (x) => x || 'the run could not start',
  closed: () => 'the pull request is not open any more',
  'pr-unread': () => 'I could not read the pull request',
  'permission-unread': () => 'I could not read the permissions of the person who asked',
  'branch-names': () => 'the branch names are not usable',
  'git-failed': (x) => x || 'git failed',
  'not-verified': (x) => x || 'the commit is not a merge of the head and the base',
  'remote-unread': (x) => x || 'I could not read the branch on the remote',
  'push-failed': (x) => x || 'the push failed',
};
export const failText = (reason, extra) => (FAIL_WHY[reason] || ((x) => x || 'something went wrong'))(extra ? cleanText(String(extra)).slice(0, 600) : '');

const listFiles = (files) => files.slice(0, 10).map((f) => `\`${f}\``).join(', ');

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

const lines = (text) => String(text || '').split(/\r?\n/).filter(Boolean);

export async function conflictedFiles(dir, headSha, baseSha, git = conflictGit) {
  const r = await git(['merge-tree', '--write-tree', '--name-only', '--no-messages', headSha, baseSha], { cwd: dir });
  const rows = String(r.stdout || '').split(/\r?\n/);
  const tree = rows[0]?.trim();
  if ((!r.ok && r.code !== 1) || !/^[0-9a-f]{40,64}$/i.test(tree || '')) return { ok: false, error: String(r.stderr || '').trim().slice(0, 300) || 'git merge-tree failed' };
  const conflicted = [];
  for (const l of rows.slice(1)) { if (!l.trim()) break; conflicted.push(l.trim()); }
  return { ok: true, tree, conflicted };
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

export async function conflictVerify({ dir, headSha, baseSha, commit, prHead, git = conflictGit }) {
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
  const check = await git(['diff', '--check', '--no-ext-diff', '--no-textconv', headSha, newSha], { cwd: dir });
  if (!check.ok && check.code !== 2) return broken(String(check.stderr || '').trim().slice(0, 300) || `git exited ${check.code}`);
  const markers = lines(check.stdout).filter((l) => /: leftover conflict marker$/.test(l)).map((l) => l.replace(/: leftover conflict marker$/, '').replace(/:\d+$/, ''));
  if (markers.length) return fail('markers', `conflict markers are left in ${listFiles([...new Set(markers)])}`);
  const plain = await conflictedFiles(dir, headSha, baseSha, git);
  if (!plain.ok) return fail('unrelated', plain.error);
  const names = (a, b) => out(['diff', '--name-only', '--no-ext-diff', '--no-textconv', a, b]);
  const touched = await names(headSha, plain.tree);
  const allow = new Set([...plain.conflicted, ...lines(touched)]);
  const extra = lines(await names(plain.tree, newSha)).filter((f) => !allow.has(f));
  if (extra.length) return fail('unrelated', `the merge changed files that have nothing to do with the conflicts: ${listFiles(extra)}`);
  const tree = await out(['rev-parse', `${newSha}^{tree}`]);
  const changed = lines(await names(headSha, newSha));
  return result(part, 'yes', null, { message: 'the merge is clean', commit: newSha, tree, conflicted: plain.conflicted, changed });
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
  return result(part, 'yes', null, { message: 'pushed', commit, branch, from: headSha });
}
