// test/suite-guard.test.mjs — the suite regression guard: a new test file may not boot ui/public/app.js inside
// each test, nor cost more than 20 s (test/timings.json), nor read product source as text; today's files that do the
// first or the last sit on shrink-only lists. Product code may not gain a test seam: their number only shrinks too.
// No test file may await at its top level below its first test.
// Rule tests on in-memory fixtures first, then the live check on this tree (the style of test/issue-number-names.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUDGET_S, LIST_FILE, helperBoots, classify, countSeams, checkSuite, listFiles, resolveBase, readRepo,
} from '../tools/suite-guard.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// ── fixtures ────────────────────────────────────────────────────────────────
const HEAD = [
  "import { test, it, describe, before, beforeEach } from 'node:test';",
  "import { fileURLToPath, pathToFileURL } from 'node:url';",
  "const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));",
].join('\n');
const BOOT = 'await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);';

// A file whose n tests each boot app.js directly.
const perTest = (n) => HEAD + '\n' + Array.from({ length: n }, (_, i) => `test('t${i}', async () => { ${BOOT} });`).join('\n');
// A file that boots once for every test (the s13 target shape).
const sharedBoot = HEAD + `\nbefore(async () => { ${BOOT} });\n` + Array.from({ length: 5 }, (_, i) => `test('t${i}', () => {});`).join('\n');

const HELPERS = new Map([
  ['test/helpers/run-page-boot.mjs', [
    "import { fileURLToPath, pathToFileURL } from 'node:url';",
    "const appPath = fileURLToPath(new URL('../../ui/public/app.js', import.meta.url));",
    'export async function bootApp() { ' + BOOT + ' return {}; }',
    'export const helloRun = (ctx) => ctx;',
  ].join('\n')],
  ['test/helpers/chat-panel-boot.mjs', [
    "import { fileURLToPath, pathToFileURL } from 'node:url';",
    "const appPath = fileURLToPath(new URL('../../ui/public/app.js', import.meta.url));",
    'export const ok = (body) => Promise.resolve({ ok: true, json: async () => body });',
    'export const bootChat = async (opts) => { ' + BOOT + ' return opts; };',
  ].join('\n')],
  // A helper that wraps another helper's boot (as test/helpers/chat-links-boot.mjs does).
  ['test/helpers/chat-links-boot.mjs', [
    "import { bootChat, ok } from './chat-panel-boot.mjs';",
    'export const PK = "app-0000aaaa";',
    'export async function boot(opts = {}) { return bootChat({ ...opts, arms: () => ok({}) }); }',
  ].join('\n')],
  // A helper that only re-exports another helper's boot.
  ['test/helpers/chat-reexport-boot.mjs', "export { bootChat } from './chat-panel-boot.mjs';"],
  // A helper that imports another module with a cache-bust query: not a boot.
  ['test/helpers/models-view-boot.mjs', [
    "import { pathToFileURL } from 'node:url';",
    "export async function loadView(p) { return import(pathToFileURL(p + '/ui/public/models-view.mjs').href + `?b=${Date.now()}`); }",
  ].join('\n')],
]);

const boots = () => helperBoots(HELPERS);
const cls = (src, path = 'test/ui-fixture.test.mjs') => classify(path, src, boots());

// ── classifier: helperBoots ─────────────────────────────────────────────────
test('BUDGET_S is 20 s and the list lives in test/suite-guard-offenders.json', () => {
  assert.equal(BUDGET_S, 20);
  assert.equal(LIST_FILE, 'test/suite-guard-offenders.json');
});

test('helperBoots: a helper export holding a cache-busted app.js import boots; its other exports do not', () => {
  const b = boots();
  assert.ok(b.get('test/helpers/run-page-boot.mjs')?.has('bootApp'));
  assert.equal(b.get('test/helpers/run-page-boot.mjs').has('helloRun'), false);
  assert.ok(b.get('test/helpers/chat-panel-boot.mjs')?.has('bootChat'));
  assert.equal(b.get('test/helpers/chat-panel-boot.mjs').has('ok'), false);
});

test('helperBoots: a helper wrapping another helper\'s boot, or re-exporting it, boots too (fixed point)', () => {
  const b = boots();
  assert.ok(b.get('test/helpers/chat-links-boot.mjs')?.has('boot'));
  assert.equal(b.get('test/helpers/chat-links-boot.mjs').has('PK'), false);
  assert.ok(b.get('test/helpers/chat-reexport-boot.mjs')?.has('bootChat'));
  assert.equal(b.get('test/helpers/models-view-boot.mjs')?.has('loadView') ?? false, false);
});

test('helperBoots: a helper that does not parse exports no boot, and its importers are still judged', () => {
  const helpers = new Map([['test/helpers/broken.mjs', 'export const x = (']]);
  assert.deepEqual(helperBoots(helpers), new Map([['test/helpers/broken.mjs', new Set()]]));
  const src = "import { x } from './helpers/broken.mjs';\nimport { readFileSync } from 'node:fs';\nreadFileSync(x); readFileSync('src/a.mjs');";
  assert.deepEqual(classify('test/some.test.mjs', src, helperBoots(helpers), helpers).reads, ['src/a.mjs']);
});

// ── classifier: classify ────────────────────────────────────────────────────
test('classify: 3 tests that each import app.js through appPath with ?b= offend, bootingTests 3', () => {
  assert.deepEqual(cls(perTest(3)), { offends: true, bootingTests: 3, reads: [] });
});

test('classify: 2 tests calling bootApp from ./helpers/run-page-boot.mjs offend', () => {
  const src = "import { test } from 'node:test';\nimport { bootApp } from './helpers/run-page-boot.mjs';\n" +
    "test('a', async () => { await bootApp(); });\ntest('b', async () => { await bootApp(); });";
  assert.equal(cls(src).offends, true);
});

test('classify: 2 tests calling a helper that wraps another helper\'s boot offend (chat-links-boot shape)', () => {
  const src = "import { test } from 'node:test';\nimport { boot } from './helpers/chat-links-boot.mjs';\n" +
    "test('a', async () => { await boot(); });\ntest('b', async () => { await boot({ url: 'x' }); });";
  assert.equal(cls(src).offends, true);
});

test('classify: a re-exported boot used in 2 tests offends', () => {
  const src = "import { test } from 'node:test';\nimport { bootChat } from './helpers/chat-reexport-boot.mjs';\n" +
    "test('a', async () => { await bootChat(); });\ntest('b', async () => { await bootChat(); });";
  assert.equal(cls(src).offends, true);
});

