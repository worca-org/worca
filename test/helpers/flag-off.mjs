import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const RECORDER = pathToFileURL(fileURLToPath(new URL('./import-recorder.mjs', import.meta.url))).href;
const modeOf = (st) => (process.platform === 'win32' ? null : st.mode & 0o777);

export function snapshotTree(root) {
  const out = new Map();
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      const rel = relative(root, p).split('\\').join('/');
      const st = statSync(p);
      if (e.isDirectory()) {
        out.set(rel, { sha256: null, mode: modeOf(st) });
        walk(p);
      } else {
        out.set(rel, { sha256: createHash('sha256').update(readFileSync(p)).digest('hex'), mode: modeOf(st) });
      }
    }
  };
  walk(root);
  return out;
}

export function diffTrees(a, b) {
  const diff = [];
  for (const [path, x] of a) {
    const y = b.get(path);
    if (!y) diff.push({ path, kind: 'missing' });
    else if (x.sha256 !== y.sha256) diff.push({ path, kind: 'bytes' });
    else if (x.mode !== y.mode) diff.push({ path, kind: 'mode' });
  }
  for (const path of b.keys()) if (!a.has(path)) diff.push({ path, kind: 'extra' });
  return diff.sort((p, q) => (p.path < q.path ? -1 : p.path > q.path ? 1 : 0));
}
