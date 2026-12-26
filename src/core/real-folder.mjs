import { closeSync, constants as fsc, lstatSync, mkdirSync, openSync, readdirSync, rmSync, rmdirSync, statSync, unlinkSync } from 'node:fs';
import { lstat, mkdir, open, readdir, readlink, rm, rmdir, stat, symlink, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { copyRegularFile } from './regular-file.mjs';

// Why: On Linux an agent is another user and can swap in a link after any check by path:
// act through the open folder's handle, never through its path again.
const FD_DIR = process.platform === 'linux' ? '/proc/self/fd' : null;
const O_FOLDER = fsc.O_RDONLY | (fsc.O_DIRECTORY ?? 0) | (fsc.O_NOFOLLOW ?? 0);
const idOf = (st) => `${st.dev}:${st.ino}`;
export const notReal = (p) => Object.assign(new Error(`${p} is not a real folder`), { code: 'ENOTDIR' });
export const notThere = (err) => ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(err?.code);
export const mayBeThere = (p) => {
  try { statSync(p); return true; } catch (err) { return !notThere(err) && err?.code !== 'ENAMETOOLONG' && !!err?.syscall; }
};
const cannotOpen = (p, err) => Object.assign(new Error(`${p} cannot be opened (${err?.code || err?.message || err})`),
  { code: err?.code, cause: err, closed: err?.code === 'EACCES' });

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
  at(name = '') {
    const ref = this.fh ? `${FD_DIR}/${this.fh.fd}` : this.path;
    return name ? (this.fh ? `${ref}/${name}` : join(ref, name)) : ref;
  }
  shown(p) {
    const s = String(p);
    const ref = this.at();
    return this.fh && (s === ref || s.startsWith(`${ref}/`)) ? join(this.path, s.slice(ref.length + 1)) : s;
  }
  same() { try { return chainId(this.base, this.parts) === this.id; } catch { return false; } }
  async assertSame() { if (chainId(this.base, this.parts) !== this.id) throw notReal(this.path); }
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
        if (st) return st.isDirectory() ? new Folder(this.base, parts, idOf(st), null) : null;
        if (!create || tries) return null;
        await this.assertSame();
      }
      await mkdir(this.at(name), { mode }).catch((err) => { if (err?.code !== 'EEXIST') throw err; });
    }
    return null;
  }
  async openSecondHandle() {
    const fh = this.fh ? await open(this.at(), fsc.O_RDONLY | (fsc.O_DIRECTORY ?? 0)) : null;
    return new Folder(this.base, this.parts, this.id, fh);
  }
  async close() { if (this.fh) await this.fh.close().catch(() => {}); }
}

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

export async function inRealFolder(base, dir, fn, { create = true, mode } = {}) {
  const parts = relative(base, dir).split(sep).filter(Boolean);
  if (create) await mkdir(base, { recursive: true, mode });
  const folder = parts.includes('..') ? null : await openFolder(base, parts, { create, mode });
  if (!folder) throw notReal(dir);
  try { await folder.assertSame(); return await fn(folder); } finally { await folder.close(); }
}

const TREE_MAX_DEPTH = 64;
// Why: A removal keeps one handle open per level, so a much higher limit could use up the server's open files.
const REMOVE_MAX_DEPTH = 256;
const TREE_MAX_ENTRIES = 200_000;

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

const heldNow = (err, tries) => tries < 3 && (process.platform === 'win32' || err?.code === 'EBUSY');
async function patient(fn) {
  for (let tries = 0; ; tries++) {
    try { return await fn(); } catch (err) { if (!heldNow(err, tries)) throw err; await sleep(100); }
  }
}
const REFILL_WAIT_MS = 50;
const REFILL_ROUNDS = 60;

export async function removeTreeEntry(folder, name, depth = 0, rounds = { left: REFILL_ROUNDS }) {
  const gone = (err) => { if (err?.code !== 'ENOENT') throw err; return null; };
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
  const dropFile = (e) => (sub.fh || sub.same() ? unlink(sub.at(e.name)).catch(() => drop(e)) : drop(e));
  try {
    for (;;) {
      const all = await readdir(sub.at(), { withFileTypes: true }).catch((err) => { throw cannotOpen(sub.path, err); });
      const files = all.filter((e) => !e.isDirectory());
      for (let i = 0; i < files.length; i += 16) await Promise.all(files.slice(i, i + 16).map(dropFile));
      // Why: Folders one at a time: each level holds an open handle, and a tree walked in parallel takes them all.
      for (const e of all) if (e.isDirectory()) await drop(e);
      if (failed) throw failed;
      await still();
      try { return void await patient(() => rmdir(folder.at(name)).catch(gone)); }
      catch (err) { if (err?.code !== 'ENOTEMPTY' || (rounds.left -= 1) < 0) throw err; await sleep(REFILL_WAIT_MS); }
    }
  } finally { await sub.close(); }
}

function wayTo(base, dir) {
  const rel = relative(base, dirname(dir));
  const parts = rel.split(sep).filter(Boolean);
  return parts[0] === '..' || isAbsolute(rel) ? { base: dirname(dir), parts: [] } : { base, parts };
}

export async function removeFolderTree(base, dir) {
  // Why: Windows: a scanner or git may hold a file for many seconds, and only node's own rm waits that long.
  if (process.platform === 'win32') { await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); return; }
  const way = wayTo(base, dir);
  const folder = await openFolder(way.base, way.parts);
  if (!folder) { if (await lstat(dir).catch(() => null)) throw notReal(dirname(dir)); return; }
  try { await removeTreeEntry(folder, basename(dir)); } finally { await folder.close(); }
}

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
          if (fd === null && idOf(lstatSync(p)) !== idOf(st)) throw notReal(dir);
          drop(join(at, n), depth + 1);
        }
        try { return rmdirSync(p); }
        catch (err) { if (!['ENOTEMPTY', 'EBUSY'].includes(err?.code) || (rounds -= 1) < 0) return gone(err); wait(); }
      }
    } finally { if (fd !== null) closeSync(fd); }
  };
  try { inRealFolderSync(way.base, dirname(dir), (at) => drop(at(basename(dir)), 0), { create: false }); } catch (err) { gone(err); }
}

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