test('classify: a local setup() wrapper around bootApp, called from 2 tests, offends', () => {
  const src = "import { test } from 'node:test';\nimport { bootApp } from './helpers/run-page-boot.mjs';\n" +
    'async function setup() { const ctx = await bootApp(); return ctx; }\n' +
    "test('a', async () => { await setup(); });\ntest('b', async () => { await setup(); });";
  assert.equal(cls(src).offends, true);
});

test('classify: a renamed import { bootApp as boot } called from 2 tests offends', () => {
  const src = "import { test } from 'node:test';\nimport { bootApp as boot } from './helpers/run-page-boot.mjs';\n" +
    "test('a', async () => { await boot(); });\ntest('b', async () => { await boot(); });";
  assert.equal(cls(src).offends, true);
});

test('classify: a local const boot = async () => … (ui-running-detail shape) called from 2 it() calls offends', () => {
  const src = HEAD + `\nconst boot = async () => { ${BOOT} };\n` +
    "describe('d', () => { it('a', async () => { await boot(); }); it('b', async () => { await boot(); }); });";
  assert.equal(cls(src).offends, true);
});

test('classify: .only/.skip variants and t.test subtests count as tests', () => {
  const variants = HEAD + `\ntest.skip('a', async () => { ${BOOT} });\ntest.only('b', async () => { ${BOOT} });`;
  assert.equal(cls(variants).offends, true);
  const subtests = HEAD + `\ntest('outer', async (t) => {\n  await t.test('a', async () => { ${BOOT} });\n  await t.test('b', async () => { ${BOOT} });\n});`;
  assert.equal(cls(subtests).offends, true);
});

test('classify: a boot in beforeEach offends even with 1 test', () => {
  const src = HEAD + `\nbeforeEach(async () => { ${BOOT} });\ntest('only one', () => {});`;
  assert.equal(cls(src).offends, true);
});

test('classify: test() calls generated in a for…of loop, or an array-method callback, whose callback boots offend', () => {
  const loop = HEAD + `\nfor (const n of ['a', 'b']) {\n  test(n, async () => { ${BOOT} });\n}`;
  assert.equal(cls(loop).offends, true);
  const each = HEAD + `\n['a', 'b'].forEach((n) => test(n, async () => { ${BOOT} }));`;
  assert.equal(cls(each).offends, true);
});

test('classify: a local test factory holding one booting test(), called 3 times, offends', () => {
  const src = HEAD + `\nfunction cases(name) {\n  test(name, async () => { ${BOOT} });\n}\ncases('a');\ncases('b');\ncases('c');`;
  assert.equal(cls(src).offends, true);
});

test('classify: one boot in before() shared by 5 tests does not offend (the s13 shape)', () => {
  assert.equal(cls(sharedBoot).offends, false);
});

test('classify: a file with a single booting test does not offend', () => {
  assert.equal(cls(perTest(1)).offends, false);
});

test('classify: a static top-level import of app.js does not offend', () => {
  const src = "import { test } from 'node:test';\nimport '../ui/public/app.js';\ntest('a', () => {});\ntest('b', () => {});";
  assert.equal(cls(src).offends, false);
});

test('classify: a cache-busted dynamic import of another module (models-view.mjs?b=…) does not offend', () => {
  const src = "import { test } from 'node:test';\nimport { pathToFileURL } from 'node:url';\n" +
    "const p = '/x/ui/public/models-view.mjs';\n" +
    "test('a', async () => { await import(pathToFileURL(p).href + `?b=${Math.random()}`); });\n" +
    "test('b', async () => { await import(pathToFileURL(p).href + `?b=${Math.random()}`); });";
  assert.equal(cls(src).offends, false);
  const viaHelper = "import { test } from 'node:test';\nimport { loadView } from './helpers/models-view-boot.mjs';\n" +
    "test('a', async () => { await loadView('/x'); });\ntest('b', async () => { await loadView('/x'); });";
  assert.equal(cls(viaHelper).offends, false);
});

test('classify: unparsable source returns { error }', () => {
  const r = cls("import { test } from 'node:test';\ntest('a', () => { ");
  assert.equal(typeof r.error, 'string');
  assert.ok(r.error.length > 0);
});

// ── classifier: what a file reads of product source ─────────────────────────
const READ_HELPERS = new Map([
  ['test/helpers/css-rules.mjs', [
    "import { readStyleCss } from '../../src/core/read-style-css.mjs';",
    'export function cssRules(text) { return [text]; }',
    'export const styleRules = () => cssRules(readStyleCss());',
  ].join('\n')],
  // A helper that reads product source by itself, and one that only passes it on.
  ['test/helpers/bridge.mjs', [
    "import { readFileSync } from 'node:fs';",
    "export const BRIDGE = readFileSync(new URL('../../src/core/bridge.js', import.meta.url), 'utf8');",
  ].join('\n')],
  ['test/helpers/bridge-page.mjs', "import { BRIDGE } from './bridge.mjs';\nexport const page = () => '<script>' + BRIDGE;"],
  // A helper that reads whatever path it is handed, and holds the repo's root.
  ['test/helpers/repo.mjs', [
    "import { readFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    "export const ROOT = fileURLToPath(new URL('../..', import.meta.url));",
    "export const readRepoFile = (rel) => readFileSync(join(ROOT, rel), 'utf8');",
  ].join('\n')],
  ['test/helpers/repo-again.mjs', "export { readRepoFile as read } from './repo.mjs';"],
]);
const FS = "import { readFileSync } from 'node:fs';\n";
const PATHS = "import { dirname, join, resolve } from 'node:path';\nimport { fileURLToPath, pathToFileURL } from 'node:url';\n";
const REPO = PATHS + "const ROOT = fileURLToPath(new URL('..', import.meta.url));\n";
const reads = (src) => classify('test/some.test.mjs', src, new Map(), READ_HELPERS).reads;

