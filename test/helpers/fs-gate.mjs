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
