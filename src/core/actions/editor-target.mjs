import { realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { refusePathShape, isInside } from '../ask-files.mjs';
import { isSecretPath as isProtectedBasename } from '../secret-paths.mjs';
import { SECURE_PROTECTED_PATHS } from '../diff-anchor.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });

export async function resolveEditorFile(folder, rel, { platform = process.platform } = {}) {
  if (refusePathShape(rel) || (platform === 'win32' && rel.includes('%'))) {
    throw fail('BAD_PATH', `"${rel}" is not a path inside the run's folder.`);
  }
  if (isProtectedBasename(rel, SECURE_PROTECTED_PATHS)) {
    throw fail('PROTECTED_PATH', `"${rel}" is a protected path. Worca does not open credential files.`);
  }
  const abs = join(folder, ...rel.split('/'));
  let root; let real;
  try {
    root = await realpath(folder);
    real = await realpath(abs);
    if (!(await stat(real)).isFile()) real = null;
  } catch { real = null; }
  if (!real) throw fail('FILE_NOT_FOUND', `"${rel}" is not in the run's folder.`);
  if (!isInside(root, real, { fold: platform === 'darwin' || platform === 'win32' })) {
    throw fail('BAD_PATH', `"${rel}" leads outside the run's folder.`);
  }
  return { abs };
}