for (const [name, src, want] of [
  ['a literal new URL', FS + "readFileSync(new URL('../ui/public/app.js', import.meta.url), 'utf8');", ['ui/public/app.js']],
  ['a constant path', FS + PATHS + "const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));\ntest('a', () => { readFileSync(appPath, 'utf8'); });", ['ui/public/app.js']],
  ['a constant folder and join pieces', FS + PATHS + "const here = dirname(fileURLToPath(import.meta.url));\nconst pub = join(here, '..', 'ui', 'public');\nreadFileSync(join(pub, 'app.js'), 'utf8');", ['ui/public/app.js']],
  ['resolve and import.meta.dirname', FS + PATHS + "readFileSync(resolve(import.meta.dirname, '../src/core/db.mjs'), 'utf8');", ['src/core/db.mjs']],
  ['a path from the working folder', FS + "readFileSync('ui/routes/a.mjs', 'utf8'); readFileSync(`${process.cwd()}/src/a.cjs`);", ['src/a.cjs', 'ui/routes/a.mjs']],
  ['a wrapper that adds the prefix', FS + "const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');\ntest('a', () => { read('ui/public/chat/chat.css'); });", ['ui/public/chat/chat.css']],
  ['a wrapper around a wrapper', FS + REPO + "function read(...parts) { return readFileSync(join(ROOT, ...parts), 'utf8'); }\nconst pub = (f) => read('ui', 'public', f);\npub('app.js');", ['ui/public/app.js']],
  ['a function that returns the path', FS + REPO + "const at = (f) => { const dir = join(ROOT, 'src'); return dir + '/' + f; };\nreadFileSync(at('a.mjs'));", ['src/a.mjs']],
  ['a for…of loop over a literal list', FS + REPO + "for (const f of ['ui/public/app.js', 'README.md', 'src/b.mjs']) test(f, () => { readFileSync(join(ROOT, f), 'utf8'); });", ['src/b.mjs', 'ui/public/app.js']],
  ['a loop over pairs, read by a wrapper', FS + REPO + "const FILES = [['ui/public/a.css', /x/], ['docs/a.md', /y/]];\nconst text = (f) => readFileSync(join(ROOT, f), 'utf8');\nfor (const [file, re] of FILES) text(file).match(re);", ['ui/public/a.css']],
  ['an array method, the read passed as its callback', FS + REPO + "const text = (f) => readFileSync(join(ROOT, f), 'utf8');\nconst all = ['src/a.mjs', 'src/b.mjs'].map(text).join('');", ['src/a.mjs', 'src/b.mjs']],
  ['an array method over objects', FS + REPO + "const CASES = [{ file: 'src/a.mjs' }, { file: 'agents/a.md' }];\nCASES.forEach(({ file }) => readFileSync(join(ROOT, file)));", ['src/a.mjs']],
  ['a default argument', FS + "const grab = (f = 'src/a.mjs') => readFileSync(f);\ngrab(); grab('docs/a.md');\nconst has = (word, text = readFileSync('src/b.mjs', 'utf8')) => text.includes(word);", ['src/a.mjs', 'src/b.mjs']],
  ['a list filtered by its text', FS + "const dead = [['src/a.mjs', 'x'], ['src/b.mjs', 'y']].filter(([f, name]) => readFileSync(f, 'utf8').includes(name));", ['src/a.mjs', 'src/b.mjs']],
  ['a list built with map, filter, slice and concat', FS + "const all = ['a', 'b'].map((f) => 'src/' + f + '.mjs').filter((f) => f).slice(0).concat('ui/c.js', ['ui/d.js']);\nall.forEach((f) => readFileSync(f));", ['src/a.mjs', 'src/b.mjs', 'ui/c.js', 'ui/d.js']],
  ['a list made with flatMap', FS + "for (const f of [['src', 'a'], ['ui', 'b']].flatMap(([dir, name]) => [`${dir}/${name}.js`, `${dir}/${name}.css`])) readFileSync(f);", ['src/a.css', 'src/a.js', 'ui/b.css', 'ui/b.js']],
  ['a Set, a Map, a frozen list and the entries of an object', FS + "for (const f of new Set(['src/a.mjs'])) readFileSync(f);\nfor (const [f] of new Map([['src/b.mjs', 1]])) readFileSync(f);\nObject.freeze(['src/c.mjs']).some((f) => readFileSync(f));\nfor (const [k, f] of Object.entries({ x: 'src/d.mjs' })) readFileSync(f);", ['src/a.mjs', 'src/b.mjs', 'src/c.mjs', 'src/d.mjs']],
  ['a path split into join pieces', FS + REPO + "readFileSync(join(ROOT, ...'src/core/a.mjs'.split('/')));", ['src/core/a.mjs']],
  ['a real path, and a URL\'s pathname and href', "import { readFileSync, realpathSync } from 'node:fs';\nconst up = new URL('..', import.meta.url);\nreadFileSync(realpathSync(up.pathname) + '/src/a.mjs'); readFileSync(new URL('src/b.mjs', up.href));", ['src/a.mjs', 'src/b.mjs']],
  ['either side of a choice', FS + "readFileSync(process.env.X ? 'src/a.mjs' : 'src/b.mjs'); readFileSync(process.env.Y || 'src/c.mjs');", ['src/a.mjs', 'src/b.mjs', 'src/c.mjs']],
  ['a literal path inside a loop over an unknown list', FS + "for (const x of await list()) readFileSync('src/a.mjs').includes(x);", ['src/a.mjs']],
  ['an option left out, so its default holds', FS + "const text = ({ file = 'src/a.mjs' } = {}) => readFileSync(file);\ntext({ quiet: true });", ['src/a.mjs']],
  ['a path assigned later', FS + REPO + "let file;\nbefore(() => { file = join(ROOT, 'src/a.mjs'); });\ntest('a', () => readFileSync(file));", ['src/a.mjs']],
  ['fs/promises, a namespace, an alias and a dynamic import',
    "import fs, { readFileSync as slurp } from 'node:fs';\nimport { readFile } from 'node:fs/promises';\n"
    + "const { createReadStream } = await import('node:fs');\n"
    + "await readFile('src/a.mjs'); fs.readFileSync('src/b.mjs'); fs.promises.readFile('src/c.mjs'); slurp('src/d.mjs'); createReadStream('src/e.mjs');",
    ['src/a.mjs', 'src/b.mjs', 'src/c.mjs', 'src/d.mjs', 'src/e.mjs']],
  ['readStyleCss', "import { readStyleCss } from '../src/core/read-style-css.mjs';\nconst css = readStyleCss();", ['readStyleCss()']],
  ['readServerSource, imported inside a test', "test('a', async () => { const { readServerSource } = await import('../src/core/read-server-source.mjs'); readServerSource(); });", ['readServerSource()']],
  ['a helper that reads source', "import { BRIDGE } from './helpers/bridge.mjs';", ['test/helpers/bridge.mjs']],
  ['a helper of such a helper', "import { page } from './helpers/bridge-page.mjs';", ['test/helpers/bridge-page.mjs']],
  ['a helper imported inside a test', "test('a', async () => { await import('./helpers/bridge.mjs'); });", ['test/helpers/bridge.mjs']],
  ['a helper handed the path', "import { readRepoFile as get } from './helpers/repo.mjs';\nget('ui/public/app.js');", ['ui/public/app.js']],
  ['a helper that passes on another helper\'s wrapper', "import * as again from './helpers/repo-again.mjs';\nagain.read('src/a.mjs');", ['src/a.mjs']],
  ['a helper\'s folder constant', FS + "import { ROOT } from './helpers/repo.mjs';\nreadFileSync(ROOT + '/src/a.mjs');", ['src/a.mjs']],
]) test(`reads: ${name} counts`, () => { assert.deepEqual(reads(src), want); });

