// src/core/page-modules.mjs — the modules of a page that its browser would find late. A browser learns of a module only
// when it has the file that imports it. Over HTTP/2, as behind most proxies, it asks for everything it knows at once, so
// each import level is one more wait for the network. The server can read the whole chain and names it in the page
// (index-html.mjs), to be fetched ahead. Over Worca's own HTTP/1.1 that gains nothing: the browser asks for six files at a
// time and is never idle.
// The list only saves time: a file that is not in it still loads the usual way, and none of it can stop the page.
import fs from 'node:fs';
import path from 'node:path';
import { staticImports } from './static-imports.mjs';

const read = new Map();   // file → { key, urls }: read again only when its size or time changes, so an edit is live
/** The addresses the module `file`, served at `url`, imports statically. Throws when it cannot be read. */
function importsOf(url, file) {
  const st = fs.statSync(file);
  const key = `${st.mtimeMs}:${st.size}`;
  const hit = read.get(file);
  if (hit && hit.key === key) return hit.urls;
  const urls = staticImports(fs.readFileSync(file, 'utf8'))
    .filter((spec) => /^\.{0,2}\/(?!\/)[^?#%]*$/.test(spec))   // a plain path: no package name, no other host, no query, nothing encoded
    .map((spec) => new URL(spec, `http://page${url}`).pathname);
  read.set(file, { key, urls });
  return urls;
}

/**
 * The addresses of the modules that load for `entry` through static imports, but for those that `entry` imports itself:
 * the browser finds these as soon as it has `entry`. What only an import() loads is not in it, nor is a file that is
 * missing. The nearest level comes first.
 * @param {string} entry  the address of the page's script, as '/app.js'
 * @param {Record<string, string>} roots  address prefix → the folder it is served from; the first that fits counts, and
 *   the last is '/'
 * @returns {string[]}
 */
export function lateModules(entry, roots) {
  const levels = new Map([[entry, 0]]);
  const late = [];
  for (const [url, level] of levels) {   // a Map also visits what is added on the way
    const prefix = Object.keys(roots).find((p) => url.startsWith(p));
    let urls;
    try { urls = importsOf(url, path.join(roots[prefix], decodeURIComponent(url.slice(prefix.length)))); }
    catch { continue; }
    if (level > 1) late.push(url);
    for (const next of urls) if (!levels.has(next)) levels.set(next, level + 1);
  }
  return late;
}
