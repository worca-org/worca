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

import { existsSync, realpath as nodeRealpath } from 'node:fs';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { worcaHome } from './home.mjs';
import { mayBeThere, notThere, openFolder, removeTreeEntry } from './real-folder.mjs';
import { openCheckoutParent } from './mount-folder.mjs';
import { blockedGitFile, gitPlace, gitPointerIn, realFrom, worktreeEntryOf } from './git-pointer.mjs';
import { readRegularText } from './regular-file.mjs';
import { GIT_ENV_DROP, mustAnswer, runGit } from './git-run.mjs';
import { asGitWrites, pathInside, realOnDisk, respelledOnDisk } from './fs-scope.mjs';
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

/** The checkout around `projectDir` and its git folders, read from the files git itself goes by (gitPlace). null where they do
 *  not say it, and where the environment names another repository: git may know then. */
function placeOf(projectDir, gitEnv) {
  if (GIT_ENV_DROP.some((k) => (gitEnv || process.env)[k])) return null;
  try { return gitPlace(projectDir); } catch { return null; }
}

/** The realpath'd git common dir of `projectDir` (what git builds the fsmonitor socket path from), or null. Git is asked only
 *  where the disk does not say it: one archive needs it many times, and so do a new run and a merge back. */
export async function gitCommonDir(projectDir, { gitEnv = null } = {}) {
  const place = placeOf(projectDir, gitEnv);
  if (place) return place.common;
  const r = await runGit(projectDir, ['rev-parse', '--git-common-dir'], { fullEnv: gitEnv });
  const out = r.ok ? r.stdout.trim() : '';
  return out ? realpath(resolve(projectDir, out)).catch(() => null) : null;
}

/** runGit without the guard, for a call below that runs no program a repository can name: the guard would list the config again
 *  before each one while the config is new, and an archive takes the settings of a pushed branch out of it. The guard's other
 *  look stays: a pipe at a file git opens is refused, for git would wait on it. */
async function plainGit(dir, args, { gitEnv = null, timeout } = {}) {
  const held = blockedGitFile(dir);
  return held ? { ok: false, stdout: '', stderr: `${held} is not a file`, code: -1 } : runGit(dir, args, { fullEnv: gitEnv, timeout, guard: false });
}

/** The commit the local branch `branch` is at: '' when there is no such branch, null when git gives no answer. The ref alone is
 *  read, no object, so git starts nothing for it. */
export async function branchTip(projectDir, branch, { gitEnv = null, timeout } = {}) {
  const r = await plainGit(projectDir, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { gitEnv, timeout });
  return r.ok ? r.stdout.trim() : r.code === 1 ? '' : null;
}

/** Whether the repository's config may hold settings of `branch`: not when the file does not name it. Asked to remove a section
 *  that is not there, git still writes the whole file anew, and the guard then lists the config again before every later call.
 *  A name git may write another way (a quote, a letter with an accent) counts as one that is there. */
async function mayHaveBranchSettings(projectDir, branch, gitEnv) {
  if (!/^[\w./-]+$/.test(branch)) return true;
  const common = await gitCommonDir(projectDir, { gitEnv });
  const text = common && await readRegularText(join(common, 'config'), { maxBytes: 1024 * 1024 }).catch(() => null);
  return text == null || text.toLowerCase().includes(branch.toLowerCase());
}

/** Take the settings of `branch`, which is gone, out of the repository's config. */
export async function dropBranchSettings(projectDir, branch, { gitEnv = null } = {}) {
  if (await mayHaveBranchSettings(projectDir, branch, gitEnv)) await plainGit(projectDir, ['config', '--local', '--remove-section', `branch.${branch}`], { gitEnv });
}

/** Every worktree git has registered for `projectDir`: [{ dir, branch }], `branch` null when detached. Empty when git gives
 *  no answer, unless `must`: then it throws (code NO_ANSWER). */
