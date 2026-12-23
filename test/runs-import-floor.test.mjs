// The run store (src/core/runs/) stands below the module that hands it on and below the project list: its files load
// without either, so whatever the store itself needs may use the store too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { importClosure } from '../tools/import-graph.mjs';

const DIR = 'src/core/runs';
const ABOVE = ['src/core/artifacts.mjs', 'src/core/projects.mjs'];
const files = readdirSync(new URL(`../${DIR}/`, import.meta.url), { recursive: true })
  .filter((f) => f.endsWith('.mjs')).map((f) => `${DIR}/${f.split('\\').join('/')}`).sort();

/** The repo modules a file names itself: `from '…'`, `import '…'` and `import('…')`. */
function directImports(file) {
  const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  return [...source.matchAll(/\bfrom\s*['"](\.[^'"]+)['"]|\bimport\s*\(?\s*['"](\.[^'"]+)['"]/g)]
    .map((m) => posix.join(posix.dirname(file), m[1] || m[2]));
}

test('no file of the run store imports the module that hands the store on, or the project list', () => {
  assert.ok(files.length > 1, 'the folder was walked');
  assert.ok(files.some((f) => directImports(f).length), 'imports were read');
  for (const f of files) assert.deepEqual(directImports(f).filter((m) => ABOVE.includes(m)), [], f);
});

test('no file of the run store reaches itself or the module that hands the store on, in the folder or around it', () => {
  for (const f of files) {
    const { modules } = importClosure(f);
    assert.ok(!modules.includes(f), `${f} is on an import cycle`);
    assert.ok(!modules.includes(ABOVE[0]), `${f} reaches ${ABOVE[0]}`);
  }
});

test('the server, the CLI, the pages and the tools name the store file that holds what they use: only tests go through the one that hands it on', () => {
  const root = new URL('../', import.meta.url);
  const product = ['src', 'ui', 'tools'].flatMap((top) => readdirSync(new URL(`${top}/`, root), { recursive: true })
    .filter((f) => /\.(?:mjs|cjs|js)$/.test(f)).map((f) => `${top}/${f.split('\\').join('/')}`));
  assert.ok(product.length > 1000, 'the folders were walked');
  // Any quoted path to it: `import … from`, `import()`, a tool's load('src/…') and new URL('../src/…').
  const through = product.filter((f) => f !== ABOVE[0]
    && [...readFileSync(new URL(f, root), 'utf8').matchAll(/['"`]([^'"`\s]*artifacts\.mjs)['"`]/g)]
      .some(([, path]) => (path.startsWith('.') ? posix.join(posix.dirname(f), path) : path) === ABOVE[0]));
  assert.deepEqual(through, []);
});
