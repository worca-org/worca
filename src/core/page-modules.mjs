import fs from 'node:fs';
import path from 'node:path';
import { staticImports } from './static-imports.mjs';

const read = new Map();
function importsOf(url, file) {
  const st = fs.statSync(file);
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = read.get(file);
  if (hit && hit.key === key) return hit.urls;
  const urls = staticImports(fs.readFileSync(file, 'utf8'))
    .filter((spec) => /^\.{0,2}\/(?!\/)[^?#%]*$/.test(spec))
    .map((spec) => new URL(spec, `http://page${url}`).pathname);
  read.set(file, { key, urls });
  return urls;
}

export function lateModules(entry, roots) {
  const levels = new Map([[entry, 0]]);
  const late = [];
  for (const [url, level] of levels) {
    const prefix = Object.keys(roots).find((p) => url.startsWith(p));
    let urls;
    try { urls = importsOf(url, path.join(roots[prefix], decodeURIComponent(url.slice(prefix.length)))); }
    catch { continue; }
    if (level > 1) late.push(url);
    for (const next of urls) if (!levels.has(next)) levels.set(next, level + 1);
  }
  return late;
}
