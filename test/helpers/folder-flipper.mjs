import { createRequire, syncBuiltinESMExports } from 'node:module';
import { realpathSync, renameSync, symlinkSync, rmSync } from 'node:fs';
import { _testing } from '../../src/core/folder-copy.mjs';

const fspCjs = createRequire(import.meta.url)('node:fs/promises');
const fsCjs = createRequire(import.meta.url)('node:fs');

export async function withFlipper({ folder = null, target = null, paths = [] }, fn) {
  const { lstat: origLstat, open: origOpen, readlink: origReadlink } = fspCjs;
  const hit = new Set(paths.map(String)); const fdReal = new Map(); let depth = 0; let flips = 0;
  const swap = () => { if (depth++ === 0) { renameSync(folder, `${folder}-real`); symlinkSync(target, folder); flips++; } };
  const back = () => { if (--depth === 0) { rmSync(folder); renameSync(`${folder}-real`, folder); } };
  const flipped = async (p, call) => {
    const on = hit.has(String(p));
    if (on) swap();
    try { return await call(); } finally { if (on) back(); }
  };
  fspCjs.lstat = (p, ...rest) => flipped(p, () => origLstat(p, ...rest));
  fspCjs.readlink = (p, ...rest) => flipped(p, () => origReadlink(p, ...rest));
  fspCjs.open = (p, ...rest) => flipped(p, async () => {
    const fh = await origOpen(p, ...rest);
    try { fdReal.set(fh.fd, realpathSync(String(p))); } catch { fdReal.delete(fh.fd); }
    return fh;
  });
  syncBuiltinESMExports();
  const prev = process.platform === 'linux' ? null : _testing.setFdPaths({ resolve: async (fd) => fdReal.get(fd) ?? null });
  try {
    const result = await fn();
    return { result, flips };
  } finally {
    if (prev) _testing.setFdPaths(prev);
    fspCjs.lstat = origLstat; fspCjs.open = origOpen; fspCjs.readlink = origReadlink; syncBuiltinESMExports();
  }
}

export async function swappedWhileOpened({ folder, target }, fn) {
  const { open } = fspCjs; const { openSync } = fsCjs;
  let flips = 0;
  const real = (p) => { const [fd] = /^\/proc\/self\/fd\/\d+/.exec(p) ?? []; if (!fd) return p; try { return realpathSync(fd) + p.slice(fd.length); } catch { return p; } };
  const tops = [folder, realpathSync(folder)];
  const below = (p) => tops.some((top) => real(String(p)) === top || real(String(p)).startsWith(`${top}/`));
  const swap = () => { renameSync(folder, `${folder}-real`); symlinkSync(target, folder); flips++; };
  const back = () => { rmSync(folder); renameSync(`${folder}-real`, folder); };
  // Why: Two opens at once would each swap the folder and break it: the second waits for the first.
  let last = Promise.resolve();
  fspCjs.open = (p, ...rest) => {
    if (!below(p)) return open(p, ...rest);
    const run = last.then(async () => { swap(); try { return await open(p, ...rest); } finally { back(); } });
    last = run.catch(() => {});
    return run;
  };
  fsCjs.openSync = (p, ...rest) => {
    if (!below(p)) return openSync(p, ...rest);
    swap(); try { return openSync(p, ...rest); } finally { back(); }
  };
  syncBuiltinESMExports();
  try { return { result: await fn(), flips }; } finally { fspCjs.open = open; fsCjs.openSync = openSync; syncBuiltinESMExports(); }
}