for (const [name, src] of [
  ['importing product code', PATHS + "import { x } from '../src/core/db.mjs';\nconst appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));\nawait import(pathToFileURL(appPath).href + '?b=1');"],
  ['.html and .json under ui/', FS + REPO + "import { readIndexHtml } from '../src/core/read-index-html.mjs';\nreadIndexHtml(); readFileSync(join(ROOT, 'ui/public/settings/settings.html')); readFileSync(join(ROOT, 'ui/public/parts.json'));"],
  ['code outside ui/ and src/', FS + REPO + "for (const f of ['tools/test.mjs', 'plugins/a/index.mjs', 'test/a.test.mjs', 'docs/ui/a.js']) readFileSync(join(ROOT, f));"],
  ['the same path below a temp folder', FS + PATHS + "import { mkdtempSync } from 'node:fs';\nconst dir = mkdtempSync('x');\nreadFileSync(join(dir, 'ui/public/app.js')); readFileSync(`${dir}/src/a.mjs`);"],
  ['a wrapper called with the root for one file and a temp folder for another', FS + REPO + "const read = (dir, f) => readFileSync(join(dir, f));\nread(ROOT, 'package.json'); read(tmpDir('x'), 'src/a.mjs');"],
  ['two tests that each name their own path', FS + REPO + "test('a', () => { const p = join(ROOT, 'src/a.mjs'); return import(p); });\ntest('b', () => { const p = join(ROOT, 'package.json'); readFileSync(p); });"],
  ['two tests that each assign a name of their own', FS + "test('a', () => { let p; p = 'src/a.mjs'; return p; });\ntest('b', () => { let p; p = 'package.json'; readFileSync(p); });"],
  ['a parameter named like a constant', FS + "const file = 'src/a.mjs';\neach(import(file), (file) => readFileSync(file));"],
  ['a local function named like a read', "const readFile = (rel) => rel;\nreadFile('ui/public/app.js');"],
  ['a file: URL that does not decode', FS + "readFileSync(new URL('file:///%zz/src/a.mjs'));"],
  ['a path in a comment or a string', FS + "// readFileSync('ui/public/app.js')\nconst s = \"readFileSync('ui/public/app.js')\";\nreadFileSync(s.length);"],
  ['styleRules() of css-rules.mjs', "import { styleRules } from './helpers/css-rules.mjs';\nstyleRules().find((r) => r.sel === '.btn');"],
  ['styleRules() beside a read of a document', FS + "import { styleRules } from './helpers/css-rules.mjs';\nstyleRules(); readFileSync('docs/a.md');"],
]) test(`reads: ${name} does not count`, () => { assert.deepEqual(reads(src), []); });

test('reads: a test that hands cssRules() the assembled sheet itself is still a reader', () => {
  const src = "import { cssRules } from './helpers/css-rules.mjs';\nimport { readStyleCss } from '../src/core/read-style-css.mjs';\ncssRules(readStyleCss());";
  assert.deepEqual(reads(src), ['readStyleCss()']);
});

test('reads: a function that calls itself, and a value made from itself, end', () => {
  assert.deepEqual(reads(FS + "let p = 'src'; p = p + '/a.mjs';\nconst down = (f) => { readFileSync(f); down(f + '/x'); };\ndown('src/b.mjs'); readFileSync(p);"), ['src/b.mjs']);
  // 2 to the 30th strings: the walk stops at a thousand.
  assert.equal(reads(FS + 'readFileSync(`src/' + "${x ? 'a' : 'b'}".repeat(30) + '.mjs`);').length, 1000);
  assert.deepEqual(reads(FS + "let s = { f: 'src/c.mjs' }; s = { ...s, f: s.f };\nreadFileSync(s.f);\nconst grow = (f) => grow(f + '/x');\nreadFileSync(grow('src'));"), ['src/c.mjs']);
});

// ── classifier: a top-level await below a test ──────────────────────────────
const A = "test('a', () => {});";
const B = "test('b', () => {});";
for (const [what, code, line] of [
  ['an import between two tests', `${A}\nconst { x } = await import('./x.mjs');\n${B}`, 3],
  ['a call inside an expression', `${A}\nconst chrome = (await find()).path;\n${B}`, 3],
  ['an await in a try block', `${A}\nlet x;\ntry { x = await import('x'); } catch { /* optional */ }\n${B}`, 4],
  ['a test that is awaited', `await ${A}\n${B}`, 2],
  ['the options of the second test', `${A}\ntest('b', { skip: !(await probe()) }, () => {});`, 3],
  ['below a describe', "describe('d', () => { it('a', () => {}); });\nawait 0;", 3],
  ['below test.skip', "test.skip('a', () => {});\nawait 0;", 3],
  ['a loop that awaits and registers in turn', "for (const f of files) {\n  const m = await import(f);\n  test(f, () => m.run());\n}", 3],
  ['for await over the tests', 'for await (const f of files) test(f, () => {});', 2],
  ['tests made by a local function', "const row = (n) => test(n, () => {});\nrow('a');\nawait 0;", 4],
  ['tests made in forEach', "['a', 'b'].forEach((n) => test(n, () => {}));\nawait 0;", 3],
  ['a local function handed to forEach', "const row = (n) => test(n, () => {});\n['a'].forEach(row);\nawait 0;", 4],
  ['tests in a test.describe', "test.describe('d', () => {});\nawait 0;", 3],
  ['a function called where it stands', `await (async () => {\n  ${A}\n  await 0;\n  ${B}\n})();`, 4],
  ['a function that awaits between its tests', `async function all() {\n  ${A}\n  await 0;\n  ${B}\n}\nawait all();`, 4],
]) {
  test(`late await: ${what} is found, with its line`, () => {
    assert.equal(cls(`import { test, it, describe } from 'node:test';\n${code}`).lateAwait, line);
  });
}

