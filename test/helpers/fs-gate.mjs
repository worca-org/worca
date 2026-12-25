// test/helpers/fs-gate.mjs — force an exact interleaving in a race test: patch one node:fs/promises (or node:fs)
// function for every ESM importer of this process (module.syncBuiltinESMExports updates the live named-import
// bindings), park a call at a chosen await, release it later. Each test file runs in its own process (node --test).
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';

const require = createRequire(import.meta.url);
const fsp = require('node:fs/promises');
const fs = require('node:fs');

/** Replace fsp[name] (or `mod`'s, node:fs; a `…Sync` one is always node:fs's) with wrap(original); returns restore(). */
export function patchFs(name, wrap, mod = name.endsWith('Sync') ? fs : fsp) {
  const orig = mod[name];
  mod[name] = wrap(orig);
  syncBuiltinESMExports();
  return () => { mod[name] = orig; syncBuiltinESMExports(); };
}

/**
 * Watches every file opened from now on whose path matches `match`: a FileHandle, and a stream made from a path.
 * `onOpen(fh)` is awaited before the one who opened it goes on (`fh`: null for a stream's).
 * @param {(file: string) => boolean} match
 * @param {(fh: import('node:fs/promises').FileHandle|null) => unknown} [onOpen]
 * @returns {{ readonly opened: number, readonly leftOpen: number, stop: () => Promise<void> }} how many were opened, how
 *   many are open now; `stop` ends the watch and closes the FileHandles among those: garbage collection closing one ends
 *   the process from Node 26 on, and the test with it (a stream's file stays the stream's)
 */
export function watchOpens(match, onOpen = () => {}) {
  const files = [];
  const unpatch = [
    patchFs('open', (orig) => async (file, ...rest) => {
      const fh = await orig(file, ...rest);
      if (match(String(file))) { files.push({ isOpen: () => fh.fd !== -1, close: () => fh.close() }); await onOpen(fh); }
      return fh;
    }),
    patchFs('open', (orig) => (file, ...rest) => {
      const done = rest.pop();
      orig(file, ...rest, async (err, fd) => {
        if (!err && match(String(file))) {
          const one = { fd, isOpen: () => one.fd !== null };
          files.push(one);
          await onOpen(null);
        }
        done(err, fd);
      });
    }, fs),
    patchFs('close', (orig) => (fd, ...rest) => {
      const one = files.find((f) => f.fd === fd);
      if (one) one.fd = null;
      return orig(fd, ...rest);
    }, fs),
  ];
  return {
    get opened() { return files.length; },
    get leftOpen() { return files.filter((f) => f.isOpen()).length; },
    async stop() {
      for (const u of unpatch) u();
      for (const f of files) if (f.isOpen()) await f.close?.();
    },
  };
}

/** Runs `fn` while every folder or file whose name `match` picks is there and cannot be opened (too many open files, say).
 *  By its name: Linux reaches it through the open folder above it (`/proc/self/fd/<fd>/<name>`), any other system by its path.
 *  `call: 'open'` for a file that cannot be read, and still can be removed. */
export async function withUnopenable(match, fn, { call = process.platform === 'linux' ? 'open' : 'lstat' } = {}) {
  const restore = patchFs(call, (orig) => async (p, ...a) => {
    if (match(basename(String(p)))) throw Object.assign(new Error(`EMFILE: open '${p}'`), { code: 'EMFILE', syscall: 'open' });
    return orig(p, ...a);
  });
  try { return await fn(); } finally { restore(); }
}

/** Runs `fn` while the disk errors for every path that `match` picks, as existsSync, statSync and lstatSync see it: they throw
 *  EIO, and existsSync, which has no other answer, says no. The awaited calls and git still get their answer. */
