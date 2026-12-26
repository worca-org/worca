import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathInside } from '../fs-scope.mjs';

export function sameDir(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  try { return realpathSync.native(a) === realpathSync.native(b); } catch { return false; }
}

// Why: A link inside the root can point out of it; by its text path Ask would run a command outside.
export function insideDir(dir, root) {
  if (!dir || !root) return false;
  const real = (p) => { try { return realpathSync.native(p); } catch { return resolve(p); } };
  return pathInside(real(root), real(dir));
}