test('late await: everything awaited above the first test, inside a test or a hook, or in a function nobody calls yet is fine', () => {
  for (const code of [
    `const { x } = await import('./x.mjs');\nawait boot();\n${A}\n${B}`,
    `before(async () => { await boot(); });\nafter(async () => { await close(); });\nconst x = await load();\n${A}`,
    "test('a', async () => { await x(); });\ntest('b', async (t) => { await t.test('c', async () => { await y(); }); });",
    "describe('d', async () => { it('a', () => {}); await 0; it('b', () => {}); });",   // the runner waits for a suite's own promise
    `${A}\nasync function helper() { await 0; }\nconst go = async () => { await helper(); };\ntest('b', () => go());`,
    `${A}\nasync function warm() { await 0; }\nconst warmed = warm();\ntest('b', () => warmed);`,
    `const skip = !(await probe());\nfor (const n of ['a', 'b']) test(n, { skip }, () => {});`,
    'for (const f of await list()) test(f, () => {});',
    "const NODE = /^v2[24]/;\nconst old = NODE.test(process.version);\nawait 0;\ntest('a', () => {});",   // a pattern's test() is no test
    "test('a', { skip: !(await probe()) }, () => {});",
  ]) assert.equal('lateAwait' in cls(`import { test, it, describe, before, after } from 'node:test';\n${code}`), false, code);
});

// ── rules: checkSuite ───────────────────────────────────────────────────────
const L1 = 'test/ui-listed-a.test.mjs';
const L2 = 'test/ui-listed-b.test.mjs';
const OK = 'test/plain.test.mjs';
const list = (...files) => ({ about: 'Per-test app.js boots; shrink-only.', perTestBoot: files, sourceText: {}, seams: 0 });
// A clean tree: two listed offenders and one plain file, all present at the base.
const suite = ({ files = {}, timings = {}, headList = list(L1, L2), base } = {}) => checkSuite({
  files: new Map(Object.entries({ [L1]: perTest(2), [L2]: perTest(3), [OK]: "import { test } from 'node:test';\ntest('a', () => {});", ...files })),
  boots: boots(),
  timings,
  list: headList,
  base: base === undefined ? { ref: 'abc1234', files: new Set([L1, L2, OK]), list: list(L1, L2) } : base,
});

test('checkSuite: a clean tree returns no problem', () => {
  assert.deepEqual(suite(), []);
});

test('checkSuite: a top-level await below a test fails, naming the file and the line; a known file is no exception', () => {
  const src = "import { test } from 'node:test';\ntest('a', () => {});\nconst x = await import('./x.mjs');\ntest('b', () => x);";
  for (const file of ['test/new.test.mjs', OK]) {
    const problems = suite({ files: { [file]: src } });
    assert.equal(problems.length, 1);
    assert.match(problems[0], new RegExp(`^${file} awaits at its top level below its first test \\(line 3\\)`));
  }
});

test('A1 (R-qa-3): a new test/ui-new-thing.test.mjs that boots app.js in each test, not listed, fails naming the file', () => {
  const problems = suite({ files: { 'test/ui-new-thing.test.mjs': perTest(3) } });
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /^test\/ui-new-thing\.test\.mjs boots ui\/public\/app\.js inside each test/);
});

test('A2 (R-qa-3): a new file timed at 25 s fails; untimed, or timed exactly 20 s, passes; an existing file at 25 s passes', () => {
  const NEW = 'test/slow-new.test.mjs';
  const src = "import { test } from 'node:test';\ntest('a', () => {});";
  const over = suite({ files: { [NEW]: src }, timings: { [NEW]: 25 } });
  assert.equal(over.length, 1, over.join('\n'));
  assert.match(over[0], /test\/slow-new\.test\.mjs is a new test file timed at 25 s/);
  assert.deepEqual(suite({ files: { [NEW]: src } }), []);
  assert.deepEqual(suite({ files: { [NEW]: src }, timings: { [NEW]: 20 } }), []);
  assert.deepEqual(suite({ timings: { [OK]: 25 } }), []);
});

test('A3 (R-qa-3): removing an offender list entry passes; adding one fails', () => {
  // L2 converted to one boot in before() and taken off the list.
  assert.deepEqual(suite({ files: { [L2]: sharedBoot }, headList: list(L1) }), []);
  const NEW = 'test/ui-new-thing.test.mjs';
  const added = suite({ files: { [NEW]: perTest(2) }, headList: list(L1, L2, NEW) });
  assert.equal(added.length, 1, added.join('\n'));
  assert.match(added[0], /^test\/ui-new-thing\.test\.mjs was added to test\/suite-guard-offenders\.json/);
  assert.match(added[0], /abc1234/);
});

test('checkSuite: a listed file that no longer boots per test must leave the list', () => {
  const problems = suite({ files: { [L2]: sharedBoot } });
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /^test\/ui-listed-b\.test\.mjs is on test\/suite-guard-offenders\.json but no longer boots app\.js per test: remove it from the list/);
});

test('checkSuite: a listed file that is gone returns "no longer exists"', () => {
  const problems = checkSuite({
    files: new Map([[L1, perTest(2)]]), boots: boots(), timings: {}, list: list(L1, L2),
    base: { ref: 'abc1234', files: new Set([L1, L2]), list: list(L1, L2) },
  });
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /^test\/ui-listed-b\.test\.mjs .*no longer exists: remove it from the list/);
});

test('checkSuite: renaming a listed offender fails: the file must be converted first', () => {
  const RENAMED = 'test/ui-listed-c.test.mjs';
  const base = { ref: 'abc1234', files: new Set([L1, L2]), list: list(L1, L2) };
  const files = new Map([[L1, perTest(2)], [RENAMED, perTest(3)]]);
  // The new path added to the list next to the old one.
  const listed = checkSuite({ files, boots: boots(), timings: {}, list: list(L1, L2, RENAMED), base }).join('\n');
  assert.match(listed, /test\/ui-listed-b\.test\.mjs .*no longer exists/);
  assert.match(listed, /test\/ui-listed-c\.test\.mjs was added to test\/suite-guard-offenders\.json/);
  // A plain git mv with the list untouched.
  const moved = checkSuite({ files, boots: boots(), timings: {}, list: list(L1, L2), base }).join('\n');
  assert.match(moved, /test\/ui-listed-b\.test\.mjs .*no longer exists/);
  assert.match(moved, /test\/ui-listed-c\.test\.mjs boots ui\/public\/app\.js inside each test/);
});

