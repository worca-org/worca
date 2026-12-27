import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, rm, realpath, readdir, rename, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { injectedRecordsOf, isFolderName, openCheckoutParent } from './mount-folder.mjs';
import { mayBeThere, openFolder, removeTreeEntry } from './real-folder.mjs';
import { forceStage, projectFileState, removableEntry } from './engines/project-files.mjs';
import { slugify } from '../shared/slug.mjs';
import { leftOutText, unreadableFile } from '../shared/error-text.mjs';
import { clearStaleGitLocks } from './git-lock.mjs';
import { readStagedChanges } from './commit-message.mjs';
import { runRootMode } from './settings.mjs';
import {
  readRunManifest, rmGuarded, rescueModifiedMounts, scanStrayEntries, copyRunManifestTo, liveRetainMembers,
  removeInjectedPaths, removeRunMcpConfig, removeRunScratch,
} from './run-manifest.mjs';
import { gitAvailable, gitMissingResult, notSeenBy, unseenIn } from './git-available.mjs';
import { canonicalProjectRoot } from './store.mjs';
import { branchHolder, branchTip, copyEnvOr, dropBranchSettings, forgetGoneWorktrees, forgetHalfMade, gitCommonDir, holderText, isGone, removingWorktreesIn, worktreePathForBranch } from './worktree-registry.mjs';
import { guardedWorktreeAdd } from './git-guard.mjs';
import { asGitWrites, realOnDisk } from './fs-scope.mjs';
import { mustAnswer, runGit } from './git-run.mjs';
import { RUN_ONLY, RUN_ONLY_EXCLUDE, isRunOnly, runOnlyBut } from './run-only-files.mjs';
import { stripHostCredentials } from './host-credentials.mjs';
import { abortError } from './async-util.mjs';
import { ENDED_SET } from '../shared/run-status.mjs';
import { sanitizeBranchName, branchWithSuffix } from '../shared/branch-name.mjs';
export { sanitizeBranchName, branchWithSuffix };

const WORKTREES_DIRNAME = join('.worca-cc', 'worktrees');
const BRANCH_PREFIX = 'worca-cc/';
const MAX_BRANCH_WORDS = 6;
const BRANCH_STOPWORDS = new Set([
  'a', 'an', 'the', 'to', 'of', 'for', 'and', 'or', 'in', 'on', 'into', 'with',
  'at', 'by', 'from', 'we', 'i', 'you', 'it', 'that', 'this', 'these', 'those',
  'lets', 'let', 'please', 'just', 'also', 'should', 'would', 'could', 'can',
  'will', 'want', 'wants', 'need', 'needs', 'make', 'build', 'create', 'some',
  'our', 'my',
]);

const SLOW_GIT_TIMEOUT_MS = 120_000;

export function worktreeAdd(projectDir, dir, commitish, { branch, detach = false, signal, env = null } = {}) {
  if (!gitAvailable()) return Promise.resolve(gitMissingResult());
  return guardedWorktreeAdd(projectDir, dir, commitish, {
    branch, detach, signal, timeout: SLOW_GIT_TIMEOUT_MS, ...(env ? { env } : {}),
    undo: ({ replaced }) => (replaced ? undoReplaced(projectDir, dir, env) : removeWorktree({ projectDir, worktreeDir: dir, force: true, gitEnv: env })),
  });
}

async function undoReplaced(projectDir, dir, gitEnv) {
  const parent = await openCheckoutParent(dir).catch(() => null);
  try {
    const at = parent?.at(basename(dir));
    if (at && (await lstat(at).catch(() => null))?.isSymbolicLink()) await unlink(at).catch(() => {});
  } finally { await parent?.close(); }
  await forgetHalfMade(projectDir, dir, { gitEnv });
}

async function git(cwd, args, { signal, timeout = 30_000, env, fullEnv = null, maxBytes = 0, hooks = false } = {}) {
  const base = !hooks ? fullEnv : fullEnv ? stripHostCredentials(fullEnv) : { ...stripHostCredentials(process.env), ...env };
  const r = await runGit(cwd, args, { signal, timeout, env, fullEnv: base, maxBytes, hooks });
  return r.timedOut ? { ...r, stderr: r.stderr ? `git timed out: ${r.stderr}` : 'git timed out' } : r;
}

function keywordSlug(text) {
  const line = firstLine(text);
  if (!line) return '';
  const words = slugify(line).split('-').filter(Boolean);
  if (!words.length) return '';
  const kept = words.filter((w) => !BRANCH_STOPWORDS.has(w));
  return (kept.length ? kept : words).slice(0, MAX_BRANCH_WORDS).join('-');
}

export function deriveBranchSlug({ prompt, title } = {}) {
  const fromTitle = title
    ? slugify(title).split('-').filter(Boolean).slice(0, MAX_BRANCH_WORDS).join('-')
    : '';
  return fromTitle || keywordSlug(prompt);
}

export function suggestBranchName({ prompt, title, pipelineId } = {}) {
  const shortId = String(pipelineId || '').slice(0, 8) || 'run';
  const core = deriveBranchSlug({ prompt, title }) || 'feature';
  return branchWithSuffix(`${BRANCH_PREFIX}${core}`, shortId);
}

