import { createRequire, syncBuiltinESMExports } from 'node:module';
import { realpathSync, renameSync, symlinkSync, rmSync } from 'node:fs';

const fspCjs = createRequire(import.meta.url)('node:fs/promises');
const fsCjs = createRequire(import.meta.url)('node:fs');

export async function swappedWhileOpened({ folder, target }, fn) {
  const { open } = fspCjs; const { openSync } = fsCjs;
  let flips = 0;
  const real = (p) => { const [fd] = /^\/proc\/self\/fd\/\d+/.exec(p) ?? []; if (!fd) return p; try { return realpathSync(fd) + p.slice(fd.length); } catch { return p; } };
  const tops = [folder, realpathSync(folder)];
  const below = (p) => tops.some((top) => real(String(p)) === top || real(String(p)).startsWith(`${top}/`));
  const swap = () => { renameSync(folder, `${folder}-real`); symlinkSync(target, folder); flips++; };
  const back = () => { rmSync(folder); renameSync(`${folder}-real`, folder); };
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