test('checkSuite: an unsorted or duplicated list fails "each file once, sorted"', () => {
  const unsorted = suite({ headList: list(L2, L1) });
  assert.ok(unsorted.some((p) => p.includes('test/suite-guard-offenders.json must list each file once, sorted')), unsorted.join('\n'));
  const dup = suite({ headList: list(L1, L1, L2) });
  assert.ok(dup.some((p) => p.includes('test/suite-guard-offenders.json must list each file once, sorted')), dup.join('\n'));
});

test('checkSuite: a missing list fails "is missing"', () => {
  const problems = suite({ headList: null });
  assert.ok(problems.some((p) => p.includes('test/suite-guard-offenders.json is missing')), problems.join('\n'));
});

test('checkSuite: an unparsable test file is one parse problem naming it, whether or not it mentions app.js', () => {
  for (const src of [HEAD + "\ntest('a', () => { ", "test('a', () => { "]) {
    const problems = suite({ files: { 'test/ui-broken.test.mjs': src } });
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], /^test\/ui-broken\.test\.mjs could not be parsed: /);
  }
  // A listed file that does not parse gets that one line, not "no longer reads" beside it.
  assert.equal(readers({ files: { [R1]: "test('a', () => { " } }).length, 1);
});

test('checkSuite: the first landing (no list at the base) passes with a full list', () => {
  assert.deepEqual(suite({ base: { ref: 'abc1234', files: new Set([L1, L2, OK]), list: null } }), []);
});

test('checkSuite: with no base, boot and list-hygiene rules run; time and added rules are skipped', () => {
  const NEW = 'test/ui-new-thing.test.mjs';
  const SLOW = 'test/slow-new.test.mjs';
  const problems = suite({
    base: null,
    files: { [NEW]: perTest(2), [SLOW]: "import { test } from 'node:test';\ntest('a', () => {});", [L2]: sharedBoot },
    timings: { [SLOW]: 25 },
    headList: list(L1, L2, 'test/ui-zz-added.test.mjs'),
  }).join('\n');
  assert.match(problems, /test\/ui-new-thing\.test\.mjs boots ui\/public\/app\.js inside each test/);
  assert.match(problems, /test\/ui-listed-b\.test\.mjs is on test\/suite-guard-offenders\.json but no longer boots/);
  assert.doesNotMatch(problems, /timed at/);
  assert.doesNotMatch(problems, /was added/);
});

test('checkSuite: problems come back sorted', () => {
  const problems = suite({ files: { 'test/ui-z.test.mjs': perTest(2), 'test/ui-a.test.mjs': perTest(2) } });
  assert.equal(problems.length, 2);
  assert.deepEqual(problems, [...problems].sort());
});

// ── rules: the source-text list ─────────────────────────────────────────────
const R1 = 'test/reads-app.test.mjs';
const R2 = 'test/reads-css.test.mjs';
const READS_APP = FS + "const APP = new URL('../ui/public/app.js', import.meta.url);\nreadFileSync(APP, 'utf8');";
const READS_CSS = "import { readStyleCss } from '../src/core/read-style-css.mjs';\nreadStyleCss();";
const NO_READ = "import { test } from 'node:test';\ntest('a', () => {});";
const texts = (sourceText) => ({ about: 'x', perTestBoot: [], sourceText, seams: 0 });
// A clean tree: two listed readers and one plain file.
const readers = ({ files = {}, now = { [R1]: '', [R2]: 'no behaviour to test' }, was = now, helpers = READ_HELPERS } = {}) => checkSuite({
  files: new Map(Object.entries({ [R1]: READS_APP, [R2]: READS_CSS, [OK]: NO_READ, ...files }).filter(([, src]) => src != null)),
  helpers, boots: boots(), timings: {}, list: texts(now),
  base: was && { ref: 'abc1234', files: new Set([R1, R2, OK]), list: was === 'no key' ? { about: 'x', perTestBoot: [] } : texts(was) },
});

test('source text: a tree whose list names exactly its readers is clean', () => {
  assert.deepEqual(readers(), []);
});

test('source text: a new reader of app.js fails, naming the file and what it reads; through a constant or a helper too', () => {
  const NEW = 'test/new-thing.test.mjs';
  for (const [src, what] of [
    [FS + "readFileSync(new URL('../ui/public/app.js', import.meta.url), 'utf8');", 'ui/public/app.js'],
    [READS_APP, 'ui/public/app.js'],
    ["import { readRepoFile } from './helpers/repo.mjs';\nreadRepoFile('ui/public/app.js');", 'ui/public/app.js'],
    ["import { BRIDGE } from './helpers/bridge.mjs';", 'test/helpers/bridge.mjs'],
  ]) {
    const problems = readers({ files: { [NEW]: src } });
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.ok(problems[0].startsWith(`${NEW} reads product source as text (${what})`), problems[0]);
    // Listing it is no way out: the base does not hold it.
    const listed = readers({ files: { [NEW]: src }, now: { [NEW]: 'mine', [R1]: '', [R2]: '' }, was: { [R1]: '', [R2]: '' } });
    assert.deepEqual(listed.map((p) => p.split(':')[0]), [`${NEW} was added to "sourceText" in ${LIST_FILE}`]);
  }
});

test('source text: a listed file that no longer reads source, or is gone, must leave the list', () => {
  assert.match(readers({ files: { [R2]: NO_READ } }).join('\n'), /^test\/reads-css\.test\.mjs is in "sourceText" .* but no longer reads product source: remove it/);
  assert.match(readers({ files: { [R2]: null } }).join('\n'), /^test\/reads-css\.test\.mjs is in "sourceText" .* but no longer exists: remove it/);
});

