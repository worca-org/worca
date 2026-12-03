// test/old-shaper-folders-load.test.mjs — plan 08 (C4, point 5): general code is cut out of the old Shaper's folders
// while the folders still stand, so a Shaper file that imports a name general code no longer has would stop the engine
// from loading. Two checks, from 08-1 until 08-12a deletes the folders and this test:
// - every .mjs file under src/core/shape/ and src/shared/shape/ loads;
// - every name a file of the four folders imports (or re-exports) from a file outside them is an export of that file,
//   read from its `export` statements (`export *` is followed once).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FOLDERS = ['src/core/shape/', 'src/shared/shape/', 'ui/public/shape/', 'ui/routes/shape/'];
const ENGINE_FOLDERS = ['src/core/shape', 'src/shared/shape'];

const posix = (p) => p.split(path.sep).join('/');
const rel = (abs) => posix(path.relative(ROOT, abs));
const inFolders = (relPath) => FOLDERS.some((f) => relPath.startsWith(f));
const walk = (d, out = []) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (/\.(mjs|js)$/.test(e.name)) out.push(p);
  }
  return out;
};
/** Source without comments, so a quoted import in a JSDoc block is not read as one. */
const code = (file) => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
/** `a`, `a as b` → the name the target must export (`a`). */
const sourceNames = (list) => list.split(',').map((s) => s.trim()).filter(Boolean).map((s) => s.split(/\s+as\s+/)[0].trim());
/** `a`, `a as b` → the name this file exports (`b`). */
const exportedNames = (list) => list.split(',').map((s) => s.trim()).filter(Boolean).map((s) => s.split(/\s+as\s+/).at(-1).trim());

/** The names `file` exports; `follow` reads each `export * from` target once more (without following its own). */
function exportsOf(file, follow = true) {
  const src = code(file);
  const names = new Set();
  for (const m of src.matchAll(/\bexport\s+(?:async\s+)?function\s*\*?\s*([\w$]+)/g)) names.add(m[1]);
  for (const m of src.matchAll(/\bexport\s+(?:const|let|var|class)\s+([\w$]+)/g)) names.add(m[1]);
  for (const m of src.matchAll(/\bexport\s+(?:const|let|var)\s*\{([^}]*)\}\s*=/g)) {
    for (const n of m[1].split(',').map((s) => s.trim().split(':').at(-1).split('=')[0].trim()).filter(Boolean)) names.add(n);
  }
  for (const m of src.matchAll(/\bexport\s*\{([^}]*)\}/g)) for (const n of exportedNames(m[1])) names.add(n);
  for (const m of src.matchAll(/\bexport\s*\*\s*as\s+([\w$]+)\s+from/g)) names.add(m[1]);
  if (/\bexport\s+default\b/.test(src)) names.add('default');
  if (follow) {
    for (const m of src.matchAll(/\bexport\s*\*\s*from\s*['"]([^'"]+)['"]/g)) {
      const target = path.resolve(path.dirname(file), m[1]);
      if (existsSync(target)) for (const n of exportsOf(target, false)) if (n !== 'default') names.add(n);
    }
  }
  return names;
}

test('every Shaper engine file still loads', async () => {
  const files = ENGINE_FOLDERS.flatMap((d) => walk(path.join(ROOT, d))).filter((f) => f.endsWith('.mjs'));
  assert.ok(files.length > 50, 'the two folders hold the engine files (the guard is never vacuous)');
  const failed = [];
  for (const f of files) {
    try { await import(pathToFileURL(f).href); } catch (err) { failed.push(`${rel(f)}: ${err && err.message}`); }
  }
  assert.deepEqual(failed, []);
});

test('every name a Shaper file imports from outside its folders still exists', () => {
  const files = FOLDERS.flatMap((d) => walk(path.join(ROOT, d)));
  const missing = [];
  let checked = 0;
  const STMT_RE = /\b(import|export)\s+(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]|\bexport\s*\*\s*from\s*['"]([^'"]+)['"]/g;
  for (const f of files) {
    for (const m of code(f).matchAll(STMT_RE)) {
      const spec = m[3] || m[4];
      if (!/^\.\.?\//.test(spec)) continue;
      const target = path.resolve(path.dirname(f), spec);
      if (inFolders(rel(target))) continue;
      if (!existsSync(target)) { missing.push(`${rel(f)}: ${spec} does not exist`); continue; }
      if (m[4]) { checked += 1; continue; }
      const have = exportsOf(target);
      for (const n of sourceNames(m[2])) {
        checked += 1;
        if (!have.has(n)) missing.push(`${rel(f)}: ${n} is not exported by ${rel(target)}`);
      }
    }
  }
  assert.ok(checked > 100, 'the folders import names from outside (the guard is never vacuous)');
  assert.deepEqual(missing, []);
});
