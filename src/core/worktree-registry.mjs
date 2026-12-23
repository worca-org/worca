// src/core/worktree-registry.mjs
// The worktrees git has registered for a repository, and dropping the entry of one whose folder is gone.
//
// Git is asked only to list them. Its own clean-up takes a path (`worktree remove --force <path>`) and empties whatever
// stands there by then: an agent, or a process of its that outlived the run, can put a link to another folder at a
// checkout's path the moment the checkout is gone. So only the entry goes, `<git common dir>/worktrees/<id>`, through the
// open folder it stands in, and no checkout path is ever acted on here.
//
// Never `git worktree prune` either: it drops every worktree of the repository whose folder cannot be seen right now, a
// person's own on a disk that is not mounted too. The entry is what makes their folder work again later, and all that keeps
// git from deleting the branch it holds, with the commits on it. Where the entry of a checkout that a person worked in goes
// all the same, its branch is noted first (runs/freed-branches.mjs), so that Archive does not delete it.

import { existsSync } from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { worcaHome } from './home.mjs';
import { openFolder, removeTreeEntry } from './real-folder.mjs';
import { openCheckoutParent } from './mount-folder.mjs';
import { worktreeEntryOf } from './git-pointer.mjs';
import { readRegularText } from './regular-file.mjs';
import { runGit } from './git-run.mjs';
import { asGitWrites, pathInside } from './fs-scope.mjs';
import { testCopyKeyOf } from './store.mjs';
import { branchWorktreeRoot } from './terminal/paths.mjs';
import { isHandedOver, noteFreedBranch } from './runs/freed-branches.mjs';
import { tryGitEnv } from './workflow-tests/try-guard-env.mjs';

/** Round 4: Worca's git in its workflow-test copy of a project always runs under the try env (the guard; no hook, fsmonitor
 *  or signing program of the copy), whoever calls: a try's teardown, an archive of a try, the boot sweep of a try's run. */
export const copyEnvOr = (projectDir, gitEnv) => gitEnv || (projectDir && testCopyKeyOf(projectDir) ? tryGitEnv() : null);

const FOLD = process.platform === 'win32';
const same = (a, b) => (FOLD ? a.toLowerCase() === b.toLowerCase() : a === b);
const ENTRY_FILE = { maxBytes: 64 * 1024 };

/** The realpath'd git common dir of `projectDir` (what git builds the fsmonitor socket path from), or null. */
export async function gitCommonDir(projectDir, { gitEnv = null } = {}) {
  const r = await runGit(projectDir, ['rev-parse', '--git-common-dir'], { fullEnv: gitEnv });
  const out = r.ok ? r.stdout.trim() : '';
  return out ? realpath(resolve(projectDir, out)).catch(() => null) : null;
}

/** Every worktree git has registered for `projectDir`: [{ dir, branch }], `branch` null when detached. Empty when git gives
 *  no answer. */