test('source text: against the base an entry may go and a reason may change; none may come', () => {
  assert.deepEqual(readers({ files: { [R2]: NO_READ }, now: { [R1]: 'a static import' }, was: { [R1]: '', [R2]: '' } }), []);
  const added = readers({ was: { [R1]: '' } });
  assert.equal(added.length, 1, added.join('\n'));
  assert.match(added[0], /^test\/reads-css\.test\.mjs was added to "sourceText" in test\/suite-guard-offenders\.json: .*abc1234/);
});

test('source text: a base without the key, or without the list, or no base at all, is not compared', () => {
  assert.deepEqual(readers({ was: 'no key' }), []);
  assert.deepEqual(readers({ was: null }), []);
});

test('source text: the entries are sorted, and each reason is a string', () => {
  assert.deepEqual(readers({ now: { [R2]: '', [R1]: '' } }), ['test/suite-guard-offenders.json must list the files of "sourceText" sorted.']);
  assert.deepEqual(readers({ now: { [R1]: '', [R2]: true } }), ['test/reads-css.test.mjs needs a string as its reason in "sourceText" of test/suite-guard-offenders.json ("" while nobody has judged it).']);
});

test('source text: a list without the key reports every reader', () => {
  const problems = checkSuite({ files: new Map([[R1, READS_APP]]), helpers: READ_HELPERS, boots: boots(), timings: {}, list: { about: 'x', perTestBoot: [], seams: 0 }, base: null });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^test\/reads-app\.test\.mjs reads product source as text/);
});

test('listFiles: "perTestBoot" gives the files that boot per test, "sourceText" the source readers; another name throws', () => {
  const repo = { files: new Map([[R1, READS_APP], [L1, perTest(2)], [OK, NO_READ], ['test/broken.test.mjs', '(']]), helpers: READ_HELPERS, boots: boots() };
  assert.deepEqual(listFiles(repo, 'perTestBoot'), [L1]);
  assert.deepEqual(listFiles(repo, 'sourceText'), [R1]);
  assert.throws(() => listFiles(repo, 'nope'), /unknown list "nope": perTestBoot or sourceText/);
});

// ── classifier: the test seams of a product file ────────────────────────────
for (const [name, src, want] of [
  ['the members of a _testing object, methods and getters too', 'export const _testing = { a: 1, reset() {}, get state() { return 1; }, b };', 4],
  ['a frozen _testing object', 'export const _testing = Object.freeze({ a, b });', 2],
  ['a _testing object that is named first and exported later', 'export { seams as _testing };\nconst seams = Object.freeze({ a, b, c });', 3],
  ['what a _testing object spreads in', 'const more = { a, b };\nexport const _testing = { ...more, c };', 3],
  ['a _testing whose members the file does not show, as one', "import { more } from './a.mjs';\nexport const _testing = { ...more, a };\n", 2],
  ['a _testing that a call makes, as one', 'export const _testing = make({ a, b, c });', 1],
  ['a _testing made by an Object call other than freeze, as one', 'export const _testing = Object.create({ a, b });', 1],
  ['every kind of export named _…', 'export function _reset() {}\nexport class _Box {}\nexport let _a = 1, b = 2, _c;\nexport async function* _walk() {}', 5],
  ['exports named …ForTest and …ForTests', 'export const setClockForTest = () => {};\nexport function resetForTests() {}', 2],
  ['the name an export list gives, not the local one', "const reset = 1, _own = 2;\nexport { reset as _reset, _own as own, reset as 'clearForTests' };", 2],
  ['a seam passed on from another module', "const _testing = { a, b };\nexport { _reset } from './a.mjs';\nexport { _testing } from './b.mjs';\nexport * as _all from './c.mjs';\nexport * from './d.mjs';", 3],
  ['the names of a destructured export', 'export const { a, _b, c: cForTests, d: { _e } = {}, f: _g = 1, ..._rest } = make();\nexport const [, _h, [i], ..._j] = make();', 7],
  ['a destructured _testing, as one', 'export const { _testing } = make({ a, b });', 1],
]) test(`seams: counted: ${name}`, () => { assert.equal(countSeams(src), want); });

for (const [name, src] of [
  ['a nested _testing property', "export function mount() { return { close, _testing: { state: () => 1 } }; }\nexport const view = { _testing: { a, b } };"],
  ['a _testing or a _name that is not exported', "import { _testing as other } from './a.mjs';\nconst _testing = { a, b };\nfunction _reset() {}"],
  ['an instance field or a method', 'export class Run { _sessionConstsForTest = null; _emit() {} }'],
  ['the two product names', 'export function materializeForTest() {}\nexport async function projectsForTests() {}'],
  ['a name that only holds the words', 'export const resetForTestsuite = 1, ForTesting = 2, a_ = 3;\nexport default function _named() {}'],
  ['a script with a first line for the shell', '#!/usr/bin/env node\nconst _x = 1;'],
]) test(`seams: not counted: ${name}`, () => { assert.equal(countSeams(src), 0); });

test('seams: a value made from itself ends', () => {
  assert.equal(countSeams('const a = { ...b, x }, b = { ...a, y };\nexport const _testing = { ...a, z };'), 4);
});

// ── rules: the number of test seams ─────────────────────────────────────────
const SRC_A = 'src/core/a.mjs';
const SRC_B = 'ui/routes/b.mjs';
// Two modules with three seams between them.
const PRODUCT = { [SRC_A]: 'export const _testing = { reset, setNow };\nexport const a = 1;', [SRC_B]: 'export function _resetForTests() {}' };
const seams = ({ product = {}, now = 3, was = now } = {}) => {
  const listed = (n) => ({ about: 'x', perTestBoot: [], sourceText: {}, ...(n === 'no key' ? {} : { seams: n }) });
  return checkSuite({
    files: new Map([[OK, NO_READ]]), boots: boots(), timings: {}, list: listed(now),
    product: new Map(Object.entries({ ...PRODUCT, ...product })),
    base: was && { ref: 'abc1234', files: new Set([OK]), list: was === 'no list' ? null : listed(was) },
  });
};

test('seams: a tree whose number is the count is clean', () => {
  assert.deepEqual(seams(), []);
});

test('seams: a new _testing member and a new …ForTests export each fail, and raising the number is no way out', () => {
  for (const product of [
    { [SRC_A]: 'export const _testing = { reset, setNow, peek };\nexport const a = 1;' },
    { 'plugins/x/index.mjs': 'export const clearForTests = () => {};' },
  ]) {
    const problems = seams({ product });
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], /^product code has 4 test seams, "seams" in test\/suite-guard-offenders\.json allows 3: /);
    const raised = seams({ product, now: 4, was: 3 });
    assert.equal(raised.length, 1, raised.join('\n'));
    assert.match(raised[0], /^"seams" in test\/suite-guard-offenders\.json went from 3 to 4: the number only shrinks \(compared with abc1234\)/);
  }
});

