// src/core/dir-bytes.mjs — the bytes in a folder tree (links are never followed). Shared by the workflow-test copies
// and the plugin storage report.
import { readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';

/** D60: the bytes in a checkout after its setup. Links and junctions are never followed. null past `maxEntries`. */
export async function dirBytes(dir, { maxEntries = 300_000 } = {}) {
  let bytes = 0;
  let seen = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let names;
    try { names = await readdir(d); } catch { continue; }
    for (const name of names) {
      seen += 1;
      if (seen > maxEntries) return null;
      const p = join(d, name);
      let st;
      try { st = await lstat(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;   // Node reports a Windows junction as a link too
      if (st.isDirectory()) stack.push(p); else bytes += st.size;
    }
  }
  return bytes;
}
