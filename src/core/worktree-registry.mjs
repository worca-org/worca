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

function placeOf(projectDir, gitEnv) {
  if (GIT_ENV_DROP.some((k) => (gitEnv || process.env)[k])) return null;
  try { return gitPlace(projectDir); } catch { return null; }
}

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

async function mayHaveBranchSettings(projectDir, branch, gitEnv) {
  if (!/^[\w./-]+$/.test(branch)) return true;
  const common = await gitCommonDir(projectDir, { gitEnv });
  const text = common && await readRegularText(join(common, 'config'), { maxBytes: 1024 * 1024 }).catch(() => null);
  return text == null || text.toLowerCase().includes(branch.toLowerCase());
}

export async function dropBranchSettings(projectDir, branch, { gitEnv = null } = {}) {
  if (await mayHaveBranchSettings(projectDir, branch, gitEnv)) await plainGit(projectDir, ['config', '--local', '--remove-section', `branch.${branch}`], { gitEnv });
}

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

export const holderText = (dir) => {
  if (holdsWorktree(dir)) return dir;
  if (existsSync(dir)) return `${dir}, a folder that has no ".git" any more (if your work is in it, run "git worktree repair" in the project; if not, move it away and try again)`;
  return `${dir}, a folder that cannot be found now (connect its disk; if you moved it, run "git worktree repair" with its new path in the project; if it is gone for good, "git worktree remove -f -f" with the old one)`;
};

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

const waysOf = (p) => Promise.all([resolve(p), realAsFar(resolve(p)), realAsFar(resolve(p), promisify(nodeRealpath))]);

// Why: An unread file says nothing: taken for empty, a branch somebody still needs would be deleted.
const unread = (err) => !!err?.syscall && !notThere(err);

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
  const there = holds(e.dir, true) ? respelledOnDisk(e.dir) : null;
  return !!there && holds(there);
}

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
  const alone = (fn) => (...args) => fn(...args).catch(() => {});
  try {
    const entries = [];
    for (const e of await readdir(folder.at(), { withFileTypes: true })) {
      const dir = e.isDirectory() ? await entryDir(folder, e.name).catch(() => { all = false; return null; }) : null;
      if (dir) entries.push({ id: e.name, dir });
    }
    await fn({ top: place && asGitWrites(place.top), folder, entries, drop: alone(drop), letGo: alone(letGo) });
  } catch { all = false; } finally { await folder.close(); }
  return all;
}

// Why: Only these two codes mean gone: a disk that errors would cost a person their worktree's entry.
const missing = (p) => lstat(p).then(() => false, (err) => err?.code === 'ENOENT' || err?.code === 'ENOTDIR');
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
    }).catch(() => false);
    let others = false;
    for (let up = dirname(dir); ; up = dirname(up)) {
      const inside = pathInside(top, up, { strict: true, fold: FOLD });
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
  const all = await registeredWorktrees(projectDir, { gitEnv });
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

async function isLocked(folder, id) {
  const lock = folder.at(`${id}${sep}locked`);
  return !(await missing(lock)) && (await readRegularText(lock, ENTRY_FILE).catch(() => '')).trim() !== 'initializing';
}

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

export async function removingWorktreesIn(root, projectDirs, remove, { gitEnv = null } = {}) {
  const found = [];
  const real = root && await realAsFar(resolve(root));
  const own = real && (respelledOnDisk(real) ?? real);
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
