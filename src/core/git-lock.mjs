// A git killed while it holds a lock (SIGKILL — a timeout, an OOM kill, a crashed agent tool —
// skips git's own cleanup) leaves the lock file behind, and every later git that needs it fails
// with "File exists" until someone removes it. Left alone, one such leftover silently breaks the
// per-step staging for the rest of a run and then the teardown commit (pipeline 25d78e23).
// `git commit` holds index.lock until after it has moved the branch, and moving the branch takes
// HEAD.lock and the branch's ref lock too, so a commit killed at that point leaves all three.
// The reftable ref backend (extensions.refStorage=reftable) locks reftable/tables.list.lock instead
// of HEAD and ref lock files; it is out of scope: its leftover is not cleared here.
import { rmSync } from 'node:fs';
import { stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { withGitConfig } from './git-guard.mjs';
import { gitPlace } from './git-pointer.mjs';
import { runGit } from './git-run.mjs';
import { copyRegularFile } from './regular-file.mjs';

// git writes a lock once, when it takes it, so the mtime is the lock's age, not its last
// activity. No git that worca or an agent runs should hold one this long; the one known
// exception is a `git commit` whose pre-commit hook runs longer than this (index.lock).
// The branch ref lock and packed-refs.lock live in the common git folder, so another run's
// commit in another worktree may hold the very same file right now: the age keeps that safe
// too, since a live git holds a ref lock for milliseconds, never for this long.
export const STALE_INDEX_LOCK_MS = 10 * 60_000;

// No guard: symbolic-ref and rev-parse run no program a repository can name, and a checkout whose config the guard
// refuses keeps its stale locks for good if it reads as "no checkout here".
async function gitOut(cwd, args) {
  const r = await runGit(cwd, args, { kill: 'close', guard: false });
  return r.ok ? r.stdout : null;
}

/**
 * The checkout's lock paths, each with the kind its note names. `--git-path` maps each one to its
 * folder: index.lock and HEAD.lock to the checkout's own gitdir (.git/worktrees/<n>/ for a linked
 * worktree), the branch ref and packed-refs locks to the common .git. A detached HEAD has no branch,
 * so no ref lock is checked.
 */
async function gitLockPaths(cwd) {
  const ref = (await gitOut(cwd, ['symbolic-ref', '-q', 'HEAD']))?.trim();
  const locks = [['index', 'index.lock'], ['HEAD', 'HEAD.lock'],
    ...(ref ? [['branch ref', `${ref}.lock`]] : []), ['packed-refs', 'packed-refs.lock']];
  const out = await gitOut(cwd, ['rev-parse', ...locks.flatMap(([, name]) => ['--git-path', name])]);
  const paths = out === null ? [] : out.split('\n').slice(0, locks.length);
  if (paths.length !== locks.length || paths.some((p) => !p)) return [];
  return locks.map(([kind], i) => ({ kind, path: resolve(cwd, paths[i]) }));
}

/**
 * Remove every stale lock of the checkout: index.lock, HEAD.lock, the checked-out branch's ref lock
 * and packed-refs.lock. Call it after a git that writes the index or moves the branch failed; it reads
 * the locks from disk rather than git's (localized) error text. Returns `{ kind, path, ageMs }` for
 * each lock it removed, so the caller should retry when the list is not empty; a lock young enough
 * that a live git may own it is kept.
 * @param {string} cwd
 * @param {{maxAgeMs?:number}} [opts]
 * @returns {Promise<Array<{kind:string, path:string, ageMs:number}>>}
 */
export async function clearStaleGitLocks(cwd, { maxAgeMs = STALE_INDEX_LOCK_MS } = {}) {
  const removed = [];
  for (const { kind, path } of await gitLockPaths(cwd)) {
    let st;
    try { st = await stat(path); } catch { continue; }
    const ageMs = Date.now() - st.mtimeMs;
    if (ageMs < maxAgeMs) continue;
    // A live git could replace the lock between the stat and the unlink; the window is a few
    // microseconds against a lock nobody has touched for STALE_INDEX_LOCK_MS.
    try { await unlink(path); } catch (err) { if (err.code !== 'ENOENT') continue; }
    removed.push({ kind, path, ageMs });
  }
  return removed;
}

const held = new Set();   // what onIndexCopy has made and not yet taken away: [index.lock, the copy]
const letGo = (files) => { held.delete(files); for (const file of files) try { rmSync(file, { force: true }); } catch { /* best effort */ } };
// A server that stops in the middle of it would leave the checkout locked for every git.
process.on('exit', () => { for (const files of held) letGo(files); });

/**
 * Runs `work(env)` with a copy of the index of the checkout `dir`, at the new path `copy` meanwhile: whatever git stages with
 * that `env`, the checkout's own index stays as it is. The index is held as git holds it, by index.lock, so no other git
 * stages or commits in between. Answers what `work` does (a result object, or a throw), with the stale locks that had to go
 * first in `clearedLocks`; `{ ok: false, step: 'add', message }` when another git holds the index or it cannot be copied,
 * and then `work` did not run. Where no checkout is, `env` is null: git says so itself.
 */
export async function onIndexCopy(dir, copy, work) {
  let index;
  try { index = join(gitPlace(dir).gitDir, 'index'); } catch { return work(null); }
  const lock = `${index}.lock`;
  const hold = () => writeFile(lock, '', { flag: 'wx' }).then(() => null, (err) => err);
  let failed = await hold();
  const cleared = failed?.code === 'EEXIST' ? await clearStaleGitLocks(dir) : [];
  if (cleared.length) failed = await hold();
  const said = (res) => (cleared.length ? { ...res, clearedLocks: [...cleared, ...(res.clearedLocks ?? [])] } : res);
  const refused = (message) => said({ ok: false, step: 'add', message, fromStderr: false });
  if (failed) return refused(failed.code === 'EEXIST' ? `another git is at work there, it holds ${lock}` : failed.message);
  const mine = [lock, copy];
  held.add(mine);
  try {
    try {
      await copyRegularFile(index, copy, { keepTime: true, follow: true, exclusive: true });
    } catch (err) { if (err.code !== 'ENOENT') return refused(err.message); }   // no index: git starts with an empty one
    // A split index names a file that its copy would share, and git may delete that one when it writes the copy.
    return said(await work(withGitConfig({ ...process.env, GIT_INDEX_FILE: copy }, [['core.splitIndex', 'false']])));
  } finally { letGo(mine); }
}

/** The error (GIT_BUSY) for a git that failed because another one holds a lock, by what it printed (`text`); null for any
 *  other failure. It says what to do: nothing was changed, and the same call works once the lock is gone. */
export function gitBusyError(text) {
  const lock = /Unable to create '([^'\n]+\.lock)': File exists/.exec(String(text ?? ''))?.[1];
  return lock ? Object.assign(new Error(`Another git is at work there: it holds ${lock}. Try again when it is done. If no git is running, delete that file.`), { code: 'GIT_BUSY' }) : null;
}

/** The run warning / audit line for one lock clearStaleGitLocks removed. */
export function staleGitLockNote({ kind, path, ageMs }) {
  return `removed a stale git ${kind} lock (${Math.round(ageMs / 60_000)} min old, left by a killed git process): ${path}`;
}
