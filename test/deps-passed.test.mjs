// test/deps-passed.test.mjs — every dep a function of the browser that takes `{ deps }` or `deps` reads is handed to it, and nothing is
// handed over for nothing (test/helpers/passed-deps.mjs). The same for what the parts of the New run form share.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { passedDeps, sharedParts } from './helpers/passed-deps.mjs';

const PUBLIC = fileURLToPath(new URL('../ui/public/', import.meta.url));
/** Every script of the browser, by its path. */
const sources = () => {
  const files = {};
  for (const name of readdirSync(PUBLIC, { recursive: true }).map((n) => String(n).replaceAll('\\', '/'))) {
    if (/\.m?js$/.test(name) && !/(^|\/)vendor\//.test(name)) files[`ui/public/${name}`] = readFileSync(join(PUBLIC, name), 'utf8');
  }
  return files;
};
const PAGE = `import { createPart } from './part.mjs';
export function createPage({ host, deps }) {
  const { state, open, hint = null } = deps;
  if (deps.panel) deps.panel.close();
  deps.back = 'chat';
  return createPart({ deps, page: { state, open, hint, host, note: deps.note || '' } });
}`;
const PART = 'export function createPart({ deps, page }) { const local = () => { const deps = {}; return deps.mine; }; return () => [deps.runs.get(page), local()]; }';
const found = (call) => passedDeps({ 'app.js': `import { createPage } from './page.mjs';\n${call}`, 'page.mjs': PAGE, 'part.mjs': PART }).found.map((f) => `${f.kind}: ${f.name.split(' ')[0]}`).sort();
const deps = (list) => `createPage({ host, deps: { ${list} } });`;
const ALL = 'state, open: (...a) => open(...a), get panel() { return panel; }, get runs() { return runs; }, get back() { return back; }, set back(v) { back = v; }';

test('the check: a list that fits is fine, with or without the deps that have a stand-in of their own', () => {
  assert.deepEqual(found(deps(ALL)), []);
  assert.deepEqual(found(deps(`${ALL}, hint: '?', note: 'n'`)), []);
});

test('the check: what is missing is named, also when a part of the page reads it, or when it is only asked for', () => {
  assert.deepEqual(found(deps(ALL.replace('state, ', ''))), ['not passed: state']);
  assert.deepEqual(found(deps(ALL.replace('get runs() { return runs; }, ', ''))), ['not passed: runs']);
  assert.deepEqual(found(deps(ALL.replace('get panel() { return panel; }, ', ''))), ['not passed: panel']);
  assert.deepEqual(found(deps(ALL).replace('host, ', '')), ['not passed: host']);
});

test('the check: a dep nobody reads, and one that is written without a setter', () => {
  assert.deepEqual(found(deps(`${ALL}, mine: 1`)), ['never read: mine']);
  assert.deepEqual(found(deps(ALL.replace(', set back(v) { back = v; }', ''))), ['no setter: back']);
  assert.deepEqual(found(deps(ALL.replace('get back() { return back; }, set back(v) { back = v; }', 'back'))), ['no setter: back']);
});

test('the check: ++ writes too, one stand-in does not cover a bare read, and a part that cannot be found may read anything', () => {
  const kinds = (page, list) => passedDeps({ 'app.js': `import { createPage } from './page.mjs';\ncreatePage({ deps: { ${list} } });`, 'page.mjs': page }).found.map((f) => `${f.kind}: ${f.name.split(' ')[0]}`);
  assert.deepEqual(kinds('export function createPage({ deps }) { return () => ++deps.seq; }', 'get seq() { return seq; }'), ['no setter: seq']);
  assert.deepEqual(passedDeps({ 'app.js': "import { createPage } from './page.mjs';\nconst o = {}; createPage(o);", 'page.mjs': PAGE, 'part.mjs': PART }).skipped, ['app.js createPage'], 'a list that is not written out');
  assert.deepEqual(kinds('export function createPage({ deps }) { const all = deps.list || []; return () => [all, deps.list.length]; }', ''), ['not passed: list']);
  assert.deepEqual(kinds("export function createPage({ deps }) { return import('./part.mjs').then((m) => m.createPart({ deps })); }", 'open'), []);
});

test('the check: a function that takes deps itself, in any place, and one written as an arrow', () => {
  const read = (page, call) => { const { found: f, whole } = passedDeps({ 'app.js': `import { mountPage } from './page.mjs';\n${call}`, 'page.mjs': page });
    return [f.map((x) => `${x.kind}: ${x.name.split(' ')[0]}`).sort(), whole]; };
  const PLAIN = 'export function mountPage(doc, deps = {}) { const { win } = deps; return [win, label(deps)]; }\nconst label = (deps) => deps.title || "";';
  assert.deepEqual(read(PLAIN, 'mountPage(document, { win, title });'), [[], []]);
  assert.deepEqual(read(PLAIN, 'mountPage(document, { doc });'), [['never read: doc', 'not passed: win'], []]);
  assert.deepEqual(read(PLAIN, 'mountPage(document);'), [['not passed: win'], []], 'no list at all');
  assert.deepEqual(read('export function mountPage(doc, deps) { return deps ? deps.win : doc; }', 'mountPage(document);'), [[], ['page.mjs mountPage']], 'no list, and the function asks');
  assert.deepEqual(read('export function mountPage(doc, deps = { win: 1 }) { return deps.win; }', 'mountPage(document);'), [[], []], 'no list, and the function has one');
  assert.deepEqual(read('export function mountPage(doc, { deps = {} } = {}) { return deps.win || doc; }', 'mountPage(document); mountPage(document, {});'), [[], []], 'no list, and each dep has a stand-in');
  assert.deepEqual(read(PLAIN, 'mountPage(...[document], { win });'), [[], []], 'no telling which argument is the list');
  assert.deepEqual(read(`${PLAIN}\nclass Page { static { mountPage(document, { win }); } }`, ''), [[], []], 'a static block');
  assert.deepEqual(read('export function mountPage(doc, { deps } = {}) { return deps.win; }', 'mountPage(document, { deps: { doc } });'), [['never read: doc', 'not passed: win'], []], 'a list inside the second argument');
  assert.deepEqual(read('export const mountPage = function mountPage({ deps }) { return deps.win; };', 'mountPage({ deps: {} });'), [['not passed: win'], []], 'a function with a name of its own');
  assert.deepEqual(read('export function mountPage(deps) { return deps?.title || ""; }', 'mountPage({});'), [[], []], 'a stand-in behind ?.');
  assert.deepEqual(read(PLAIN, 'export const f = (mountPage) => mountPage(document, { doc });'), [[], []], 'a local function of the same name');
  assert.deepEqual(read('export function mountPage({ deps: { win, ...rest } }) { return [win, rest.b]; }', 'mountPage({ deps: { win, b } });'), [[], ['page.mjs mountPage']]);
  assert.deepEqual(read('export function mountPage({ deps }) { return (0, other)(deps); }', 'mountPage({ deps: { win } });'), [[], ['page.mjs mountPage']]);
  assert.deepEqual(read('export function mountPage({ deps }) { return ["a"].map((k) => deps[k]); }', 'mountPage({ deps: { win } });'), [[], ['page.mjs mountPage']]);
});

test('every function under ui/public that takes deps gets the ones it reads, and only those', () => {
  const { found: points, checked, skipped, whole } = passedDeps(sources());
  assert.ok(checked > 70, `only ${checked} calls were read: the check no longer knows how the app hands its deps over`);
  // Lists that a function makes for several callers, or that a table of renderers hands on.
  assert.deepEqual(skipped.sort(), ['ui/public/app.js renderMarkdown', 'ui/public/artifacts/render.mjs renderMarkdown', 'ui/public/chat/open-links.mjs openArtifactViewer',
    'ui/public/run-page/open-artifact.mjs openArtifactViewer', 'ui/public/team-policy/required-plugins.mjs handleTeamSkillClick', 'ui/public/team-policy/required-plugins.mjs handleTeamSkillClick', 'ui/public/tool-files.mjs loadPreview'],
    'write the deps out as an object where the function is called, so that this test can read them');
  // A preview picks its renderer from a table, and loads the Office one on demand.
  assert.deepEqual(whole.sort(), ['ui/public/artifacts/preview.mjs renderPreview', 'ui/public/artifacts/render.mjs renderArtifact', 'ui/public/artifacts/stage.mjs officeLite'],
    'read each dep by its name (`deps.x`, `const { x } = deps`) and hand `deps` only to a function this test can find: else a value nobody reads goes unnoticed');
  assert.equal(points.map((p) => `${p.kind}: ${p.name}, ${p.at}`).join('\n'), '',
    'pass what is read, drop what is not; a dep that may be missing says what stands in for it (`const { x = null } = deps`, `deps.x || null`)');
});

test('the check of a shared object: a name nobody puts there, one nobody reads, one written without a setter, one put there twice, a let without a getter', () => {
  const page = (one, two, app = 'const page = createPage(); const { a } = page; page.b = 1;') => sharedParts({
    'app.js': app, 'one.mjs': `export function createOne({ form }) { ${one} }`, 'two.mjs': `export function createTwo({ form }) { ${two} }`,
  }, { name: 'form', outside: { 'app.js': 'page' } }).found.map((f) => f.split(' (')[0]);
  const TWO = 'let b; return { get b() { return b; }, set b(v) { b = v; } };';
  assert.deepEqual(page('const a = () => form.b; return { a };', TWO), []);
  assert.deepEqual(page('const a = () => form.c; return { a };', TWO), ['nobody puts it there: c']);
  assert.deepEqual(page('const a = 1; const d = 2; return { a, d };', TWO), ['never read: d']);
  assert.deepEqual(page('const a = 1; return { a };', TWO.replace(', set b(v) { b = v; }', '')), ['no setter: b']);
  assert.deepEqual(page('const a = 1; return { a };', TWO.replace('return {', 'const a = 2; return { a,')), ['twice: a']);
  assert.deepEqual(page('let a = 1; const d = () => { a = 2; }; return { a, d };', TWO, 'const page = createPage(); const { a, d } = page; page.b = 1;'), ['a copy of what changes, give it a getter: a']);
  assert.deepEqual(page('const a = 1; return { a };', TWO, 'const { a, b } = page;'), ['copied, and it changes: b']);
});

test('the parts of the New run form read of each other only what a part puts there', () => {
  const files = Object.fromEntries(Object.entries(sources()).filter(([name]) => name === 'ui/public/app.js' || name.startsWith('ui/public/new-run/')));
  const { found: points, names } = sharedParts(files, { name: 'form', outside: { 'ui/public/app.js': 'newRunForm' } });
  assert.ok(names > 60, `only ${names} names were seen: the check no longer knows how the parts share`);
  assert.equal(points.join('\n'), '');
});