async function registeredWorktrees(projectDir, { gitEnv = null, must = false } = {}) {
  const r = await plainGit(projectDir, ['worktree', 'list', '--porcelain'], { gitEnv });
  if (must) mustAnswer(r, projectDir);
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

/** Whether a worktree stands in the folder that git names for one: a program can leave files, and no worktree, where a person
 *  deleted it, and a worktree that lost only its `.git` is not usable before git repairs it. A folder that is there and cannot be looked into counts as one. git names a submodule's own checkout by its git
 *  folder, which has no `.git`, but a `HEAD`. */
export const holdsWorktree = (dir) => existsSync(dir) && (mayBeThere(join(dir, '.git')) || existsSync(join(dir, 'HEAD')));

/** A holder's folder for a refusal a person reads, with a way out when no worktree can be seen there: nothing here drops its
 *  entry. Twice `-f`: once is not enough for a locked one. */
export const holderText = (dir) => {
  if (holdsWorktree(dir)) return dir;
  if (existsSync(dir)) return `${dir}, a folder that has no ".git" any more (if your work is in it, run "git worktree repair" in the project; if not, move it away and try again)`;
  return `${dir}, a folder that cannot be found now (connect its disk; if you moved it, run "git worktree repair" with its new path in the project; if it is gone for good, "git worktree remove -f -f" with the old one)`;
};

/**
 * The path of the worktree that currently has `branch` checked out, or null. Used to detect the
 * "branch already in use" conflict before a reuse `worktree add` (M2). Throws (code NO_ANSWER) when git did not say:
 * a caller whose next step is git's own check may read that as null.
 */
export async function worktreePathForBranch(projectDir, branch) {
  return (await registeredWorktrees(projectDir, { must: true })).find((w) => w.branch === branch)?.dir ?? null;
}

/** `p` as git stores it: spelled its way (asGitWrites), and links resolved as far as the path still exists. A caller may name the folder through one (macOS
 *  /var, a linked Worca home), and its own folder may be gone with some of those above it. The name itself is never followed. */
async function realAsFar(p, realOf = realpath) {
  const rest = [basename(p)];
  for (let up = dirname(p); ; up = dirname(up)) {
    const real = await realOf(up).catch(() => null);
    if (real || up === dirname(up)) return asGitWrites(join(real || up, ...rest));
    rest.unshift(basename(up));
  }
}

/** The ways git can have the folder `p` of Worca's own: as given, and with the links resolved, either as it stands on the disk
 *  or, like Node's own walk, in the letter case it was typed in. */
const waysOf = (p) => Promise.all([resolve(p), realAsFar(resolve(p)), realAsFar(resolve(p), promisify(nodeRealpath))]);

/** Whether a file of an entry could not be read, though it may be there: what it says is not known then. An error of our own
 *  readers (a pipe, a file that is too large) has no `syscall`: that one is damaged. */
const unread = (err) => !!err?.syscall && !notThere(err);

/** The folder the entry `id` says its worktree is in, or null: half made, or damaged, so not known to be anyone's. Throws when
 *  it cannot be read now. */
async function entryDir(folder, id) {
  const admin = await folder.child(id);
  if (!admin) return null;
  try {
    // The path of the worktree's `.git` file; from the entry itself in a repository with relative worktree paths.
    const text = (await readRegularText(admin.at('gitdir'), ENTRY_FILE)).replace(/\r?\n$/, '');
    return text && basename(text) === '.git' ? asGitWrites(dirname(resolve(admin.path, text))) : null;
  } catch (err) { if (unread(err)) throw err; return null; } finally { await admin.close(); }
}

/** Whether the worktree of the entry `e` is in one of the real folders `roots`: as git has its path, or as that path stands on
 *  the disk. An agent can type it in other letter case, and git writes that down, with the links resolved. A link that is on the
 *  way now is never followed: behind it is not where the worktree was made, which may be a person's folder. */
function standsIn(roots, e) {
  const holds = (dir, fold = FOLD) => roots.some((r) => pathInside(r, asGitWrites(dir), { strict: true, fold }));
  if (holds(e.dir)) return true;
  const there = holds(e.dir, true) ? respelledOnDisk(e.dir) : null;   // no other one is looked at: a person's can be on a disk that does not answer
  return !!there && holds(there);
}

/** Runs `fn({ top, folder, entries, drop, letGo })` over `<common dir>/worktrees`, reached without following a link: `entries` is
 *  [{ id, dir }], `dir` the folder the entry says its worktree is in, `drop(entry)` takes one away, and `letGo(entry)` does it
 *  for a worktree that somebody else took from there (`theirs`: a person had made it). `top`: the checkout that `projectDir` is
 *  in, null when the disk does not say. Best effort: nothing when the repository has no such folder, or one that cannot be
 *  read, and never a throw. An entry that stays leaves git's own refusal for whoever needs the branch or the path.
 *  @returns {Promise<boolean>} whether `fn` saw every entry; false when some could not be read, or `fn` threw */
async function withEntries(projectDir, gitEnv, fn) {
  const place = projectDir ? placeOf(projectDir, gitEnv) : null;
  const common = place?.common ?? (projectDir && await gitCommonDir(projectDir, { gitEnv }));
  if (!common) return false;
  let folder;
  try { folder = await openFolder(common, ['worktrees']); } catch { return false; }
  if (!folder) return missing(join(common, 'worktrees'));
  let all = true;
  // Read once more first: git gives a freed name to the next worktree it makes.
  const drop = async (e) => { if (await entryDir(folder, e.id) === e.dir) await removeTreeEntry(folder, e.id).catch(() => {}); };
  // A person may have moved it, with commits that only its branch has: an entry whose branch cannot be noted stays.
  const letGo = async (e, { theirs = false } = {}) => {
    if (theirs || isHandedOver(e.dir)) {
      const at = (await registeredWorktrees(projectDir, { gitEnv })).find((w) => same(w.dir, e.dir));
      if (!at) return;
      for (const name of [at.branch, ...await pausedBranches(await folder.child(e.id))].filter(Boolean)) noteFreedBranch(common, name, e.dir);
    }
    await drop(e);
  };
  const alone = (fn) => (...args) => fn(...args).catch(() => {});   // one that cannot be read now stays, and the others are not held up
  try {
    const entries = [];
    for (const e of await readdir(folder.at(), { withFileTypes: true })) {
      const dir = e.isDirectory() ? await entryDir(folder, e.name).catch(() => { all = false; return null; }) : null;
      if (dir) entries.push({ id: e.name, dir });
    }
    await fn({ top: place && asGitWrites(place.top), folder, entries, drop: alone(drop), letGo: alone(letGo) });
  } catch { all = false; /* what is not known stays */ } finally { await folder.close(); }
  return all;
}

/** Only a plain "not there" counts: a disk that errors is not an empty one. */
const missing = (p) => lstat(p).then(() => false, (err) => err?.code === 'ENOENT' || err?.code === 'ENOTDIR');
/** Whether the worktree is no longer in `dir`, a folder of Worca's own: no `.git` stands there. `removed`: Worca just removed
 *  it, so a link that stands there now is not it, whatever it leads to. */
export const isGone = async (dir, { removed = false } = {}) => await missing(join(dir, '.git'))
  || (removed && await lstat(dir).then((st) => st.isSymbolicLink(), () => false));

/** Whether a worktree that a person had made at `dir` was deleted by hand: nothing is there, and the folder it stood in is
 *  there with something else in it. That folder missing too, or with nothing but hidden files (macOS leaves some), can be where
 *  a disk goes that is not connected; so can one that has only other disks in it, or a link (macOS keeps one to the start disk
 *  in /Volumes). In the project's own checkout `top` people keep worktrees, not disks: a folder there may be missing or empty,
 *  and all of them up to `top` are looked through. On another disk than the repository a folder says nothing: a box that shows
 *  Worca one project makes the folders above it, and another disk can be connected at the place of the first. Nor does one behind
 *  a link: git wrote the path of the worktree down with its links resolved, so the link came later and leads to another folder.
 *  And a worktree that was only renamed, or a folder above it, or that was moved up there, still names `entry`, its git folder. */
async function deletedByHand(dir, entry, top) {
  if (!(await missing(dir)) || !respelledOnDisk(dir)) return false;
  try {
    const own = await realpath(entry);
    const { dev } = await stat(own);
    const isIt = (at) => readRegularText(join(at, '.git'), { ...ENTRY_FILE, follow: true }).then((text) => {
      const p = gitPointerIn(text);
      // A relative one leads nowhere once its worktree stands higher or deeper than before: its end still names the entry.
      return (!isAbsolute(p) && basename(dirname(p)) === 'worktrees' && basename(p) === basename(own)) || same(realFrom(at, p), own);
    }).catch(() => false);   // none there, or its git folder is gone
    let others = false;
    for (let up = dirname(dir); ; up = dirname(up)) {
      const inside = pathInside(top, up, { strict: true, fold: FOLD });   // one typed in other letter case counts as outside: less goes there
      if (inside && await missing(up)) continue;
      if ((await stat(up)).dev !== dev) return false;
      const below = relative(up, dir).split(sep).slice(1);
      others ||= !inside && pathInside(top, up, { fold: FOLD });
      let empty = true;
      for (const name of await readdir(up)) {
        const at = join(up, name);
        for (let i = 0; i <= below.length; i++) if (await isIt(join(at, ...below.slice(i)))) return false;
        if (name.startsWith('.')) continue;
        empty = false;
        others ||= await lstat(at).then((st) => st.dev === dev && !st.isSymbolicLink(), () => false);
      }
      if (!inside || !(empty || others)) return others;
    }
  } catch { return false; }
}

/** What only the entry of a worktree has: what a person is in the middle of there, the message of a merge, a cherry-pick or a
 *  revert that is not committed yet, and the repositories of its submodules, with every commit made in them. */
const ONLY_THERE = ['rebase-merge', 'rebase-apply', 'sequencer', 'MERGE_MSG', 'BISECT_LOG', 'modules'];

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
 *  meanwhile, yet keeps them. A rebase can move more than its own (`--update-refs`). Closes `admin`; none when it is null.
 *  Throws when they cannot be read now. */
async function pausedBranches(admin) {
  if (!admin) return [];
  const read = async (state, file) => {
    const sub = state ? await admin.child(state) : admin;
    if (!sub) return [];
    try { return (await readRegularText(sub.at(file), ENTRY_FILE)).split(/\r?\n/); } catch (err) { if (unread(err)) throw err; return []; } finally { if (state) await sub.close(); }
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
    const seen = await withEntries(projectDir, gitEnv, async ({ folder, entries }) => {
      for (const e of entries) if (!holder && (await pausedBranches(await folder.child(e.id))).includes(branch)) holder = e.dir;
    });
    if (!seen && !holder) throw new Error("the repository's worktrees could not all be read");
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
 * path again until the entry goes. One found by `branch` counts only when the whole folder is missing. In Worca's own folders
 * `among` narrows that to the worktrees at these paths. Anywhere else it is a person's: it must have been deleted by hand
 * (deletedByHand), and one in the middle of a rebase, a merge or a bisect, or with a submodule, stays (ONLY_THERE).
 * A folder that is there is never touched, and a locked registration stays, unless Worca itself removed the folder (`removed`).
 * Nothing goes while one of Worca's own folders cannot be listed. `stood`: the worktree was at `dir` until Worca removed it,
 * so nobody has moved it.
 */
export async function forgetGoneWorktrees(projectDir, { dir = null, branch = null, among = null, removed = false, stood = false, gitEnv = null } = {}) {
  if (!projectDir || !(dir || branch)) return;
  gitEnv = copyEnvOr(projectDir, gitEnv);
  const own = await ownFolders(projectDir);
  if (own.away) return;
  const isAt = (paths, e) => paths.some((p) => same(e.dir, p));
  const at = dir ? await waysOf(dir) : [];
  const only = among && (await Promise.all(among.map(waysOf))).flat();
  const isOurs = (e) => standsIn(own.real, e);
  await withEntries(projectDir, gitEnv, async ({ top, folder, entries, drop, letGo }) => {
    let listed = null;
    // The entry's HEAD says it without git, but for a repository with another store for its refs.
    const holds = async (e) => {
      const head = (await readRegularText(folder.at(`${e.id}${sep}HEAD`), ENTRY_FILE).catch(() => '')).trim();
      const on = /^(?:ref:\s*refs\/heads\/(?!\.invalid$)(.+)|[0-9a-f]{40,64})$/.exec(head);
      if (on) return on[1] === branch;
      return (listed ??= await registeredWorktrees(projectDir, { gitEnv })).some((w) => w.dir === e.dir && w.branch === branch);
    };
    for (const e of entries) {
      const here = isAt(at, e);
      const theirs = !here && !isOurs(e);
      if (!here && !theirs && only && !isAt(only, e)) continue;
      if (!here && !(branch && await holds(e)) && (theirs || !branch || !(await folder.child(e.id).then(pausedBranches).catch(() => [])).includes(branch))) continue;
      if (!(await (here ? isGone(e.dir, { removed }) : theirs ? deletedByHand(e.dir, folder.at(e.id), top) : missing(e.dir)))) continue;
      if (!(here && removed) && await isLocked(folder, e.id)) continue;
      if (theirs && !(await Promise.all(ONLY_THERE.map((f) => missing(folder.at(`${e.id}${sep}${f}`))))).every(Boolean)) continue;
      await (here && stood ? drop(e) : letGo(e, { theirs }));
    }
  });
}

/**
 * Drops the registration of the worktree Worca was making at `dir` when something else took its place. Not the one that what
 * stands there now has as its own, and only while it has no index: git had put no files in it yet. It stays when what stands
 * there cannot be looked at.
 */
export async function forgetHalfMade(projectDir, dir, { gitEnv = null } = {}) {
  const at = await waysOf(dir);
  let stands;
  try {
    const parent = await openCheckoutParent(dir);
    stands = parent && await parent.child(basename(dir)).finally(() => parent.close());
  } catch { return; }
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
  const own = real && (respelledOnDisk(real) ?? real);   // not where a link that an agent put at `root` leads: that goes, not what is there
  const goesToo = (p) => pathInside(root, p, { fold: FOLD }) || pathInside(own, realOnDisk(p), { fold: FOLD });
  for (const projectDir of real ? new Set(projectDirs.filter((p) => p && !goesToo(p))) : []) {
    const env = copyEnvOr(projectDir, gitEnv);
    const { away } = await ownFolders(projectDir);
    const stood = new Map();
    await withEntries(projectDir, env, async ({ entries, drop }) => {
      for (const e of entries.filter((x) => standsIn([real], x))) {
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
