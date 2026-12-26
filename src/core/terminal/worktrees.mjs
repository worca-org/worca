import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { forgetDeletedCheckouts } from '../checkout.mjs';
import { createDetachedWorktree, removeWorktree, listLocalBranches, runGitCapture, worktreeAdd } from '../worktree.mjs';
import { forgetGoneWorktrees, holderText, worktreePathForBranch } from '../worktree-registry.mjs';
import { isSafeBranchName } from '../git-sync.mjs';
import { branchWorktreeRoot } from './paths.mjs';
import { sameDir } from './same-dir.mjs';
import * as store from './store.mjs';
import { gitAvailable, gitMissingError, unseenIn, GIT_MISSING } from '../git-available.mjs';
import { guardedGitEnv } from '../git-guard.mjs';
import { redactHead } from '../ask/redact.mjs';

const codeError = (code, message) => Object.assign(new Error(message), { code });
// Why: Pass a getter, not a Set: a terminal may open in the folder while the checks before its removal run.
const busyOf = (busyDirs) => (typeof busyDirs === 'function' ? busyDirs : () => busyDirs || new Set());
// Why: Opening waits for a removal under way, or git deletes the folder under the shell that just started.
const removing = new Map();

export function branchCheckoutName(branch) {
  const slug = String(branch).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60) || 'branch';
  return `${slug}-${createHash('sha1').update(String(branch)).digest('hex').slice(0, 6)}`;
}

const execFileP = promisify(execFile);
// Why: A checkout's git config can name commands, and git would run them: always pass the guarded env.
const run = async (cmd, args, o = {}) => {
  if (cmd !== 'git') return execFileP(cmd, args, o);
  if (!gitAvailable()) throw gitMissingError();
  return execFileP(cmd, args, { ...o, env: await guardedGitEnv(args[0] === '-C' ? args[1] : o.cwd, { env: o.env || process.env }) });
};
const detachedWarning = (branch, holder) => `Branch "${branch}" is checked out ${holder ? `in ${holderText(holder)}` : 'elsewhere'}, so this folder is a detached copy of its latest commit. Commits made here are not on the branch.`;

async function attachWorktree(projectDir, dir, branch) {
  const r = await worktreeAdd(projectDir, dir, branch);
  if (!r.ok) throw Object.assign(new Error(r.stderr.trim() || `git worktree add failed (exit ${r.code})`), { stderr: r.stderr });
}

export async function openBranchWorktree({ projectKey, projectDir, branch, by = 'local', now = Date.now() }) {
  if (!gitAvailable()) throw codeError('GIT_MISSING', GIT_MISSING.message);
  if (!/^[A-Za-z0-9._-]+$/.test(String(projectKey || ''))) throw codeError('BAD_PROJECT', 'Unknown project.');
  if (!isSafeBranchName(branch)) throw codeError('BAD_BRANCH', 'That is not a branch name worca can open.');
  let known = store.findBranchWorktree(projectKey, branch);
  while (known && removing.has(known.dir)) {
    await removing.get(known.dir);
    known = store.findBranchWorktree(projectKey, branch);
  }
  if (known && existsSync(known.dir)) {
    store.touchBranchWorktree(known.dir, now);
    return { ...known, reused: true, warning: known.detached ? detachedWarning(branch, null) : null };
  }
  if (known) store.deleteBranchWorktree(known.dir);
  if (!(await listLocalBranches(projectDir)).includes(branch)) throw codeError('NO_BRANCH', `Branch "${branch}" does not exist in this project.`);
  const baseDir = join(branchWorktreeRoot(worcaHome()), projectKey);
  await mkdir(baseDir, { recursive: true });
  const dir = join(await realpath(baseDir), branchCheckoutName(branch));
  await forgetGoneWorktrees(projectDir, { dir });
  await forgetDeletedCheckouts({ projectDir, branch });
  const holder = await worktreePathForBranch(projectDir, branch).catch(() => null);
  const detached = !!holder;
  try {
    if (holder) await createDetachedWorktree({ projectDir, worktreeDir: dir, ref: branch });
    else await attachWorktree(projectDir, dir, branch);
  } catch (e) {
    throw codeError('WORKTREE_FAILED', `Worca could not create a folder for "${branch}": ${redactHead(String(e?.stderr || e?.message || e).trim(), 300)}`);
  }
  store.insertBranchWorktree({ dir, projectKey, branch, detached, by, now });
  return { dir, projectKey, branch, detached, reused: false, warning: detached ? detachedWarning(branch, holder) : null };
}