export async function withDiskError(match, fn) {
  const fs = require('node:fs');
  const orig = { existsSync: fs.existsSync, statSync: fs.statSync, lstatSync: fs.lstatSync };
  const fail = (p) => { throw Object.assign(new Error(`EIO: i/o error, stat '${p}'`), { code: 'EIO', syscall: 'stat' }); };
  for (const [name, real] of Object.entries(orig)) fs[name] = (p, ...a) => (!match(String(p)) ? real(p, ...a) : name === 'existsSync' ? false : fail(p));
  syncBuiltinESMExports();
  try { return await fn(); } finally { Object.assign(fs, orig); syncBuiltinESMExports(); }
}

/** Hold the FIRST fs.promises.rename whose DESTINATION matches `match` (a writeAtomic's tmp → target). */
export function gateRename(match) {
  let reached, release;
  const atGate = new Promise((r) => { reached = r; });
  const gate = new Promise((r) => { release = r; });
  let armed = true;
  const restore = patchFs('rename', (orig) => async (src, dst) => {
    if (!(armed && typeof dst === 'string' && match(dst))) return orig(src, dst);
    armed = false;
    reached();
    await gate;
    return orig(src, dst);
  });
  return { atGate, release: () => release(), restore };
}

/** Hold the FIRST fs.promises.cp whose source and destination match `match(src, dst)` (snapshotScope copying a note). */
export function gateCopy(match) {
  let reached, release;
  const atGate = new Promise((r) => { reached = r; });
  const gate = new Promise((r) => { release = r; });
  let armed = true;
  const restore = patchFs('cp', (orig) => async (src, dst, ...a) => {
    if (!(armed && match(String(src), String(dst)))) return orig(src, dst, ...a);
    armed = false;
    reached();
    await gate;
    return orig(src, dst, ...a);
  });
  return { atGate, release: () => release(), restore };
}

/** Throw `code` from the FIRST node:fs renameSync whose destination matches (writeJsonAtomic's commit). */
export function failRenameSyncOnce(match, code = 'ENOSPC') {
  const orig = fs.renameSync;
  let armed = true;
  fs.renameSync = (src, dst) => {
    if (armed && typeof dst === 'string' && match(dst)) { armed = false; throw Object.assign(new Error(`${code}: no space left on device`), { code }); }
    return orig(src, dst);
  };
  syncBuiltinESMExports();
  return () => { fs.renameSync = orig; syncBuiltinESMExports(); };
}

/** Call `fn` right AFTER the first node:fs renameSync whose destination matches (writeJsonAtomic's commit); restore(). */
export function afterRenameSyncOnce(match, fn) {
  const orig = fs.renameSync;
  let armed = true;
  fs.renameSync = (src, dst) => {
    const r = orig(src, dst);
    if (armed && typeof dst === 'string' && match(dst)) { armed = false; fn(); }
    return r;
  };
  syncBuiltinESMExports();
  return () => { fs.renameSync = orig; syncBuiltinESMExports(); };
}

/** Hold the FIRST readFile of a path matching `match`: the real read is done at once, its result is handed back only
 *  after release(). `atGate` resolves when the caller is parked there. */
export function gateRead(match) {
  let reached, release;
  const atGate = new Promise((r) => { reached = r; });
  const gate = new Promise((r) => { release = r; });
  let armed = true;
  const restore = patchFs('readFile', (orig) => async (p, ...a) => {
    if (!(armed && typeof p === 'string' && match(p))) return orig(p, ...a);
    armed = false;
    let r;
    try { r = { v: await orig(p, ...a) }; } catch (e) { r = { e }; }
    reached();
    await gate;
    if (r.e) throw r.e;
    return r.v;
  });
  return { atGate, release: () => release(), restore };
}

/** Hold the FIRST fs.promises.open of a path matching `match` (readRegularText opens this way): it opens after release(). */
export function gateOpen(match) {
  let reached, release;
  const atGate = new Promise((r) => { reached = r; });
  const gate = new Promise((r) => { release = r; });
  let armed = true;
  const restore = patchFs('open', (orig) => async (p, ...a) => {
    if (armed && match(String(p))) { armed = false; reached(); await gate; }
    return orig(p, ...a);
  });
  return { atGate, release: () => release(), restore };
}
