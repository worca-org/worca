// src/core/real-folder.mjs
// Folders an agent can write in, acted on without following a link. A run's pipeline folder, its checkout and a chat's
// folder sit where an agent can rename any entry and plant a link in its place, while Worca acts there as the server's
// user (agent isolation, docker/entrypoint.sh: Linux). A path that is checked and then used can meet a link swapped in
// between, and a check of the last folder misses a link ABOVE it (`mkdir -p` goes through one without a word). So every
// folder is reached from a trusted `base` one level at a time, never through a link, and acted on through a Folder:
//  - On Linux `/proc/self/fd/<fd>` names the folder an open handle holds, wherever it is now: a name below it is looked
//    up in THAT folder (like openat), so a link swapped in above it after the check is never followed.
//  - Elsewhere (a local macOS or Windows run: the agent is the server's own OS user and could remove these files
//    itself) the path walk is accepted: `same` lstats every folder from `base` down again.
//
// LEAF MODULE: node builtins and regular-file.mjs only (run-manifest.mjs loads it).

import { closeSync, constants as fsc, lstatSync, mkdirSync, openSync, readdirSync, rmSync, rmdirSync, statSync, unlinkSync } from 'node:fs';
import { lstat, mkdir, open, readdir, readlink, rm, rmdir, stat, symlink, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { copyRegularFile } from './regular-file.mjs';

// Why: On Linux an agent is another user and can swap in a link after any check by path:
// act through the open folder's handle, never through its path again.
const FD_DIR = process.platform === 'linux' ? '/proc/self/fd' : null;   // as design/paths.mjs inFolder and folder-copy's walk
const O_FOLDER = fsc.O_RDONLY | (fsc.O_DIRECTORY ?? 0) | (fsc.O_NOFOLLOW ?? 0);
const idOf = (st) => `${st.dev}:${st.ino}`;
export const notReal = (p) => Object.assign(new Error(`${p} is not a real folder`), { code: 'ENOTDIR' });
/** Whether an open or an lstat failed because no real folder stands there: nothing, a file, a link. Any other error (too many
 *  open files, no permission, a disk that errors) says nothing about the folder: what is in it is still there. */
export const notThere = (err) => ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(err?.code);
/** existsSync for a question whose "no" ends in a removal: a disk that errors is no "no". A path that no disk can have is. */
export const mayBeThere = (p) => {
  try { statSync(p); return true; } catch (err) { return !notThere(err) && err?.code !== 'ENAMETOOLONG' && !!err?.syscall; }
};
/** Why the folder `p` could not be opened, with the path a person reads: node's own message names the `/proc/self/fd` one.
 *  `closed`: an agent took Worca's right to it away, so it is no use to try again. */
const cannotOpen = (p, err) => Object.assign(new Error(`${p} cannot be opened (${err?.code || err?.message || err})`),
  { code: err?.code, cause: err, closed: err?.code === 'EACCES' });

/** The `dev:ino` of `<base>/<parts…>` when every folder below `base` down to it is a real folder (lstat: a link is no
 *  folder), else null (missing, a link, a file). Throws when it cannot be told. `base` itself is trusted. It does not wait:
 *  a removal asks it before each of many files, and acts on the answer at once. */
function chainId(base, parts) {
  let cur = base;
  let st = null;
  try {
    st = statSync(base);
    for (const part of parts) { cur = join(cur, part); st = lstatSync(cur); if (!st.isDirectory()) return null; }
  } catch (err) { if (notThere(err)) return null; throw cannotOpen(cur, err); }
  return st.isDirectory() ? idOf(st) : null;
}

class Folder {
  constructor(base, parts, id, fh) { this.base = base; this.parts = parts; this.id = id; this.fh = fh; this.path = join(base, ...parts); }
  /** What to act on for `name` (a bare name) in this folder; '' is the folder itself. */
  at(name = '') {
    const ref = this.fh ? `${FD_DIR}/${this.fh.fd}` : this.path;
    return name ? (this.fh ? `${ref}/${name}` : join(ref, name)) : ref;
  }
  /** The path a person reads for `p` (an `at()` answer), never a `/proc/self/fd` one. */
  shown(p) {
    const s = String(p);
    const ref = this.at();
    return this.fh && (s === ref || s.startsWith(`${ref}/`)) ? join(this.path, s.slice(ref.length + 1)) : s;
  }
  /** Whether `<base>/<parts…>` is still this folder, every folder down to it real; false too when it cannot be told. It does
   *  not wait (chainId). */
  same() { try { return chainId(this.base, this.parts) === this.id; } catch { return false; } }
  async assertSame() { if (chainId(this.base, this.parts) !== this.id) throw notReal(this.path); }
  /** The real folder `name` in this one (made where missing, one level, when `create`), or null: missing (no `create`),
   *  a link, a file. Never through a link standing at `name`. Throws when it cannot be told: a folder that is there and
   *  cannot be opened is never "nothing there". */
  async child(name, { create = false, mode } = {}) {
    const parts = [...this.parts, name];
    for (let tries = 0; tries < 2; tries++) {
      if (FD_DIR) {
        let fh;
        try { fh = await open(this.at(name), O_FOLDER); }
        catch (err) {
          if (!notThere(err)) throw cannotOpen(join(this.path, name), err);
          if (err.code !== 'ENOENT' || !create || tries) return null;
        }
        if (fh) {
          try { return new Folder(this.base, parts, idOf(await fh.stat()), fh); }
          catch (err) { await fh.close().catch(() => {}); throw err; }
        }
      } else {
        const st = await lstat(this.at(name)).catch((err) => { if (notThere(err)) return null; throw cannotOpen(join(this.path, name), err); });
        if (st) return st.isDirectory() ? new Folder(this.base, parts, idOf(st), null) : null;   // its same() checks the chain
        if (!create || tries) return null;
        await this.assertSame();
      }
      // mkdir never follows a link planted at `name` (EEXIST); the open above then refuses it.
      await mkdir(this.at(name), { mode }).catch((err) => { if (err?.code !== 'EEXIST') throw err; });
    }
    return null;
  }
  /** A second handle on this folder, closed on its own. */
  async again() {
    const fh = this.fh ? await open(this.at(), fsc.O_RDONLY | (fsc.O_DIRECTORY ?? 0)) : null;
    return new Folder(this.base, this.parts, this.id, fh);
  }
  async close() { if (this.fh) await this.fh.close().catch(() => {}); }
}

/** The real folder `<base>/<parts…>`: every level below `base` a real folder, reached one level at a time (made where
 *  missing when `create`, with `mode`), else null: at one level nothing stands there, or a link or a file does. A level that
 *  cannot be opened for another reason throws. `base` itself is trusted. Close it when done. */
export async function openFolder(base, parts, { create = false, mode } = {}) {
  const none = (err) => { if (notThere(err)) return null; throw cannotOpen(base, err); };
  const fh = FD_DIR ? await open(base, fsc.O_RDONLY | (fsc.O_DIRECTORY ?? 0)).catch(none) : null;
  if (FD_DIR && !fh) return null;
  let cur;
  try {
    const st = fh ? await fh.stat() : await stat(base).catch(none);
    if (!st?.isDirectory()) return null;
    cur = new Folder(base, [], idOf(st), fh);
  } finally { if (!cur) await fh?.close().catch(() => {}); }
  for (const part of parts) {
    const next = await cur.child(part, { create, mode }).finally(() => cur.close());
    if (!next) return null;
    cur = next;
  }
  return cur;
}

/**
 * Runs `fn(folder)` in the real folder `dir`, at or below the trusted `base`: `base` and the levels below it are made
 * where missing (`create`), and a link or a file at any level below it throws (ENOTDIR), nothing made or written past it.
 * @param {string} base
 * @param {string} dir  a path at or below `base`
 * @param {(folder: Folder) => Promise<any>} fn  act on `folder.at(name)`
 * @param {{ create?: boolean, mode?: number }} [o]
 */
export async function inRealFolder(base, dir, fn, { create = true, mode } = {}) {
  const parts = relative(base, dir).split(sep).filter(Boolean);
  if (create) await mkdir(base, { recursive: true, mode });
  const folder = parts.includes('..') ? null : await openFolder(base, parts, { create, mode });
  if (!folder) throw notReal(dir);
  try { await folder.assertSame(); return await fn(folder); } finally { await folder.close(); }
}

/** What one copied tree may hold: a nest an agent makes in a second must not take the server's memory or handles. */
const TREE_MAX_DEPTH = 64;
// Why: A removal keeps one handle open per level, so a much higher limit could use up the server's open files.
const REMOVE_MAX_DEPTH = 256;
const TREE_MAX_ENTRIES = 200_000;

/**
 * Copies `name` of the folder `from` to the folder `to`: a file's bytes, a folder's tree, a link as the link it is.
 * Never reads or writes through a link, never waits on a pipe. What cannot be kept (a pipe, a file no one may read, past
 * the limits) goes to `left` as a path below `from`, and the rest is still copied. `errors` gets why.
 * @param {Folder} from
 * @param {Folder} to
 * @param {string} name
 * @param {string[]} left
 */
export async function copyTreeEntry(from, to, name, left, { rel = name, depth = 0, budget = { left: TREE_MAX_ENTRIES }, errors = [] } = {}) {
  let src = null; let dst = null;
  try {
    if (depth > TREE_MAX_DEPTH) throw notReal(rel);
    const st = await lstat(from.at(name));
    if (st.isFile()) return await copyRegularFile(from.at(name), to.at(name), { keepMode: true });
    if (st.isSymbolicLink()) {
      const target = await readlink(from.at(name));
      await rm(to.at(name), { force: true });
      return await symlink(target, to.at(name));
    }
    src = await from.child(name);
    dst = src && await to.child(name, { create: true });
    if (!dst) throw notReal(rel);
    for (const n of (await readdir(src.at())).sort()) {
      if ((budget.left -= 1) < 0) { left.push(`${rel}/${n} and what comes after it`); break; }
      await copyTreeEntry(src, dst, n, left, { rel: `${rel}/${n}`, depth: depth + 1, budget, errors });
    }
  } catch (err) { left.push(rel); errors.push(err); } finally { await src?.close(); await dst?.close(); }
  return undefined;
}

/** Windows: an indexer or a virus scanner may hold a handle for a moment, so a refused removal is tried again there; a name
 *  that is busy is anywhere. */
const heldNow = (err, tries) => tries < 3 && (process.platform === 'win32' || err?.code === 'EBUSY');
async function patient(fn) {
  for (let tries = 0; ; tries++) {
    try { return await fn(); } catch (err) { if (!heldNow(err, tries)) throw err; await sleep(100); }
  }
}
/** How often a removal lists again what a process that is ending has filled, each time after this wait: about three seconds
 *  in all, however many folders it writes in. */
const REFILL_WAIT_MS = 50;
const REFILL_ROUNDS = 60;

/**
 * Removes `name` of `folder`: a link or a file is unlinked, a folder's tree goes entry by entry through its own handle,
 * so a folder swapped for a link during the removal is never followed (a recursive `rm` by path would be). Nothing
 * standing there is fine. An entry that cannot go (or stands deeper than REMOVE_MAX_DEPTH) stays, everything else goes,
 * and the first reason is thrown at the end.
 * @param {Folder} folder
 * @param {string} name
 */
export async function removeTreeEntry(folder, name, depth = 0, rounds = { left: REFILL_ROUNDS }) {
  const gone = (err) => { if (err?.code !== 'ENOENT') throw err; return null; };
  // Through its handle a folder is itself, wherever it stands now: only a walk by path has to look at the way again.
  const still = () => (folder.fh ? null : folder.assertSame());
  const st = await lstat(folder.at(name)).catch(gone);
  if (!st) return;
  if (!st.isDirectory()) {
    await still();
    await patient(() => unlink(folder.at(name)).catch(gone));
    return;
  }
  if (depth >= REMOVE_MAX_DEPTH) throw Object.assign(new Error(`${join(folder.path, name)} is nested too deep to remove`), { code: 'ELOOP' });
  const sub = await folder.child(name);
  if (!sub) { if (await lstat(folder.at(name)).catch(gone)) throw notReal(join(folder.path, name)); return; }
  let failed = null;
  const drop = (e) => removeTreeEntry(sub, e.name, depth + 1, rounds).catch((err) => { failed ??= err; });
  // The listing said that it is no folder, and unlink follows no link. What does not go at once goes the long way.
  const dropFile = (e) => (sub.fh || sub.same() ? unlink(sub.at(e.name)).catch(() => drop(e)) : drop(e));
  try {
    for (;;) {
      const all = await readdir(sub.at(), { withFileTypes: true }).catch((err) => { throw cannotOpen(sub.path, err); });
      const files = all.filter((e) => !e.isDirectory());
      for (let i = 0; i < files.length; i += 16) await Promise.all(files.slice(i, i + 16).map(dropFile));   // a checkout holds many
      // Why: Folders one at a time: each level holds an open handle, and a tree walked in parallel takes them all.
      for (const e of all) if (e.isDirectory()) await drop(e);                                          // one handle a level
      if (failed) throw failed;
      await still();
      try { return void await patient(() => rmdir(folder.at(name)).catch(gone)); }
      catch (err) { if (err?.code !== 'ENOTEMPTY' || (rounds.left -= 1) < 0) throw err; await sleep(REFILL_WAIT_MS); }   // a process that is ending wrote one more
    }
  } finally { await sub.close(); }
}

/** The folders from `base` down to the one `dir` stands in; a `dir` that is not below `base` trusts its own parent. */
function wayTo(base, dir) {
  const rel = relative(base, dirname(dir));
  const parts = rel.split(sep).filter(Boolean);
  return parts[0] === '..' || isAbsolute(rel) ? { base: dirname(dir), parts: [] } : { base, parts };
}

/**
 * Removes `dir` with everything below it, for a folder an agent can write in (a run root, a run's folder, a chat's). It is
 * reached from `base`, the folder above it that no agent can rename an entry of, and nothing goes through a link: one on
 * the way, or put there during the removal, throws (ENOTDIR) and what it leads to stays. Nothing standing there is fine.
 * Windows, where the agent is the server's own user, uses node's own `rm`: it waits longest for a scanner's or git's hold.
 */
export async function removeFolderTree(base, dir) {
  // Why: Windows: a scanner or git may hold a file for many seconds, and only node's own rm waits that long.
  if (process.platform === 'win32') { await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); return; }
  const way = wayTo(base, dir);
  const folder = await openFolder(way.base, way.parts);
  if (!folder) { if (await lstat(dir).catch(() => null)) throw notReal(dirname(dir)); return; }
  try { await removeTreeEntry(folder, basename(dir)); } finally { await folder.close(); }
}

