// What a file imports, it uses, and it takes it in one import statement per module: a second one hides what a file takes, and the
// next edit adds a third; a name nobody reads makes the file look tied to a module it does not need, and loads it for nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanFiles, scanImports } from './helpers/import-scan.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
// Not our code, or files that are the data of a test.
const LEFT_OUT = /\.min\.js$|\/(vendor|fixtures|node_modules)\/|^assets\/deck-kit\/build-standalone\.mjs$/;   // the last one is copied in by tools/vendor-opendeck.mjs
const files = ['src', 'ui', 'tools', 'plugins', 'extension', 'scripts', 'e2e', 'assets', 'docs', 'docs-site', 'docker', '.claude/skills', 'test'].flatMap((dir) => readdirSync(join(ROOT, dir), { recursive: true })
  .map((name) => `${dir}/${String(name).split('\\').join('/')}`).filter((rel) => /\.(js|mjs)$/.test(rel) && !LEFT_OUT.test(rel)));
let scan;
/** Every file is parsed once, for both checks. */
const found = async (kind) => {
  scan ||= scanFiles(files.map((rel) => join(ROOT, rel)));
  return (await scan)[kind].map((text) => text.slice(ROOT.length).split('\\').join('/'));
};
const duplicateImports = (source) => scanImports(source).duplicate;
const unusedImports = (source) => scanImports(source).unused;

test('the scan counts statements of one module, a namespace import on its own, and no import inside a string', () => {
  assert.deepEqual(duplicateImports("import { a } from './x.mjs';\nimport { b } from './y.mjs';\nimport { c } from './x.mjs';\n"), ['./x.mjs (line 3)']);
  assert.deepEqual(duplicateImports("import d, { a } from './x.mjs';\nimport {\n  b,\n} from './x.mjs';\nimport './x.mjs';\n"), ['./x.mjs (line 2)', './x.mjs (line 5)']);
  assert.deepEqual(duplicateImports("import { a } from './x.mjs';\nimport * as x from './x.mjs';\nexport { b } from './x.mjs';\n"), []);
  assert.deepEqual(duplicateImports("import * as x from './x.mjs';\nimport * as y from './x.mjs';\n"), ['./x.mjs (line 2)']);
  assert.deepEqual(duplicateImports("import { a } from './x.mjs';\nconst page = `\nimport { b } from './x.mjs';\n`;\n"), []);
});

test('the scan names an import nobody reads: default, namespace and renamed ones, and one that only shares its spelling', () => {
  assert.deepEqual(unusedImports("import d, { a, b as c } from './x.mjs';\nimport * as x from './y.mjs';\n"),
    ['d from ./x.mjs (line 1)', 'a from ./x.mjs (line 1)', 'c from ./x.mjs (line 1)', 'x from ./y.mjs (line 2)']);
  const only = (code) => unusedImports(`import { a } from './x.mjs';\n${code}`).length;
  assert.equal(only('// a\n/** @type {a} */ export const text = `a ${"a"}`;'), 1, 'a comment, a string');
  assert.equal(only('export const list = [].a({ a: 1 }).a;'), 1, 'a property');
  assert.equal(only('export const f = (a) => a; export function g() { const { a } = f; return a; }'), 1, 'a local variable');
  assert.equal(only("export { a } from './x.mjs';"), 1, 'handed on straight from its module');
});

test('the scan takes every reference for a use, and leaves alone an import for its effect and a file with eval', () => {
  for (const code of ['a();', 'a;', 'export { a };', 'export { a as b };', 'export default a;', 'typeof a;', '`${a}`;', 'const o = { a };', 'const o = { [a]: 1 };', 'class B extends a {}',
    '(b = a) => b;', '(a) => a; a();', '() => { { a; } };', 'a`x`;', 'new a.B();', 'const { b = a } = {};', 'eval("a");']) {
    assert.deepEqual(unusedImports(`import { a } from './x.mjs';\n${code}`), [], code);
  }
  assert.deepEqual(unusedImports("import './x.mjs';"), []);
});

test('no file under src, ui or tools imports one module in two statements', async () => {
  assert.ok(files.length > 4000, `the folders were walked (${files.length} files)`);
  assert.deepEqual((await found('duplicate')).filter((text) => /^(src|ui|tools)\//.test(text)), [], 'put the names into the first import of that module');
});

test('no file imports a name it does not use', async () => {
  assert.deepEqual(await found('unused'), [], 'take the name out of the import, and the whole statement when no name is left; '
    + "a name in a comment or a string is no use. If the module must load for what it does on its own, write `import './x.mjs';` with a comment that says what");
});