async function registeredWorktrees(projectDir, { gitEnv = null } = {}) {
  const r = await runGit(projectDir, ['worktree', 'list', '--porcelain'], { fullEnv: gitEnv });
  const out = [];
  for (const line of r.ok ? r.stdout.split(/\r?\n/) : []) {
    // git prints '/'-separated paths even on Windows; resolve() gives callers the
    // native form they compare against (createWorktree's own worktreeDir).
    if (line.startsWith('worktree ')) out.push({ dir: asGitWrites(resolve(line.slice('worktree '.length).trim())), branch: null });
    else if (line.startsWith('branch ') && out.length) out[out.length - 1].branch = shortBranch(line.slice('branch '.length));
  }
  return out;
}
const shortBranch = (ref) => ref.trim().replace(/^refs\/heads\//, '');

/** A holder's folder for a refusal a person reads, with a way out when it cannot be seen: nothing here drops its entry. */
export const holderText = (dir) => (existsSync(dir) ? dir
  : `${dir}, a folder that cannot be found now (connect its disk, or run "git worktree remove --force" with that path in the project when it is gone for good)`);

/**
 * The path of the worktree that currently has `branch` checked out, or null. Used to detect the
 * "branch already in use" conflict before a reuse `worktree add` (M2).
 */
export async function worktreePathForBranch(projectDir, branch) {
  return (await registeredWorktrees(projectDir)).find((w) => w.branch === branch)?.dir ?? null;
}

/** `p` as git stores it: spelled its way (asGitWrites), and links resolved as far as the path still exists. A caller may name the folder through one (macOS
 *  /var, a linked Worca home), and its own folder may be gone with some of those above it. The name itself is never followed. */
async function realAsFar(p) {
  const rest = [basename(p)];
  for (let up = dirname(p); ; up = dirname(up)) {
    const real = await realpath(up).catch(() => null);
    if (real || up === dirname(up)) return asGitWrites(join(real || up, ...rest));
    rest.unshift(basename(up));
  }
}

/** The folder the entry `id` says its worktree is in, or null: half made, or damaged, so not known to be anyone's. */
async function entryDir(folder, id) {
  const admin = await folder.child(id);
  if (!admin) return null;
  try {
    // The path of the worktree's `.git` file; from the entry itself in a repository with relative worktree paths.
    const text = (await readRegularText(admin.at('gitdir'), ENTRY_FILE)).replace(/\r?\n$/, '');
    return text && basename(text) === '.git' ? asGitWrites(dirname(resolve(admin.path, text))) : null;
  } catch { return null; } finally { await admin.close(); }
}

/** Runs `fn({ folder, entries, drop, letGo })` over `<common dir>/worktrees`, reached without following a link: `entries` is
 *  [{ id, dir }], `dir` the folder the entry says its worktree is in, `drop(entry)` takes one away, and `letGo(entry)` does it
 *  for a worktree that somebody else took from there. Best effort: nothing when the repository has no such folder, or one that
 *  cannot be read, and never a throw. An entry that stays leaves git's own refusal for whoever needs the branch or the path. */
async function withEntries(projectDir, gitEnv, fn) {
  const common = projectDir && await gitCommonDir(projectDir, { gitEnv });
  const folder = common ? await openFolder(common, ['worktrees']) : null;
  if (!folder) return;
  // Read once more first: git gives a freed name to the next worktree it makes.
  const drop = async (e) => { if (await entryDir(folder, e.id) === e.dir) await removeTreeEntry(folder, e.id).catch(() => {}); };
  // A person may have moved it, with commits that only its branch has: an entry whose branch cannot be noted stays.
  const letGo = async (e) => {
    if (isHandedOver(e.dir)) {
      const at = (await registeredWorktrees(projectDir, { gitEnv })).find((w) => same(w.dir, e.dir));
      if (!at) return;
      for (const name of [at.branch, ...await pausedBranches(await folder.child(e.id))].filter(Boolean)) noteFreedBranch(common, name, e.dir);
    }
    await drop(e);
  };
  try {
    const entries = [];
    for (const e of await readdir(folder.at(), { withFileTypes: true })) {
      const dir = e.isDirectory() ? await entryDir(folder, e.name).catch(() => null) : null;
      if (dir) entries.push({ id: e.name, dir });
    }
    await fn({ folder, entries, drop, letGo });
  } catch { /* what is not known stays */ } finally { await folder.close(); }
}

/** Only a plain "not there" counts: a disk that errors is not an empty one. */
const missing = (p) => lstat(p).then(() => false, (err) => err?.code === 'ENOENT' || err?.code === 'ENOTDIR');
/** Whether the worktree is no longer in `dir`, a folder of Worca's own. `removed`: Worca just removed it, so a link that
 *  stands there now is not it, whatever it leads to. */
const isGone = async (dir, { removed = false } = {}) => await missing(join(dir, '.git'))
  || (removed && await lstat(dir).then((st) => st.isSymbolicLink(), () => false));

/** Worca's own folders that hold the checkouts of runs and of branch terminals: the real paths of those that can be listed
 *  now. `away`: one is there and cannot be listed (a link to a disk that is not mounted, a disk that errors), so a checkout
 *  that is not seen may only be out of reach. */
async function ownFolders(projectDir) {
  const real = [];
  let away = false;
  for (const p of [join(worcaHome(), 'runs'), branchWorktreeRoot(worcaHome()), join(resolve(projectDir), '.worca-cc', 'worktrees')]) {
    if (await missing(p)) continue;
    const at = await readdir(p).then(() => realpath(p)).catch(() => null);
    if (at) real.push(asGitWrites(at)); else away = true;
  }
  return { real, away };
}

/** The branches that a rebase or a bisect in the worktree of this git folder goes back to: git lists the worktree as detached
 *  meanwhile, yet keeps them. A rebase can move more than its own (`--update-refs`). Closes `admin`; none when it is null. */
async function pausedBranches(admin) {
  if (!admin) return [];
  const read = async (state, file) => {
    const sub = state ? await admin.child(state) : admin;
    if (!sub) return [];
    try { return (await readRegularText(sub.at(file), ENTRY_FILE)).split(/\r?\n/); } catch { return []; } finally { if (state) await sub.close(); }
  };
  try {
    return [...await read('rebase-merge', 'head-name'), ...await read('rebase-apply', 'head-name'), ...await read('', 'BISECT_START'),
      ...(await read('rebase-merge', 'update-refs')).filter((l) => l.startsWith('refs/heads/'))].map(shortBranch).filter(Boolean);
  } finally { await admin.close(); }
}

/** The folder of the worktree that git keeps `branch` for: it has it checked out, or goes back to it after a rebase or a
 *  bisect. null when none does. Throws when git gives no answer. */
export async function branchHolder(projectDir, branch, { gitEnv = null } = {}) {
  gitEnv = copyEnvOr(projectDir, gitEnv);
  const all = await registeredWorktrees(projectDir, { gitEnv });   // the repository's own folder comes first
  const common = all.length ? await gitCommonDir(projectDir, { gitEnv }) : null;
  if (!common) throw new Error('git could not say which worktrees use the branch');
  let holder = all.find((w) => w.branch === branch)?.dir ?? null;
  if (!holder && (await pausedBranches(await openFolder(common, []))).includes(branch)) holder = all[0].dir;
  if (!holder) {
    await withEntries(projectDir, gitEnv, async ({ folder, entries }) => {
      for (const e of entries) if (!holder && (await pausedBranches(await folder.child(e.id))).includes(branch)) holder = e.dir;
    });
  }
  return holder;
}

/** Whether somebody locked the entry. Git's own lock while it makes a worktree is nobody's once the folder is gone. */
async function isLocked(folder, id) {
  const lock = folder.at(`${id}${sep}locked`);
  return !(await missing(lock)) && (await readRegularText(lock, ENTRY_FILE).catch(() => '')).trim() !== 'initializing';
}

/**
 * Drop the registration of a worktree that is gone: the one at `dir`, and any that holds `branch`. No other.
 * At `dir`, a folder of Worca's own, a worktree is gone when the folder has no `.git` any more: git refuses to use such a
 * path again until the entry goes. One found by `branch` can be a person's, so only one in Worca's own folders counts, and
 * there the whole folder must be missing. `among` narrows that to the worktrees at these paths.
 * A folder that is there is never touched, and a locked registration stays, unless Worca itself removed the folder (`removed`).
 * Nothing goes while one of Worca's own folders cannot be listed. `stood`: the worktree was at `dir` until Worca removed it,
 * so nobody has moved it.
 */
export async function forgetGoneWorktrees(projectDir, { dir = null, branch = null, among = null, removed = false, stood = false, gitEnv = null } = {}) {
  if (!projectDir || !(dir || branch)) return;
  gitEnv = copyEnvOr(projectDir, gitEnv);
  const own = await ownFolders(projectDir);
  if (own.away) return;
  const spelled = async (p) => [resolve(p), await realAsFar(resolve(p))];
  const isAt = (paths, e) => paths.some((p) => same(e.dir, p));
  const at = dir ? await spelled(dir) : [];
  const only = among && (await Promise.all(among.map(spelled))).flat();
  const canHold = (e) => own.real.some((p) => pathInside(p, e.dir, { strict: true, fold: FOLD })) && (!only || isAt(only, e));
  await withEntries(projectDir, gitEnv, async ({ folder, entries, drop, letGo }) => {
    const holding = new Set();
    if (branch && entries.length) for (const w of await registeredWorktrees(projectDir, { gitEnv })) if (w.branch === branch) holding.add(w.dir);
    for (const e of entries) {
      const here = isAt(at, e);
      if (!here && !(branch && canHold(e) && (holding.has(e.dir) || (await pausedBranches(await folder.child(e.id))).includes(branch)))) continue;
      if (!(await (here ? isGone(e.dir, { removed }) : missing(e.dir)))) continue;
      if (!(here && removed) && await isLocked(folder, e.id)) continue;
      await (here && stood ? drop(e) : letGo(e));
    }
  });
}

/**
 * Drops the registration of the worktree Worca was making at `dir` when something else took its place. Not the one that what
 * stands there now has as its own, and only while it has no index: git had put no files in it yet.
 */
export async function forgetHalfMade(projectDir, dir, { gitEnv = null } = {}) {
  const at = [resolve(dir), await realAsFar(resolve(dir))];
  const parent = await openCheckoutParent(dir);
  const stands = parent && await parent.child(basename(dir)).finally(() => parent.close());
  const theirs = stands && await worktreeEntryOf(stands).finally(() => stands.close());
  await withEntries(projectDir, copyEnvOr(projectDir, gitEnv), async ({ folder, entries, drop }) => {
    for (const e of entries) {
      const own = theirs && same(theirs, join(folder.path, e.id));
      if (!own && at.some((p) => same(e.dir, p)) && await missing(folder.at(`${e.id}${sep}index`))) await drop(e);
    }
  });
}

/**
 * Runs `remove`, which deletes the folder `root` of Worca's own (a checkout, a run root), and then drops the registration of
 * every worktree that stood in it before and is gone now, a locked one too: an agent, or one of its sub-agents, makes them
 * there, and nothing else would ever drop them. One that an agent deleted itself goes before `remove` runs, so that its branch
 * is free by then. One elsewhere is left alone, and so is a checkout that a person may have work in and that was gone before:
 * they may have moved it, and until it is back the entry is what makes it work.
 * @param {string|null} root  null: only `remove` runs. It may be gone already
 * @param {(string|null|undefined)[]} projectDirs  the repositories to look in; one inside `root` goes with it (the work
 *   folder of a run without a project), so git is not asked there
 * @param {() => Promise<any>} remove
 * @returns {Promise<any>} what `remove` returns
 */
export async function removingWorktreesIn(root, projectDirs, remove, { gitEnv = null } = {}) {
  const found = [];
  const real = root && await realAsFar(resolve(root));
  for (const projectDir of real ? new Set(projectDirs.filter((p) => p && !pathInside(root, p, { fold: FOLD }))) : []) {
    const env = copyEnvOr(projectDir, gitEnv);
    const { away } = await ownFolders(projectDir);
    const stood = new Map();
    await withEntries(projectDir, env, async ({ entries, drop }) => {
      for (const e of entries.filter((x) => pathInside(real, x.dir, { strict: true, fold: FOLD }))) {
        if (!(await isGone(e.dir))) stood.set(e.id, e.dir);
        else if (!away && !isHandedOver(e.dir)) await drop(e);
      }
    });
    if (stood.size) found.push({ projectDir, env, stood });
  }
  try { return await remove(); } finally {
    for (const { projectDir, env, stood } of found) {
      await withEntries(projectDir, env, async ({ entries, drop }) => {
        for (const e of entries) if (stood.get(e.id) === e.dir && await isGone(e.dir, { removed: true })) await drop(e);
      });
    }
  }
}