/** removeFolderTree for a caller that cannot wait: it holds the server, so it tries again for a moment only. */
export function removeFolderTreeSync(base, dir) {
  if (process.platform === 'win32') { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); return; }
  const way = wayTo(base, dir);
  const gone = (err) => { if (err?.code !== 'ENOENT') throw err; return null; };
  const wait = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, REFILL_WAIT_MS);
  let rounds = 6;
  const drop = (p, depth) => {
    let st; try { st = lstatSync(p); } catch (err) { return gone(err); }
    if (!st.isDirectory()) { try { return unlinkSync(p); } catch (err) { return gone(err); } }
    if (depth >= REMOVE_MAX_DEPTH) throw Object.assign(new Error(`${dir} is nested too deep to remove`), { code: 'ELOOP' });
    let fd = null;
    if (FD_DIR) { try { fd = openSync(p, O_FOLDER); } catch (err) { throw err?.code === 'ELOOP' ? notReal(dir) : err; } }
    const at = fd === null ? p : `${FD_DIR}/${fd}`;
    try {
      for (;;) {
        for (const n of readdirSync(at)) {
          if (fd === null && idOf(lstatSync(p)) !== idOf(st)) throw notReal(dir);   // by path: still the folder that was listed?
          drop(join(at, n), depth + 1);
        }
        try { return rmdirSync(p); }
        catch (err) { if (!['ENOTEMPTY', 'EBUSY'].includes(err?.code) || (rounds -= 1) < 0) return gone(err); wait(); }
      }
    } finally { if (fd !== null) closeSync(fd); }
  };
  try { inRealFolderSync(way.base, dirname(dir), (at) => drop(at(basename(dir)), 0), { create: false }); } catch (err) { gone(err); }
}