export async function listLocalBranches(projectDir) {
  const r = mustAnswer(await git(projectDir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']), projectDir);
  if (!r.ok) return [];
  return r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

export async function currentBranch(projectDir, { timeout } = {}) {
  const r = await git(projectDir, ['rev-parse', '--abbrev-ref', 'HEAD'], { timeout });
  if (!r.ok) return null;
  const name = r.stdout.trim();
  return name && name !== 'HEAD' ? name : null;
}

export async function unbornBranch(projectDir) {
  if ((await git(projectDir, ['rev-parse', '--verify', '-q', 'HEAD'])).ok) return null;
  const r = await git(projectDir, ['symbolic-ref', '--short', '-q', 'HEAD']);
  const name = r.ok ? r.stdout.trim() : '';
  return name || null;
}

export async function defaultBranchRef(projectDir, { timeout } = {}) {
  try {
    if (!projectDir) return null;
    const o = { timeout };
    const oh = await git(projectDir, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], o);
    const m = oh.ok ? /^refs\/remotes\/origin\/(.+)$/.exec(oh.stdout.trim()) : null;
    if (m) {
      const b = m[1];
      if (await commitOf(projectDir, `refs/heads/${b}`, o)) return { branch: b, ref: `refs/heads/${b}` };
      if (await commitOf(projectDir, `refs/remotes/origin/${b}`, o)) return { branch: b, ref: `refs/remotes/origin/${b}` };
    }
    const cfg = await git(projectDir, ['config', '--get', 'init.defaultBranch'], o);
    const c = cfg.ok ? cfg.stdout.trim() : '';
    if (c && await commitOf(projectDir, `refs/heads/${c}`, o)) return { branch: c, ref: `refs/heads/${c}` };
    const cur = await currentBranch(projectDir, o);
    if (cur && await commitOf(projectDir, `refs/heads/${cur}`, o)) return { branch: cur, ref: `refs/heads/${cur}` };
    return null;
  } catch { return null; }
}

export async function resolveDefaultBranch(projectDir) {
  const head = await currentBranch(projectDir);
  if (head) return head;
  const cfg = await git(projectDir, ['config', '--get', 'init.defaultBranch']);
  if (cfg.ok && cfg.stdout.trim()) return cfg.stdout.trim();
  const originHead = await git(projectDir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (originHead.ok && originHead.stdout.trim()) {
    return originHead.stdout.trim().replace(/^origin\//, '');
  }
  const branches = await listLocalBranches(projectDir).catch(() => []);
  if (branches.length) return branches.sort()[0];
  const sha = await git(projectDir, ['rev-parse', 'HEAD']);
  if (sha.ok && sha.stdout.trim()) return sha.stdout.trim();
  return 'main';
}

export async function isValidSourceRef(projectDir, ref) {
  if (typeof ref !== 'string' || !ref || /^-/.test(ref)) return false;
  const r = mustAnswer(await git(projectDir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]), projectDir);
  return r.ok && !!r.stdout.trim();
}

// Why: Past this path length git's fsmonitor hangs on every index refresh, so the folder name is cut.
const FSMONITOR_IPC_TAIL = '/fsmonitor--daemon.ipc';
const ADMIN_COUNTER_RESERVE = 2;
const KEY_HASH_RE = /^(.*)-([0-9a-f]{8})$/;

export function boundCheckoutName(name, gitCommonDir, platform = process.platform) {
  if (platform === 'win32' || !gitCommonDir) return name;
  const usable = platform === 'linux' ? 107 : 103;
  const budget = usable - ADMIN_COUNTER_RESERVE
    - Buffer.byteLength(`${gitCommonDir}/worktrees/${FSMONITOR_IPC_TAIL}`);
  if (Buffer.byteLength(name) <= budget) return name;
  const m = KEY_HASH_RE.exec(name);
  if (!m || budget < m[2].length) return name;
  const slug = m[1].slice(0, Math.max(0, budget - 9)).replace(/[-._]+$/, '');
  return slug ? `${slug}-${m[2]}` : m[2];
}

export function checkoutNameIn(name, projectDir) {
  return projectDir ? boundCheckoutName(name, join(canonicalProjectRoot(projectDir), '.git')) : name;
}

export function memberCheckoutDir(members, key, reposDir) {
  const m = (members || []).find((x) => x?.projectKey === key);
  return m?.worktreeDir || join(reposDir, checkoutNameIn(key, m?.projectDir));
}

export async function createWorktree({
  projectDir, pipelineId, sourceBranch, featureBranch, signal, baseDir, checkoutName, gitEnv = null,
}) {
  if (!projectDir) throw new Error('projectDir required');
  if (!pipelineId) throw new Error('pipelineId required');
  gitEnv = copyEnvOr(projectDir, gitEnv);
  if (!sourceBranch) throw new Error('sourceBranch required');
  if (!/^[A-Za-z0-9._-]+$/.test(pipelineId) || pipelineId === '.' || pipelineId === '..') {
    throw new Error(`invalid pipelineId: ${JSON.stringify(pipelineId)}`);
  }
  const branch = sanitizeBranchName(featureBranch);
  if (!branch) throw new Error('featureBranch resolves to empty after sanitize');
  if (branch === sanitizeBranchName(sourceBranch)) {
    throw new Error(`featureBranch and sourceBranch both resolve to "${branch}"; they must differ`);
  }

  const base = baseDir
    ? resolve(baseDir)
    : join(resolve(projectDir), WORKTREES_DIRNAME);
  await mkdir(base, { recursive: true });
  const baseReal = await realpath(base).catch(() => resolve(base));
  if (checkoutName && (!/^[A-Za-z0-9._-]+$/.test(checkoutName) || checkoutName === '.' || checkoutName === '..')) {
    throw new Error(`invalid checkout name: ${JSON.stringify(checkoutName)}`);
  }
  const name = checkoutName ? boundCheckoutName(checkoutName, await gitCommonDir(projectDir)) : pipelineId;
  const worktreeDir = join(baseReal, name);
  if (!worktreeDir.startsWith(baseReal + sep)) {
    throw new Error(`worktree path escapes base: ${worktreeDir}`);
  }

  const branches = await listLocalBranches(projectDir);
  const reusedExisting = branches.includes(branch);

  let add;
  if (reusedExisting) {
    await forgetGoneWorktrees(projectDir, { dir: worktreeDir, branch, gitEnv });
    const inUse = await worktreePathForBranch(projectDir, branch).catch(() => null);
    if (inUse && inUse !== asGitWrites(resolve(worktreeDir))) {
      throw new Error(`branch "${branch}" is already checked out in worktree ${holderText(inUse)}`);
    }
    add = { commitish: branch };
  } else {
    if (!(await isValidSourceRef(projectDir, sourceBranch))) {
      throw new Error(`sourceBranch is not a valid ref: ${JSON.stringify(sourceBranch)}`);
    }
    add = { commitish: sourceBranch, branch };
  }
  const r = await worktreeAdd(projectDir, worktreeDir, add.commitish, { branch: add.branch, signal, env: gitEnv });
  if (!r.ok) {
    const err = new Error(`git worktree add failed: ${r.stderr.trim() || `exit ${r.code}`}`);
    if (signal?.aborted) err.name = 'AbortError';
    throw err;
  }
  return { worktreeDir, branch, sourceBranch, reusedExisting };
}

async function removeCheckoutFolder(worktreeDir) {
  const linked = `${worktreeDir} is reached through a link; what it leads to was left alone`;
  const isLink = (p) => lstat(p).then((st) => st.isSymbolicLink(), () => false);
  let parent;
  try { parent = await openCheckoutParent(worktreeDir); } catch (err) { return err.message; }
  if (!parent) return existsSync(worktreeDir) || await isLink(dirname(worktreeDir)) ? linked : null;
  const name = basename(worktreeDir);
  try {
    if (await isLink(parent.at(name))) { await unlink(parent.at(name)).catch(() => {}); return linked; }
    // Why: On Windows git or a scanner can hold a file for a while: only the retries of rm wait that long.
    if (process.platform === 'win32') await rm(worktreeDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    else await removeTreeEntry(parent, name);
    return null;
  } catch (err) { return err?.message || String(err); }
  finally { await parent.close(); }
}

export async function removeWorktree({ projectDir, worktreeDir, branch, force = false, gitEnv = null } = {}) {
  const steps = [];
  gitEnv = copyEnvOr(projectDir, gitEnv);
  if (worktreeDir) {
    const stood = !!(await lstat(worktreeDir).catch(() => null))?.isDirectory() && existsSync(join(worktreeDir, '.git'));
    const why = await removingWorktreesIn(worktreeDir, [projectDir], async () => {
      if (force) return removeCheckoutFolder(worktreeDir);
      if ((await lstat(worktreeDir).catch(() => null))?.isSymbolicLink()) return `${worktreeDir} is reached through a link; what it leads to was left alone`;
      const r = await git(projectDir, ['worktree', 'remove', worktreeDir], { timeout: SLOW_GIT_TIMEOUT_MS, fullEnv: gitEnv });
      // Why: Only after git agreed: a refusal means uncommitted work. Git for
      // Windows can agree and still leave the folder.
      return r.ok ? removeCheckoutFolder(worktreeDir) : r.stderr.trim() || `exit ${r.code}`;
    }, { gitEnv });
    steps.push({ step: 'worktree-remove', ok: why === null, stderr: why ?? '' });
    await forgetGoneWorktrees(projectDir, { dir: worktreeDir, removed: force, stood, gitEnv });
  }
  if (branch) {
    const r = await git(projectDir, ['branch', force ? '-D' : '-d', branch], { fullEnv: gitEnv });
    steps.push({ step: 'branch-delete', ok: r.ok, stderr: r.stderr.trim() });
  }
  return { ok: steps.every((s) => s.ok), steps };
}

export async function deleteBranchIfAt({ projectDir, branch, sha, keep = null, gitEnv = null } = {}) {
  if (!projectDir || typeof branch !== 'string' || !branch || /^-/.test(branch)
      || typeof sha !== 'string' || !sha || /^-/.test(sha)) {
    return { deleted: false, reason: 'invalid' };
  }
  const fullEnv = copyEnvOr(projectDir, gitEnv);
  const ref = `refs/heads/${branch}`;
  const tipSha = await branchTip(projectDir, branch, { gitEnv: fullEnv });
  if (!tipSha) return { deleted: false, ...(tipSha === '' ? { reason: 'missing' } : { reason: 'no-answer', stderr: `git gave no answer about ${branch}` }) };
  const base = tipSha === sha ? null : await git(projectDir, ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`], { fullEnv });
  const baseSha = !base ? sha : base.ok ? base.stdout.trim() : '';
  if (!baseSha) return { deleted: false, reason: 'unknown-base' };
  if (tipSha !== baseSha) return { deleted: false, reason: 'moved' };
  let holder;
  try { holder = await branchHolder(projectDir, branch, { gitEnv: fullEnv }); } catch (err) { return { deleted: false, reason: 'unknown-holder', stderr: err.message }; }
  if (holder) return { deleted: false, reason: 'checked-out', holder };
  const why = keep && await keep();
  if (why) return { deleted: false, reason: 'needed', why };
  const r = await git(projectDir, ['update-ref', '--no-deref', '-d', ref, tipSha], { fullEnv });
  if (!r.ok) return { deleted: false, reason: 'update-ref', stderr: r.stderr.trim() };
  await dropBranchSettings(projectDir, branch, { gitEnv: fullEnv });
  return { deleted: true };
}

export async function createDetachedWorktree({ projectDir, worktreeDir, ref, signal } = {}) {
  if (!projectDir) throw new Error('projectDir required');
  if (!worktreeDir) throw new Error('worktreeDir required');
  if (!(await isValidSourceRef(projectDir, ref))) {
    throw new Error(`ref is not a valid commit-ish: ${JSON.stringify(ref ?? null)}`);
  }
  await forgetGoneWorktrees(projectDir, { dir: worktreeDir });
  // Why: Node ends a child only on the next tick: a fast git would register a checkout nobody removes.
  if (signal?.aborted) throw abortError('git worktree add --detach aborted before it started');
  const existed = existsSync(worktreeDir);
  const r = await worktreeAdd(projectDir, worktreeDir, ref, { detach: true, signal });
  if (!r.ok) {
    if (signal?.aborted) {
      if (!existed && !r.replaced) await removeCheckoutFolder(worktreeDir);
      await forgetGoneWorktrees(projectDir, { dir: worktreeDir });
      throw abortError(`git worktree add --detach aborted: ${r.stderr.trim() || `exit ${r.code}`}`);
    }
    throw new Error(`git worktree add --detach failed: ${r.stderr.trim() || `exit ${r.code}`}`);
  }
  const head = await git(worktreeDir, ['rev-parse', 'HEAD']);
  return { worktreeDir, commit: head.ok ? head.stdout.trim() : null };
}

export async function withUncommittedWork(dirs, { settled = new Set(), untold = null } = {}) {
  const out = [];
  for (const dir of dirs) {
    if (!mayBeThere(dir) || (settled.has(dir) && await isGone(dir))) continue;
    const run = (args) => git(dir, args, { timeout: 15_000 });
    const st = await run(['status', '--porcelain', '--untracked-files=normal']);
    const { forced, unsure } = st.ok && !st.stdout.trim() ? await projectFileState(run, dir) : { forced: [] };
    const sure = st.ok && (st.stdout.trim() || forced.length);
    if (sure || (st.ok ? unsure || unseenIn(st).unseen : (await readdir(dir).catch(() => [dir])).length)) { out.push(dir); if (!sure) untold?.add(dir); }
  }
  return out;
}

export async function worktreeHead(dir) {
  const r = await git(dir, ['rev-parse', 'HEAD']);
  return r.ok ? r.stdout.trim() : null;
}

export async function commitOf(dir, ref, { timeout } = {}) {
  if (typeof ref !== 'string' || !ref || /^-/.test(ref)) return null;
  const r = await git(dir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { timeout });
  return r.ok && r.stdout.trim() ? r.stdout.trim() : null;
}

export async function isAncestor(dir, a, b, { timeout } = {}) {
  const [x, y] = await Promise.all([commitOf(dir, a, { timeout }), commitOf(dir, b, { timeout })]);
  if (!x || !y) return false;
  return (await git(dir, ['merge-base', '--is-ancestor', x, y], { timeout })).ok;
}

export const DIFF_BASE_REF_PREFIX = 'refs/worca/diff-base/';
const DIFF_BASE_PART = /^[A-Za-z0-9._-]+$/;
const validDiffBasePart = (s) => typeof s === 'string' && DIFF_BASE_PART.test(s) && s !== '.' && s !== '..';

const AUTO_MERGE_ENV = Object.freeze({
  GIT_AUTHOR_NAME: 'worca', GIT_AUTHOR_EMAIL: 'worca@localhost',
  GIT_COMMITTER_NAME: 'worca', GIT_COMMITTER_EMAIL: 'worca@localhost',
  GIT_AUTHOR_DATE: '@0 +0000', GIT_COMMITTER_DATE: '@0 +0000',
});

export async function autoMergeBase(dir, { ours, theirs, pipelineId, key, timeout = 120_000 } = {}) {
  if (!validDiffBasePart(pipelineId) || !validDiffBasePart(key)) return null;
  const [o, t] = await Promise.all([commitOf(dir, ours), commitOf(dir, theirs)]);
  if (!o || !t) return null;
  const mt = await git(dir, ['merge-tree', '--write-tree', '--no-messages', o, t], { timeout });
  const tree = (mt.stdout.split('\n')[0] || '').trim();
  if ((mt.code !== 0 && mt.code !== 1) || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(tree)) return null;
  const ct = await git(dir, ['commit-tree', tree, '-p', o, '-p', t, '-m', 'worca: auto-merge diff base'], { timeout, env: AUTO_MERGE_ENV });
  const sha = ct.ok ? ct.stdout.trim() : '';
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha)) return null;
  await git(dir, ['update-ref', `${DIFF_BASE_REF_PREFIX}${pipelineId}/${key}`, sha], { timeout });
  return { sha, tree, ours: o, theirs: t, conflicted: mt.code === 1 };
}

const FULL_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const validTips = (tips) => (Array.isArray(tips) ? tips : [])
  .filter((t) => t && typeof t.ref === 'string' && typeof t.sha === 'string' && FULL_SHA.test(t.sha));

export async function newestBaseIn(dir, { heads, start, tips } = {}) {
  const s = await commitOf(dir, start);
  if (!s) return null;
  const found = [];
  for (const head of Array.isArray(heads) ? heads : []) {
    const h = await commitOf(dir, head);
    if (!h) continue;
    for (const t of validTips(tips)) {
      const mb = await git(dir, ['merge-base', h, t.sha]);
      const onto = mb.ok ? mb.stdout.trim().split('\n')[0] : '';
      if (!FULL_SHA.test(onto) || found.some((f) => f.onto === onto)) continue;
      if (onto === s || (await git(dir, ['merge-base', '--is-ancestor', onto, s])).ok) continue;
      const c = await git(dir, ['rev-list', '--count', `${onto}..${h}`]);
      const count = c.ok ? Number(c.stdout.trim()) : NaN;
      found.push({ onto, ref: t.ref, count: Number.isFinite(count) ? count : Infinity });
    }
  }
  if (!found.length) return null;
  found.sort((x, y) => x.count - y.count);
  for (const f of found) {
    let newest = true;
    for (const o of found) {
      if (o !== f && !(await git(dir, ['merge-base', '--is-ancestor', o.onto, f.onto])).ok) { newest = false; break; }
    }
    if (newest) return { onto: f.onto, ref: f.ref };
  }
  return { onto: found[0].onto, ref: found[0].ref };
}

export async function diffLineCount(dir, a, b) {
  const [x, y] = await Promise.all([commitOf(dir, a), commitOf(dir, b)]);
  if (!x || !y) return null;
  const r = await git(dir, ['diff', '--no-renames', '--numstat', x, y], { timeout: 120_000 });
  if (!r.ok) return null;
  let n = 0;
  for (const line of r.stdout.split('\n')) {
    const [add, del] = line.split('\t');
    n += (Number(add) || 0) + (Number(del) || 0);
  }
  return n;
}

export async function pinDiffBase(dir, pipelineId, key, sha) {
  if (!validDiffBasePart(pipelineId) || !validDiffBasePart(key) || !FULL_SHA.test(String(sha))) return false;
  return (await git(dir, ['update-ref', `${DIFF_BASE_REF_PREFIX}${pipelineId}/${key}`, sha])).ok;
}

export async function dropDiffBaseRefs(dir, pipelineId, key = null) {
  if (!validDiffBasePart(pipelineId) || (key != null && !validDiffBasePart(key))) return 0;
  const prefix = `${DIFF_BASE_REF_PREFIX}${pipelineId}/`;
  const r = await git(dir, ['for-each-ref', '--format=%(refname)', prefix]);
  if (!r.ok) return 0;
  const names = r.stdout.split('\n').map((s) => s.trim())
    .filter((n) => n.startsWith(prefix) && (key == null ? DIFF_BASE_PART.test(n.slice(prefix.length)) : n === prefix + key));
  let removed = 0;
  for (const n of names) if ((await git(dir, ['update-ref', '-d', n])).ok) removed++;
  return removed;
}

export async function reusedBranchBase(projectDir, { feature, source, remote = 'origin' } = {}) {
  if (typeof feature !== 'string' || !feature || typeof source !== 'string' || !source || /^-/.test(source)) return null;
  const tip = await commitOf(projectDir, `refs/heads/${feature}`);
  if (!tip) return null;
  const candidates = [];
  if (typeof remote === 'string' && /^[A-Za-z0-9._-]+$/.test(remote)) {
    candidates.push({ ref: `refs/remotes/${remote}/${source}`, against: `${remote}/${source}` });
  }
  candidates.push({ ref: source, against: source });
  for (const c of candidates) {
    const at = await commitOf(projectDir, c.ref);
    if (!at) continue;
    const mb = await git(projectDir, ['merge-base', tip, at]);
    const sha = mb.ok ? mb.stdout.trim() : '';
    if (sha) return { sha, against: c.against };
  }
  return null;
}

// Why: With a prompt allowed, a fetch without a saved login waits for a person until it is killed.
export const ASK_GIT_ENV = Object.freeze({
  GIT_PAGER: 'cat', PAGER: 'cat', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '',
});

// Why: Arguments from a model must have passed the git allowlist: nothing here checks them.
export function runGitCapture(cwd, args, { signal, timeoutMs = SLOW_GIT_TIMEOUT_MS, maxBytes = 0 } = {}) {
  return git(cwd, args, { signal, timeout: timeoutMs, env: ASK_GIT_ENV, maxBytes });
}

// Why: git add fails on an exclude below an ignored folder: a project that ignores .claude/ could never commit.
export async function withoutIgnored(paths, runGit) {
  if (!paths.length) return paths;
  const r = await runGit(['-c', 'core.quotePath=false', 'check-ignore', '--', ...paths]);
  if (r.code !== 0) return paths;
  const ignored = new Set(r.stdout.split('\n').map((l) => l.trim()).filter(Boolean));
  return paths.filter((p) => !ignored.has(p));
}

const namesIn = (answer) => answer.stdout.split('\0').filter(Boolean);
const foldersOver = (names) => new Set(names.flatMap((p) => p.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))));
const readerOf = (dir, gitEnv) => (args) => git(dir, args, { timeout: SLOW_GIT_TIMEOUT_MS, fullEnv: gitEnv });

async function markedProjectFiles(read, { startCommit, diffBase }) {
  const filesOf = async (commit) => ({ commit, answer: await read(['ls-tree', '-r', '-z', '--name-only', commit]) });
  const lists = await Promise.all([...new Set([diffBase, startCommit])].filter(Boolean).map(filesOf));
  if (!lists.length || lists.some((l) => !l.answer.ok)) lists.push(await filesOf('HEAD'));
  const readable = lists.filter((l) => l.answer.ok);
  if (!readable.length) return lists.at(-1).answer;
  return { ok: true, against: readable[0].commit, files: new Set(readable.flatMap((l) => namesIn(l.answer)).filter(isRunOnly)) };
}

async function markedChanges(read, files, range) {
  if (!files.size) return { ok: true, names: [] };
  const diff = await read(['diff', '--name-only', '--no-renames', '-z', ...range, '--', RUN_ONLY]);
  return diff.ok ? { ok: true, names: namesIn(diff).filter((p) => files.has(p)) } : diff;
}

export const stagedMarkedChanges = (dir, files, against, { gitEnv = null } = {}) => markedChanges(readerOf(dir, gitEnv), files, ['--cached', against]);

export async function splitRunOnlyFiles(dir, write, { startCommit = null, diffBase = null, gitEnv = null, takeOut = null } = {}) {
  const read = readerOf(dir, gitEnv);
  const project = await markedProjectFiles(read, { startCommit, diffBase });
  if (!project.ok) return project;
  const { files, against } = project;
  const listed = await read(['ls-files', '-co', '--exclude-standard', '-z', '--', RUN_ONLY]);
  if (!listed.ok) return listed;
  const there = namesIn(listed);
  const add = there.length ? await write(['add', '-A', '--', RUN_ONLY]) : { ok: true };
  if (there.some((p) => !files.has(p))) {
    const nowFolders = foldersOver(there);
    const paths = runOnlyBut([...files].filter((p) => !nowFolders.has(p)));
    // Why: On a Mac git respells the accents in its arguments, and a project file stored the other way would be taken out.
    const onIndex = (args) => write(['-c', 'core.precomposeunicode=false', ...args]);
    const untrack = () => onIndex(['rm', '-r', '-f', '--cached', '-q', '--ignore-unmatch', '--', ...paths]);
    const out = await (takeOut ? takeOut({ paths, add, onIndex, untrack }) : untrack());
    if (!out.ok) return out;
  }
  if (!add.ok && there.some((p) => files.has(p))) {
    const again = await write(['add', '-u', '--', RUN_ONLY]);
    // Why: In a sparse checkout git answers "failed" with nothing to stage, and "done" with a change left out.
    const left = await markedChanges(read, files, []);
    if (!left.ok) return left;
    if (left.names.length) return again.ok ? add : again;
  }
  const changed = await markedChanges(read, files, ['--cached', against]);
  return changed.ok ? { ok: true, files, hidden: changed.names } : changed;
}

export async function commitStagedWork(worktreeDir, { message, exclude = [], bypassHooks = false, hooksOff = false, branch = null, startCommit = null, diffBase = null } = {}) {
  const run = (args, o = {}) => git(worktreeDir, args, { timeout: SLOW_GIT_TIMEOUT_MS, ...o });
  const msgOf = (r) => unreadableFile(r.stderr, worktreeDir)?.text || r.stderr.trim() || r.stdout.trim() || `exit ${r.code}`;
  const indexWrite = async (args, o) => {
    let r = await run(args, o);
    if (!r.ok && (await clearStaleGitLocks(worktreeDir)).length) r = await run(args, o);
    return r;
  };
  const status = await run(['status', '--porcelain', '--untracked-files=normal']);
  if (!status.ok) return { ok: false, step: 'status', message: msgOf(status) };
  if (branch) {
    const sym = await run(['symbolic-ref', '-q', 'HEAD']);
    const on = sym.ok ? sym.stdout.trim().replace(/^refs\/heads\//, '') : '';
    if (on !== branch) {
      return { ok: false, step: 'branch', message: `the worktree is on ${on || 'a detached HEAD'}, not ${branch}: switch it back to ${branch}, then apply again` };
    }
  }
  const unmerged = await run(['-c', 'core.quotePath=false', 'ls-files', '-u']);
  if (unmerged.ok && unmerged.stdout.trim()) {
    const files = [...new Set(unmerged.stdout.trim().split('\n').map((l) => l.slice(l.indexOf('\t') + 1)))];
    return { ok: false, step: 'add', message: `the worktree has unresolved conflicts (${files.slice(0, 5).join(', ')}${files.length > 5 ? ', and more' : ''}): resolve them or abort the merge, then apply again` };
  }
  const engine = await projectFileState(run, worktreeDir);
  const unstage = (paths) => (paths.length
    ? indexWrite(['rm', '-r', '-f', '--cached', '-q', '--ignore-unmatch', '--', ...paths]) : { ok: true });
  const notStaged = (r) => ({ ok: false, step: 'add', message: msgOf(r) });
  const split = await splitRunOnlyFiles(worktreeDir, indexWrite, { startCommit, diffBase });
  if (!split.ok) return notStaged(split);
  const { hidden } = split;
  // Why: add -A with an exclude keeps what an agent staged before, so that is taken out first.
  let out = await unstage(exclude);
  if (!out.ok) return notStaged(out);
  const present = await withoutIgnored(exclude.filter((p) => mayBeThere(join(worktreeDir, p))), run);
  const add = await indexWrite(['add', '-A', '--', '.', ...present.map((p) => `:(exclude)${p}`), RUN_ONLY_EXCLUDE]);
  const missed = add.ok ? engine.unsure ?? await forceStage(indexWrite, engine.forced) : add;
  // Why: Not as an exclude: git refuses one for a path behind a link, and the commit would fail.
  out = missed ?? await unstage(engine.owned);
  if (!out.ok) return notStaged(out);
  const unseen = unseenIn(status, add);
  const staged = await run(['diff', '--cached', '--quiet']);
  if (staged.ok) return { ok: true, committed: false, sha: null, hooksBypassed: false, hidden, ...unseen };
  const text = typeof message === 'function' ? await message(await readStagedChanges((args) => run(args))) : message;
  const local = ['-c', 'user.email=orchestrator@local', '-c', 'user.name=orchestrator'];
  let commit = await indexWrite(['commit', '-m', text], { hooks: !hooksOff });
  if (!commit.ok) commit = await run([...local, 'commit', '-m', text], { hooks: !hooksOff });
  let hooksBypassed = false;
  if (!commit.ok && bypassHooks) {
    commit = await run(['-c', 'core.hooksPath=', ...local, 'commit', '-m', text]);
    hooksBypassed = commit.ok;
  }
  if (!commit.ok) return { ok: false, step: 'commit', message: msgOf(commit) };
  const head = await run(['rev-parse', 'HEAD']);
  return { ok: true, committed: true, sha: head.ok ? head.stdout.trim() : null, hooksBypassed, hidden, ...unseen };
}

export async function indexTracks(dir, rel) {
  const r = await git(dir, ['ls-files', '--', `:(icase)${rel}`]);
  return r.ok ? !!r.stdout.trim() : null;
}

export async function headHas(dir, rel) {
  const r = await git(dir, ['ls-tree', '--name-only', 'HEAD', '--', rel]);
  return r.ok ? !!r.stdout.trim() : null;
}

export async function savePatch(run, range, outFile) {
  // Why: Written aside, then renamed: a kill halfway would leave a cut patch as the only copy of the
  // work. The name is random: an agent could plant a link at one it can guess.
  const part = `${outFile}.${randomBytes(4).toString('hex')}.part`;
  const diff = await run(['diff', '--binary', '--no-ext-diff', `--output=${part}`, ...range]);
  const fail = async (message, fromStderr) => {
    await rm(part, { force: true }).catch(() => {});
    return { ok: false, step: 'diff', message, fromStderr };
  };
  if (!diff.ok) return fail(diff.stderr.trim() || `exit ${diff.code}`, !!diff.stderr.trim());
  try {
    const bytes = (await stat(part)).size;
    if (bytes) await rename(part, outFile);
    else await rm(part, { force: true }).catch(() => {});
    return { ok: true, file: bytes ? outFile : null, bytes };
  } catch (err) { return fail(err.message, false); }
}

export async function snapshotWorktreePatch(worktreeDir, outFile, { gitEnv = null } = {}) {
  if (!worktreeDir || !outFile) {
    return { ok: false, step: 'path', message: 'worktreeDir and outFile are required' };
  }
  const run = (args) => git(worktreeDir, args, { timeout: SLOW_GIT_TIMEOUT_MS, fullEnv: gitEnv });
  let add = await run(['add', '-A']);
  const clearedLocks = add.ok ? [] : await clearStaleGitLocks(worktreeDir);
  if (clearedLocks.length) add = await run(['add', '-A']);
  const engine = add.ok ? await projectFileState(run, worktreeDir) : null;
  if (engine) add = engine.unsure ?? await forceStage(run, engine.forced) ?? add;
  const done = (res) => (clearedLocks.length ? { ...res, clearedLocks } : res);
  if (!add.ok) return done({ ok: false, step: 'add', message: unreadableFile(add.stderr, worktreeDir)?.text || add.stderr.trim() || `exit ${add.code}`, fromStderr: !!add.stderr.trim() });
  const missed = notSeenBy(add);
  const leftOut = missed ? { leftOut: leftOutText(missed, worktreeDir) } : {};
  // Why: Without --cached a file that git could not look at reads as deleted in the patch.
  const saved = await savePatch(run, [...(missed ? ['--cached'] : []), 'HEAD', '--'], outFile);
  return done(saved.ok ? { ...saved, ...leftOut } : saved);
}

function firstLine(text) {
  if (!text) return '';
  for (const line of String(text).split(/\r?\n/)) {
    const t = line.replace(/^#+\s*/, '').trim();
    if (t) return t;
  }
  return '';
}

export const RUN_ROOT_KEEP = new Set(['running', 'pausing', 'paused', 'interrupted']);
export const RUN_ROOT_REMOVE = ENDED_SET;

export async function sweepRunRoots({
  worcaHome, statusOf, membersOf, pipelineDirOf, retainOf, harvestWorkOf, log, lock = (_id, fn) => fn(),
} = {}) {
  const out = { keep: [], removed: [], quarantined: [], failed: [], warnings: [] };
  const say = typeof log === 'function'
    ? log
    : (level, msg) => { (level === 'warn' ? console.warn : console.log)(`[worca] run-root sweep: ${msg}`); };
  if (!worcaHome) return out;
  const runsBase = join(worcaHome, 'runs');
  let entries;
  try { entries = await readdir(runsBase, { withFileTypes: true }); } catch { return out; }

  const sweepOne = async (entry) => {
    if (!entry.isDirectory()) return;
    if (/\.orphan-/.test(entry.name)) return;
    const dir = join(runsBase, entry.name);
    const id = basename(dir);
    const own = (list) => (Array.isArray(list) ? list : []).flatMap((m) => {
      if (typeof m?.worktreeDir !== 'string' || m.workMode === 'folder') return [];
      const [run, repos, name] = resolve(m.worktreeDir).split(sep).slice(-3);
      return run === id && repos === 'repos' && isFolderName(name) ? [{ ...m, worktreeDir: join(dir, 'repos', name) }] : [];
    });

    const skip = (what, err) => {
      const reason = `skip ${dir}: ${what} (${err?.message || err}); leaving it untouched`;
      out.failed.push(dir);
      out.warnings.push(reason);
      say('warn', reason);
    };

    let manifest;
    try { manifest = await readRunManifest(dir, { strict: true }); } catch (err) { return skip('run.json could not be read', err); }

    let status;
    try {
      if (typeof statusOf !== 'function') throw new Error('statusOf callback is required');
      status = statusOf(id);
    } catch (err) { return skip('pipelines-row lookup FAILED', err); }

    if (status && RUN_ROOT_KEEP.has(status)) {
      out.keep.push(dir);
      say('info', `keep ${dir} (${status})`);
      return;
    }
    const left = status === 'archived';
    if (!status || left || RUN_ROOT_REMOVE.has(status)) await removeRunMcpConfig(dir).catch(() => {});

    const manifestRetain = manifest?.retain;
    let retained = !left && liveRetainMembers(manifestRetain).length ? manifestRetain : null;
    if (!retained && typeof retainOf === 'function') {
      try { retained = await retainOf(id); } catch (err) { return skip('retention lookup FAILED', err); }
    }
    if (retained) {
      await removeRunScratch(dir);
      out.keep.push(dir);
      const why = `keep ${dir} (${status || 'no row'}, retained: ${retained.reason || 'unknown'})`;
      if (left) {
        const back = `${why}: ${retained.members.map((m) => m.worktreeDir || m.copyDir).join(', ')} came back after the run was archived; ${retained.wayOut}`;
        out.warnings.push(back);
        say('warn', back);
      } else say('info', why);
      return;
    }
    if (status && !left && !RUN_ROOT_REMOVE.has(status)) {
      out.quarantined.push(dir);
      say('warn', `quarantine ${dir}: unknown status ${status}`);
      return;
    }

    let members = null;
    if (membersOf) {
      try { members = await membersOf(id); } catch (err) { return skip('member lookup FAILED', err); }
    }

    if (status && !left) {
      const recorded = own(members);
      const dirty = await withUncommittedWork(new Set([...recorded, ...own(manifest?.members)].map((m) => m.worktreeDir)),
        { settled: new Set(recorded.filter((m) => m.settled).map((m) => m.worktreeDir)) });
      if (dirty.length) {
        const reason = `keep ${dir} (${status}): there is or may be uncommitted work in ${dirty.join(', ')}; the run can have ended before its work was committed`;
        out.keep.push(dir);
        out.warnings.push(reason);
        say('warn', reason);
        return;
      }
    }

    if (status && !left) {
      let pipelineDir = null;
      try { pipelineDir = pipelineDirOf ? await pipelineDirOf(id) : null; } catch { pipelineDir = null; }
      const unsaved = [];
      const injected = injectedRecordsOf(manifest);
      for (const [scope, list] of Object.entries(injected)) {
        const below = scope === 'runRoot' ? []
          : manifest?.workMode === 'none' ? ['work']
          : ['repos', basename(memberCheckoutDir(own(manifest?.members), scope, join(dir, 'repos')))];
        let at;
        try { at = await openFolder(runsBase, [entry.name, ...below]); } catch (err) { return skip('its folder could not be looked at', err); }
        if (!at) continue;
        try {
          const w = await rescueModifiedMounts({
            baseDir: at, entries: list, pipelineDir, scope, pipelineId: id, unsaved,
          });
          out.warnings.push(...w);
          for (const line of w) say('warn', `${id}: ${line}`);
          if (manifest?.workMode === 'none' && scope !== 'runRoot' && !unsaved.length) await removeInjectedPaths(at, list.filter((e) => removableEntry(join(dir, ...below), e)));
        } finally { await at.close(); }
      }
      if (manifest?.workMode === 'none' && !manifest.workHarvested && !unsaved.length && typeof harvestWorkOf === 'function') {
        let h;
        try { h = await harvestWorkOf(id, dir, pipelineDir); } catch (err) { return skip('work/ harvest FAILED', err); }
        if (!h?.ok) {
          out.keep.push(dir);
          say('info', `keep ${dir} (work/ not copied${h?.error ? `: ${h.error}` : ''})`);
          return;
        }
      }
      const strays = await scanStrayEntries({ runRoot: dir, pipelineDir, unsaved });
      out.warnings.push(...strays);
      for (const line of strays) say('warn', `${id}: ${line}`);
      if (unsaved.length) {
        out.keep.push(dir);
        say('info', `keep ${dir} (${unsaved.join(', ')} could not be copied out of it)`);
        return;
      }
      await copyRunManifestTo(dir, pipelineDir);
    } else if (!left && !manifest) {
      const dest = `${dir}.orphan-${Date.now()}`;
      try {
        await rename(dir, dest);
        out.quarantined.push(dest);
        say('warn', `quarantine ${dir} -> ${basename(dest)}: no pipelines row and no readable run.json`);
      } catch (err) {
        out.warnings.push(`quarantine rename failed for ${dir}: ${err?.message || err}`);
        say('warn', `quarantine rename failed for ${dir}: ${err?.message || err}`);
      }
      return;
    }

    members = own(members?.length ? members : manifest?.members);
    const res = await removingWorktreesIn(dir, members.map((m) => m?.projectDir), async () => {
      for (const m of members) {
        if (!m?.projectDir || (m.checkout !== false && !existsSync(m.worktreeDir))) continue;
        await removeWorktree({ projectDir: m.projectDir, worktreeDir: m.worktreeDir, branch: null, force: true });
      }
      return rmGuarded(dir, { worcaHome, pipelineId: basename(dir) });
    });
    if (res.removed) {
      out.removed.push(dir);
      say('info', `removed ${dir}${status ? ` (${status})` : ' (no pipelines row)'}`);
    } else {
      out.warnings.push(res.reason || `removal refused for ${dir}`);
      say('warn', res.reason || `removal refused for ${dir}`);
    }
  };
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) await lock(entry.name, () => sweepOne(entry));
  return out;
}

export async function sweepLegacyWorktrees(projectDir, {
  statusOf, mode = runRootMode, referencedPaths, log,
} = {}) {
  const out = { keep: [], removed: [], quarantined: [], failed: [], warnings: [], skipped: false };
  const say = typeof log === 'function'
    ? log
    : (level, msg) => { (level === 'warn' ? console.warn : console.log)(`[worca] legacy sweep: ${msg}`); };
  const effective = typeof mode === 'function' ? mode() : mode;
  if (effective !== 'detached') {
    out.skipped = true;
    return out;
  }
  if (!projectDir) return out;
  const base = join(resolve(projectDir), WORKTREES_DIRNAME);
  const referenced = (dir) => [...(referencedPaths || [])].some((p) => p && basename(p) === basename(dir) && realOnDisk(p) === realOnDisk(dir));
  let entries;
  try { entries = await readdir(base, { withFileTypes: true }); } catch { return out; }

  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (!entry.isDirectory()) continue;
    const dir = join(base, entry.name);
    if (referenced(dir)) {
      out.keep.push(dir);
      say('info', `keep ${dir} (still referenced by a pipelines row)`);
      continue;
    }
    const id = entry.name;
    let status;
    try {
      if (typeof statusOf !== 'function') throw new Error('statusOf callback is required');
      status = statusOf(id);
    } catch (err) {
      const reason = `skip ${dir}: pipelines-row lookup FAILED (${err?.message || err}); leaving it untouched`;
      out.failed.push(dir);
      out.warnings.push(reason);
      say('warn', reason);
      continue;
    }
    if (status && RUN_ROOT_KEEP.has(status)) {
      out.keep.push(dir);
      say('info', `keep ${dir} (${status})`);
      continue;
    }
    if (!status || !RUN_ROOT_REMOVE.has(status)) {
      out.quarantined.push(dir);
      say('warn', `quarantine ${dir}: ${status ? `unknown status ${status}` : 'no pipelines row'}`);
      continue;
    }
    if (mayBeThere(join(dir, '.git')) && (await withUncommittedWork([dir])).length) {
      const reason = `keep ${dir} (${status}): there is or may be uncommitted work in it; the run can have ended before its work was committed`;
      out.keep.push(dir);
      out.warnings.push(reason);
      say('warn', reason);
      continue;
    }
    const res = await removeWorktree({ projectDir, worktreeDir: dir, branch: null, force: true });
    out.removed.push(dir);
    for (const s of res.steps.filter((x) => !x.ok)) {
      out.warnings.push(`${entry.name}: ${s.step}: ${s.stderr || 'failed'}`);
    }
    say('info', `removed ${dir} (${status})`);
  }
  return out;
}

export async function sweepLegacyWorktreesAll(projectDirs, {
  statusOf, mode = runRootMode, referencedPaths, log,
} = {}) {
  const out = {
    projects: 0, skipped: false,
    keep: [], removed: [], quarantined: [], failed: [], warnings: [],
  };
  const effective = typeof mode === 'function' ? mode() : mode;
  if (effective !== 'detached') {
    out.skipped = true;
    return out;
  }
  for (const dir of projectDirs || []) {
    if (!dir) continue;
    const res = await sweepLegacyWorktrees(dir, { statusOf, mode: effective, referencedPaths, log });
    out.projects += 1;
    for (const key of ['keep', 'removed', 'quarantined', 'failed', 'warnings']) {
      out[key].push(...(res[key] || []));
    }
  }
  return out;
}