test('seams: a seam moved to another module passes, a new file included', () => {
  assert.deepEqual(seams({ product: { [SRC_A]: 'export const _testing = { reset };', 'src/core/c.mjs': 'export const _testing = Object.freeze({ setNow });' } }), []);
});

test('seams: with fewer seams than the number says, the guard names the number to write; writing it passes', () => {
  const product = { [SRC_B]: 'export function run() {}' };
  assert.deepEqual(seams({ product }), ['"seams" in test/suite-guard-offenders.json is 3, but product code has 2 test seams: set it to 2.']);
  assert.deepEqual(seams({ product, now: 2, was: 3 }), []);
});

test('seams: a list without the number, or with something else there, fails with the number to write', () => {
  for (const now of ['no key', '3', null]) {
    assert.deepEqual(seams({ now, was: 3 }), ['"seams" in test/suite-guard-offenders.json must be the number of test seams in product code: 3.']);
  }
});

test('seams: a base without the number, or without the list, or no base at all, is not compared', () => {
  assert.deepEqual(seams({ was: 'no key' }), []);
  assert.deepEqual(seams({ was: 'no list' }), []);
  assert.deepEqual(seams({ was: null }), []);
});

test('seams: a destructured export does not stop the count', () => {
  const src = "import { make } from './make.mjs';\nexport const { check } = make();";
  assert.deepEqual(seams({ product: { 'src/core/check.mjs': src } }), []);
});

test('seams: a product file that does not parse is one problem naming it, with no word on the number', () => {
  const problems = seams({ product: { [SRC_A]: 'export function _reset( {' } });
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /^src\/core\/a\.mjs could not be parsed: /);
});

// ── base resolution: resolveBase ────────────────────────────────────────────
const stubGit = (ok) => (args) => {
  if (!ok(args)) throw new Error(`git ${args.join(' ')} failed`);
  return 'a'.repeat(40);
};

test('resolveBase: WORCA_SUITE_GUARD_BASE=HEAD^1 that resolves returns { ref }', () => {
  const seen = [];
  const r = resolveBase({ WORCA_SUITE_GUARD_BASE: 'HEAD^1', GITHUB_ACTIONS: 'true' }, (args) => { seen.push(args.join(' ')); return 'a'.repeat(40); });
  assert.equal(typeof r.ref, 'string');
  assert.ok(r.ref.length > 0);
  assert.equal(r.skip, undefined);
  assert.ok(seen.some((s) => s.includes('rev-parse') && s.includes('HEAD^1')), seen.join('\n'));
});

test('resolveBase: a WORCA_SUITE_GUARD_BASE that does not resolve throws "is not a commit here"', () => {
  assert.throws(() => resolveBase({ WORCA_SUITE_GUARD_BASE: 'nope', GITHUB_ACTIONS: 'true' }, stubGit(() => false)),
    /WORCA_SUITE_GUARD_BASE=nope is not a commit here/);
});

test('resolveBase: WORCA_SUITE_GUARD_BASE=none skips, naming the variable, even in CI', () => {
  const r = resolveBase({ WORCA_SUITE_GUARD_BASE: 'none', GITHUB_ACTIONS: 'true' }, stubGit(() => true));
  assert.match(r.skip, /WORCA_SUITE_GUARD_BASE=none/);
});

test('resolveBase (R-ops-10): GITHUB_ACTIONS=true without the variable throws "no base commit"', () => {
  assert.throws(() => resolveBase({ GITHUB_ACTIONS: 'true' }, stubGit(() => true)), /no base commit/);
});

test('resolveBase: locally, the merge-base with origin/dev is the base; a failing merge-base skips', () => {
  const r = resolveBase({}, stubGit(() => true));
  assert.equal(typeof r.ref, 'string');
  const skipped = resolveBase({}, stubGit((args) => args[0] !== 'merge-base'));
  assert.match(skipped.skip, /origin\/dev/);
});

// ── live check on this tree ─────────────────────────────────────────────────
const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test('readRepo: the product files are what git tracks or would add; a copy without git is read from the disk', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'suite-guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (rel, text = 'export const a = 1;') => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
  for (const f of ['src/kept.mjs', 'src/gone.mjs', 'src/data.json', 'ui/public/app.js', 'plugins/x/a.cjs', 'extension/bg.js', 'tools/t.mjs', 'test/helpers/h.mjs']) write(f);
  write('.gitignore', 'dist/\n');
  const inRoot = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  inRoot('init');
  inRoot('add', '-A');
  rmSync(join(root, 'src/gone.mjs'));
  write('src/new é.mjs');
  write('extension/dist/built.js');
  const tracked = ['extension/bg.js', 'plugins/x/a.cjs', 'src/kept.mjs', 'src/new é.mjs', 'ui/public/app.js'];
  assert.deepEqual([...readRepo(root, null).product.keys()].sort(), tracked);
  rmSync(join(root, '.git'), { recursive: true });
  assert.deepEqual([...readRepo(root, null).product.keys()].sort(), ['extension/bg.js', 'extension/dist/built.js', ...tracked.slice(1)]);
});

test('the repo passes the suite guard', (t) => {
  const base = resolveBase(process.env, git);
  if (base.skip) t.diagnostic(`suite guard: base-dependent rules skipped (${base.skip})`);
  const repo = readRepo(ROOT, base.ref ?? null);
  assert.ok(repo.files.size > 1000, 'readRepo listed the top-level test files');
  assert.deepEqual(checkSuite(repo), []);
});

test('the offender list holds today\'s per-test-boot files', () => {
  const doc = JSON.parse(readFileSync(new URL('suite-guard-offenders.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(doc).sort(), ['about', 'perTestBoot', 'seams', 'sourceText']);
  const files = doc.perTestBoot;
  assert.ok(files.length >= 100, `the list holds ${files.length} files`);
  assert.ok(files.includes('test/ui-attribution.test.mjs'), 'a local boot() file is listed');
  assert.ok(files.includes('test/ui-chat-links-app.test.mjs'), 'a helper-wrapping-a-helper file is listed');
  assert.deepEqual(files, [...new Set(files)].sort());
});
