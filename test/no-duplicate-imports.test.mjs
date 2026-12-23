// One import statement per module: a second one hides what a file takes from it, and the next edit adds a third.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as acorn from 'acorn';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const VENDORED = /\.min\.js$|\/vendor\//;

// The modules a source imports more often than it needs to, with the line of each statement too many. `import * as x`
// cannot share a statement with named imports, so it is counted on its own. The source is parsed, not searched: code
// that writes code holds imports in its strings.
function duplicateImports(source) {
  const seen = new Set();
  const found = [];
  for (const node of acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true, locations: true }).body) {
    if (node.type !== 'ImportDeclaration') continue;
    const wholeModule = node.specifiers.some((s) => s.type === 'ImportNamespaceSpecifier');
    const key = `${wholeModule ? '* ' : ''}${node.source.value}`;
    if (seen.has(key)) found.push(`${node.source.value} (line ${node.loc.start.line})`);
    seen.add(key);
  }
  return found;
}

test('the scan counts statements of one module, a namespace import on its own, and no import inside a string', () => {
  assert.deepEqual(duplicateImports("import { a } from './x.mjs';\nimport { b } from './y.mjs';\nimport { c } from './x.mjs';\n"), ['./x.mjs (line 3)']);
  assert.deepEqual(duplicateImports("import d, { a } from './x.mjs';\nimport {\n  b,\n} from './x.mjs';\nimport './x.mjs';\n"), ['./x.mjs (line 2)', './x.mjs (line 5)']);
  assert.deepEqual(duplicateImports("import { a } from './x.mjs';\nimport * as x from './x.mjs';\nexport { b } from './x.mjs';\n"), []);
  assert.deepEqual(duplicateImports("import * as x from './x.mjs';\nimport * as y from './x.mjs';\n"), ['./x.mjs (line 2)']);
  assert.deepEqual(duplicateImports("import { a } from './x.mjs';\nconst page = `\nimport { b } from './x.mjs';\n`;\n"), []);
});

test('no file under src, ui or tools imports one module in two statements', () => {
  const found = [];
  let files = 0;
  for (const dir of ['src', 'ui', 'tools']) {
    for (const name of readdirSync(join(ROOT, dir), { recursive: true }).sort()) {
      const rel = `${dir}/${String(name).split('\\').join('/')}`;
      if (!/\.(js|mjs)$/.test(rel) || VENDORED.test(rel)) continue;
      files += 1;
      for (const duplicate of duplicateImports(readFileSync(join(ROOT, rel), 'utf8'))) found.push(`${rel}: ${duplicate}`);
    }
  }
  assert.ok(files > 1000, `the folders were walked (${files} files)`);
  assert.deepEqual(found, [], 'put the names into the first import of that module');
});