/**
 * inRealFolder for a caller that cannot wait: `fn(at)` runs with `at(name)`, what to act on for a bare name in `dir`.
 * @param {string} base
 * @param {string} dir  a path at or below `base`
 * @param {(at: (name: string) => string) => any} fn  synchronous: the folder is closed when it returns
 */
export function inRealFolderSync(base, dir, fn, { create = true, mode } = {}) {
  const parts = relative(base, dir).split(sep).filter(Boolean);
  if (parts.includes('..')) throw notReal(dir);
  if (create) mkdirSync(base, { recursive: true, mode });
  let fd = FD_DIR ? openSync(base, fsc.O_RDONLY | (fsc.O_DIRECTORY ?? 0)) : null;
  let cur = base;
  const at = (name) => (fd === null ? join(cur, name) : `${FD_DIR}/${fd}/${name}`);
  try {
    for (const part of parts) {
      const next = at(part);
      if (create) { try { mkdirSync(next, { mode }); } catch (err) { if (err?.code !== 'EEXIST') throw err; } }
      if (fd === null) { if (!lstatSync(next).isDirectory()) throw notReal(dir); cur = next; continue; }
      let deeper;
      try { deeper = openSync(next, O_FOLDER); }
      catch (err) { throw err?.code === 'ELOOP' || err?.code === 'ENOTDIR' ? notReal(dir) : err; }
      closeSync(fd);
      fd = deeper;
    }
    return fn(at);
  } finally { if (fd !== null) closeSync(fd); }
}