async function hasUnreachedCommits(dir) {
  try {
    const { stdout } = await run('git', ['-C', dir, 'rev-list', '-1', 'HEAD', '--not', '--branches', '--remotes', '--tags']);
    return stdout.trim().length > 0;
  // Why: An error counts as commits to lose: answering false here would delete their only copy.
  } catch { return true; }
}

export function removeBranchWorktree(dir, opts) {
  const run = (removing.get(dir) || Promise.resolve()).then(() => removeNow(dir, opts));
  const done = run.then(() => {}, () => {}).finally(() => { if (removing.get(dir) === done) removing.delete(dir); });
  removing.set(dir, done);
  return run;
}

async function mayHoldWork(dir) {
  const st = await runGitCapture(dir, ['status', '--porcelain', '--untracked-files=normal']);
  return !!st.stdout.trim() || !!unseenIn(st).unseen;
}

async function removeNow(dir, { force = false, projectDirOf, isBusy = () => false }) {
  const row = store.getBranchWorktree(dir);
  if (!row) return { removed: false, reason: 'unknown' };
  if (!existsSync(dir)) { store.deleteBranchWorktree(dir); return { removed: true }; }
  if (row.detached && !force && (await hasUnreachedCommits(dir))) return { removed: false, reason: 'unpushed-commits' };
  const projectDir = await projectDirOf(row.projectKey);
  if (!projectDir) return { removed: false, reason: 'no-project' };
  if (sameDir(dir, projectDir)) return { removed: false, reason: 'project-dir' };
  if (!force && (await mayHoldWork(dir))) return { removed: false, reason: 'dirty' };
  if (isBusy()) return { removed: false, reason: 'in-use' };
  const r = await removeWorktree({ projectDir, worktreeDir: dir, force });
  if (existsSync(dir)) return { removed: false, reason: r.ok ? 'busy' : 'dirty' };
  store.deleteBranchWorktree(dir);
  return { removed: true };
}

export async function releaseBranchWorktree(dir, { keep, busyDirs = new Set(), projectDirOf }) {
  const isBusy = () => busyOf(busyDirs)().has(dir);
  if (keep !== 'never' || isBusy() || !store.getBranchWorktree(dir)) return { removed: false };
  return removeBranchWorktree(dir, { projectDirOf, isBusy });
}

export async function enforceBranchWorktreeCap({ max, busyDirs = new Set(), projectDirOf }) {
  if (!max) return { evicted: [] };
  const all = store.listBranchWorktrees();
  let over = all.length - max;
  const evicted = [];
  for (const w of all) {
    if (over <= 0) break;
    const isBusy = () => busyOf(busyDirs)().has(w.dir);
    if (isBusy()) continue;
    if ((await removeBranchWorktree(w.dir, { projectDirOf, isBusy })).removed) { evicted.push(w.dir); over--; }
  }
  return { evicted };
}

export async function sweepBranchWorktrees({ keep, maxCheckouts, busyDirs = new Set(), projectDirOf }) {
  let removed = 0;
  for (const w of store.listBranchWorktrees()) {
    if (!existsSync(w.dir)) { store.deleteBranchWorktree(w.dir); removed++; continue; }
    const isBusy = () => busyOf(busyDirs)().has(w.dir);
    if (keep === 'never' && !isBusy() && (await removeBranchWorktree(w.dir, { projectDirOf, isBusy })).removed) removed++;
  }
  const { evicted } = await enforceBranchWorktreeCap({ max: maxCheckouts, busyDirs, projectDirOf });
  return { removed, evicted: evicted.length };
}
