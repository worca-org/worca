import path from 'node:path';
import { pathInside, realOnDisk } from './fs-scope.mjs';

export function runFolderHosting(codeRoot, worcaHome) {
  const root = realOnDisk(codeRoot);
  const runs = realOnDisk(path.join(worcaHome, 'runs'));
  if (pathInside(runs, root)) return path.join(runs, path.relative(runs, root).split(path.sep)[0]);
  const legacy = `${path.sep}.worca-cc${path.sep}worktrees${path.sep}`;
  const at = root.indexOf(legacy);
  if (at === -1) return null;
  const rest = root.slice(at + legacy.length).split(path.sep)[0];
  return rest ? root.slice(0, at + legacy.length) + rest : null;
}
