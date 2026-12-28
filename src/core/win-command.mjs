import { win32 } from 'node:path';
import { statSync } from 'node:fs';

const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';
export const WIN_CMD_METACHAR_RE = /[&|<>^%"!]/;

const kindOf = (p) => (/\.(exe|com)$/i.test(p) ? 'exe' : /\.(cmd|bat)$/i.test(p) ? 'shim' : /\.ps1$/i.test(p) ? 'ps1' : null);
const isFileOnDisk = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

export function resolveWindowsCommand(bin, { pathEnv = '', pathext = DEFAULT_PATHEXT, isFile = isFileOnDisk } = {}) {
  const exts = String(pathext || DEFAULT_PATHEXT).split(';').filter(Boolean);
  const ordered = [...exts.filter((e) => kindOf(e) === 'exe'), ...exts.filter((e) => kindOf(e) === 'shim')];
  const dirs = String(pathEnv).split(';').map((d) => d.replace(/^"(.*)"$/, '$1')).filter(Boolean);
  const stems = /[\\/]/.test(bin) ? [bin] : dirs.map((d) => win32.join(d, bin));
  for (const stem of stems) {
    for (const ext of kindOf(bin) ? [''] : ordered) {
      const p = stem + ext;
      const kind = kindOf(p);
      if (kind && isFile(p)) return { path: p, kind };
    }
  }
  if (!kindOf(bin)) for (const stem of stems) if (isFile(`${stem}.ps1`)) return { path: `${stem}.ps1`, kind: 'ps1' };
  return null;
}
