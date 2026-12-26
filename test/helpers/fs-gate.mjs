import { createRequire, syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';

const require = createRequire(import.meta.url);
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const { lstatSync } = fs;

export function patchFs(name, wrap, mod = name.endsWith('Sync') ? fs : fsp) {
  const orig = mod[name];
  mod[name] = wrap(orig);
  syncBuiltinESMExports();
  return () => { mod[name] = orig; syncBuiltinESMExports(); };
}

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

export function watchPipeOpens(beforeOpen = () => {}) {
  const waits = [];
  const undo = patchFs('openSync', (orig) => (p, flags, ...a) => {
    beforeOpen(String(p));
    if (lstatSync(p, { throwIfNoEntry: false })?.isFIFO() && !(flags & fs.constants.O_NONBLOCK)) {
      waits.push(basename(String(p)));
      throw new Error(`an open of ${p} would wait for ever`);
    }
    return orig(p, flags, ...a);
  });
  return { waits, undo };
}

export async function withUnopenable(match, fn, { call = process.platform === 'linux' ? 'open' : 'lstat' } = {}) {
  const restore = patchFs(call, (orig) => async (p, ...a) => {
    if (match(basename(String(p)))) throw Object.assign(new Error(`EMFILE: open '${p}'`), { code: 'EMFILE', syscall: 'open' });
    return orig(p, ...a);
  });
  try { return await fn(); } finally { restore(); }
}

export async function withDiskError(match, fn) {
  const fs = require('node:fs');
  const orig = { existsSync: fs.existsSync, statSync: fs.statSync, lstatSync: fs.lstatSync };
  const fail = (p) => { throw Object.assign(new Error(`EIO: i/o error, stat '${p}'`), { code: 'EIO', syscall: 'stat' }); };
  for (const [name, real] of Object.entries(orig)) fs[name] = (p, ...a) => (!match(String(p)) ? real(p, ...a) : name === 'existsSync' ? false : fail(p));
  syncBuiltinESMExports();
  try { return await fn(); } finally { Object.assign(fs, orig); syncBuiltinESMExports(); }
}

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
