// Why: Never git worktree prune or remove --force: prune drops a person's worktrees on a disk
// that is away, remove empties whatever a link at the path leads to.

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

// Why: Git in the test copy of a project needs the guarded env: an agent can write its config and hooks.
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

// Why: Unguarded: only for git calls that run no program a repository's config or hooks can name.
async function plainGit(dir, args, { gitEnv = null, timeout } = {}) {
  const held = blockedGitFile(dir);
  return held ? { ok: false, stdout: '', stderr: `${held} is not a file`, code: -1 } : runGit(dir, args, { fullEnv: gitEnv, timeout, guard: false });
}

// Why: null is no answer, not a missing branch: Archive would take the branch for gone.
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
    // Why: Git prints / on Windows too: without resolve() no path here equals the folder it names.
    if (line.startsWith('worktree ')) out.push({ dir: asGitWrites(resolve(line.slice('worktree '.length).trim())), branch: null });
    else if (line.startsWith('branch ') && out.length) out[out.length - 1].branch = shortBranch(line.slice('branch '.length));
  }
  return out;
}
const shortBranch = (ref) => ref.trim().replace(/^refs\/heads\//, '');

// Why: git lists a submodule's own checkout by its git folder, which has no .git:
// Worca would tell a person to move that repository away.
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

// Why: The last name is never resolved: an agent can put a link to a person's folder there.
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

// Why: An unread file says nothing: taken for empty, a branch somebody still needs would be deleted.
const unread = (err) => !!err?.syscall && !notThere(err);

/** The folder the entry `id` says its worktree is in, or null: half made, or damaged, so not known to be anyone's. Throws when
 *  it cannot be read now. */
async function entryDir(folder, id) {
  const admin = await folder.child(id);
  if (!admin) return null;
  try {
    // Why: With relative worktree paths git writes this one as seen from the entry's own folder.
    const text = (await readRegularText(admin.at('gitdir'), ENTRY_FILE)).replace(/\r?\n$/, '');
    return text && basename(text) === '.git' ? asGitWrites(dirname(resolve(admin.path, text))) : null;
  } catch (err) { if (unread(err)) throw err; return null; } finally { await admin.close(); }
}

// Why: A link on the way now is not followed: behind it may be a person's folder.
function standsIn(roots, e) {
  const holds = (dir, fold = FOLD) => roots.some((r) => pathInside(r, asGitWrites(dir), { strict: true, fold }));
  if (holds(e.dir)) return true;
  // Why: Look up only these on the disk: a person's worktree can be on one that never answers.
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
  // Why: Read again: git gives a freed entry name to the next worktree it makes.
  const drop = async (e) => { if (await entryDir(folder, e.id) === e.dir) await removeTreeEntry(folder, e.id).catch(() => {}); };
  // Why: Commits made there may be only on its branch: an entry whose branch cannot be noted stays.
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

// Why: Only these two codes mean gone: a disk that errors would cost a person their worktree's entry.
const missing = (p) => lstat(p).then(() => false, (err) => err?.code === 'ENOENT' || err?.code === 'ENOTDIR');
/** Whether the worktree is no longer in `dir`, a folder of Worca's own: no `.git` stands there. `removed`: Worca just removed
 *  it, so a link that stands there now is not it, whatever it leads to. */
export const isGone = async (dir, { removed = false } = {}) => await missing(join(dir, '.git'))
  || (removed && await lstat(dir).then((st) => st.isSymbolicLink(), () => false));

// Why: In doubt the answer is no: a disk that is not connected, a link or a moved worktree looks just
// like a deleted one, and without its entry a person's branch can be deleted.
async function deletedByHand(dir, entry, top) {
  if (!(await missing(dir)) || !respelledOnDisk(dir)) return false;
  try {
    const own = await realpath(entry);
    const { dev } = await stat(own);
    const isIt = (at) => readRegularText(join(at, '.git'), { ...ENTRY_FILE, follow: true }).then((text) => {
      const p = gitPointerIn(text);
      // Why: A relative pointer breaks once the worktree stands higher or deeper; its end still names the entry.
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

// Why: Only the entry holds these: a paused rebase, a merge message, the commits made in submodules.
const ONLY_THERE = ['rebase-merge', 'rebase-apply', 'sequencer', 'MERGE_MSG', 'BISECT_LOG', 'modules'];

// Why: away: a disk that is not mounted hides checkouts, so one that is not seen may still be there.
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

// Why: During a rebase or bisect git lists a worktree as detached, yet it goes back to its branch.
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

// Why: An entry with an index had files put in it: only one without is the half-made checkout.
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
        // Why: A checkout that a person moved looks gone too: its entry is what makes it work again.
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
