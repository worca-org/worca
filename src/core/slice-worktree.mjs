import { rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { copyRegularFile } from './regular-file.mjs';

export const ABSENT = 'absent';
const absentOr = (id) => (/^0+$/.test(id) ? ABSENT : id);
const EMPTY_BLOBS = ['e69de29bb2d1d6434b8b29ae775ad8c2e48c5391', '473a0f4c3be8a93681a267e3b1e9a7dcda1185436fe141f7749120a303721813'];

export async function worktreeTree(git, dir, excludes = []) {
  const idx = await git(['rev-parse', '--git-path', 'index']);
  if (!idx.ok || !idx.stdout.trim()) return null;
  const real = idx.stdout.trim();
  const realPath = isAbsolute(real) ? real : join(dir, real);
  const tmp = `${realPath}.worca-slice-${randomBytes(6).toString('hex')}`;
  try {
    await copyRegularFile(realPath, tmp, { keepTime: true }).catch((err) => { if (err?.code !== 'ENOENT') throw err; });
    // Why: Staging in the real index would change the run's own and race a parallel task for its lock.
    const env = { GIT_INDEX_FILE: tmp };
    const add = await git(excludes.length ? ['add', '-A', '--', '.', ...excludes] : ['add', '-A'], { env });
    if (!add.ok) return null;
    const tree = await git(['write-tree'], { env });
    return tree.ok && tree.stdout.trim() ? tree.stdout.trim() : null;
  } catch {
    return null;
  } finally {
    await rm(tmp, { force: true }).catch(() => {});
  }
}

export async function treeChanges(git, before, after) {
  if (before === after) return [];
  const res = await git(['diff-tree', '-r', '-z', '--no-renames', before, after]);
  if (!res.ok) return null;
  const parts = res.stdout.split('\0');
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i].replace(/^:/, '').split(' ');
    if (meta.length < 5) break;
    out.push([parts[i + 1], absentOr(meta[2]), absentOr(meta[3])]);
  }
  return out;
}

export async function idsAt(git, tree, paths) {
  if (!paths.length) return new Map();
  const res = await git(['--literal-pathspecs', 'ls-tree', '-r', '-z', '--full-tree', tree, '--', ...paths]);
  if (!res.ok) return null;
  const ids = new Map();
  for (const line of res.stdout.split('\0')) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const [, , id] = line.slice(0, tab).split(' ');
    ids.set(line.slice(tab + 1), id);
  }
  return ids;
}

export function workLost(changes, earlier, current) {
  for (const [key, list] of Object.entries(changes || {})) {
    for (const [path, , after] of list) {
      const now = current.get(key)?.get(path) ?? ABSENT;
      if (now !== absentOr(after) && earlier.get(key)?.get(path)?.has(now)) return true;
    }
  }
  return false;
}

export function earlierContents(rows) {
  const earlier = new Map();
  for (const row of rows) {
    for (const [key, list] of Object.entries(row.worktree || {})) {
      if (!earlier.has(key)) earlier.set(key, new Map());
      const paths = earlier.get(key);
      for (const [path, recorded] of list) {
        const before = absentOr(recorded);
        if (!paths.has(path)) paths.set(path, new Set());
        paths.get(path).add(before);
        if (before === ABSENT) for (const id of EMPTY_BLOBS) paths.get(path).add(id);
      }
    }
  }
  return earlier;
}
