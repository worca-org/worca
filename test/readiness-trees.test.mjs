import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, rmSync, existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../tools/readiness/proc.mjs';
import { assemble } from '../src/core/public-assets.mjs';
import { MARKER, cloneAt, hasSplitter, assertScratch, applySplit, sliceOneEquivalence, treeHash, resetTree, commitMigration, rehearseRollback, servedEquivalence, docsAndPackage } from '../tools/readiness/trees.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HEAD = run('git', ['-C', ROOT, 'rev-parse', 'HEAD']).stdout.trim();
const SPLIT = existsSync(join(ROOT, 'ui/public/parts.json'));
const IN_SCRATCH = existsSync(join(ROOT, '.git', MARKER));
const tmp = tmpDir('readiness-trees-');
after(() => rmSync(tmp, { recursive: true, force: true }));
const scratch = (t, name) => {
  const d = cloneAt(run, ROOT, HEAD, join(tmp, name)); t.after(() => rmSync(d, { recursive: true, force: true }));
  symlinkSync(join(ROOT, 'node_modules'), join(d, 'node_modules')); return d;
};
const git = (cwd, ...a) => { const r = run('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...a]); assert.equal(r.code, 0, r.stderr); };

test('assertScratch refuses an unmarked checkout (this repo, detached or not), a branch checkout and a dirty clone', (t) => {
  if (!IN_SCRATCH) assert.throws(() => assertScratch(run, ROOT), /not a readiness scratch clone/);
  const b = join(tmp, 'on-branch'); mkdirSync(b);
  git(b, 'init', '-q', '-b', 'main'); git(b, 'commit', '-q', '--allow-empty', '-m', 'one');
  writeFileSync(join(b, '.git', MARKER), '');
  assert.throws(() => assertScratch(run, b), /it is on refs\/heads\/main/);
  const d = scratch(t, 'dirty'); writeFileSync(join(d, 'stray.txt'), 'x');
  assert.throws(() => assertScratch(run, d), /the checkout has changes/);
});

test('two builds on the same commit give the same tree hash; the revert gives back the commit exactly', async (t) => {
  const base = scratch(t, 'base'); const mig = scratch(t, 'mig');
  if (SPLIT) return assert.rejects(applySplit(run, mig), /is already split/);
  const first = await applySplit(run, mig); const h1 = treeHash(run, mig);
  resetTree(run, mig, HEAD);
  await applySplit(run, mig); const h2 = treeHash(run, mig);
  assert.equal(h1, h2);
  assert.ok(first.changed.includes('ui/public/parts.json'));
  assert.ok(!existsSync(join(mig, 'ui/public/style.css')));
  const eq = await servedEquivalence(base, mig, () => [{ method: 'GET', path: '/api/x' }]);
  assert.equal(eq.css, true); assert.equal(eq.html, true);
  const m = commitMigration(run, mig);
  writeFileSync(join(mig, 'leftover.tmp'), 'x'); appendFileSync(join(mig, 'README.md'), '\nedited by a test\n');
  const r = rehearseRollback(run, mig, HEAD, m);
  assert.match(r.cleaned, /leftover\.tmp/); assert.match(r.cleaned, /README\.md/);
  assert.equal(r.diff, ''); assert.equal(r.status, ''); assert.equal(r.ok, true);
  assert.ok(existsSync(join(mig, 'node_modules')));
  const again = await applySplit(run, mig, { splitter: base });
  assert.equal(again.changed.length, first.changed.length);
  assert.equal(treeHash(run, mig), h1);
});

test('commitMigration commits what applySplit wrote, with no treeHash in between (readiness split, split:verify)', async (t) => {
  const mig = scratch(t, 'commit-direct');
  if (SPLIT) return assert.rejects(applySplit(run, mig), /is already split/);
  await applySplit(run, mig);
  const m = commitMigration(run, mig);
  assert.notEqual(m, HEAD);
  assert.equal(run('git', ['-C', mig, 'status', '--porcelain']).stdout, '');
  assert.equal(run('git', ['-C', mig, 'cat-file', '-e', `${m}:ui/public/parts.json`]).code, 0);
  assert.notEqual(run('git', ['-C', mig, 'cat-file', '-e', `${m}:ui/public/style.css`]).code, 0);
});

test('rehearseRollback fails when the reverted tree is not the given commit', (t) => {
  const d = scratch(t, 'rb-fail');
  appendFileSync(join(d, 'README.md'), '\nlater dev commit\n'); git(d, 'commit', '-qam', 'later');
  appendFileSync(join(d, 'README.md'), '\nthe "migration"\n'); git(d, 'commit', '-qam', 'migration');
  const m = run('git', ['-C', d, 'rev-parse', 'HEAD']).stdout.trim();
  const r = rehearseRollback(run, d, HEAD, m);
  assert.equal(r.ok, false); assert.match(r.diff, /README\.md/); assert.equal(r.status, '');
});

test('servedEquivalence reports a differing route table with the first differing index, extra trailing routes too', async (ctx) => {
  const base = scratch(ctx, 'eq-a'); const mig = scratch(ctx, 'eq-b');
  if (SPLIT) {
    for (const [kind, f] of [['css', 'style.css'], ['html', 'index.html']]) writeFileSync(join(base, 'ui/public', f), assemble(kind, f, join(base, 'ui/public')).text);
  }
  const seq = (tables) => { let n = 0; return () => tables[n++]; };
  const r = await servedEquivalence(base, mig, seq([[{ m: 'GET', p: '/a' }, { m: 'GET', p: '/b' }], [{ m: 'GET', p: '/b' }, { m: 'GET', p: '/a' }]]));
  assert.equal(r.routes, false); assert.equal(r.firstDiff.index, 0); assert.equal(r.ok, false);
  const t = await servedEquivalence(base, mig, seq([[{ m: 'GET', p: '/a' }], [{ m: 'GET', p: '/a' }, { m: 'GET', p: '/b' }]]));
  assert.equal(t.routes, false); assert.equal(t.firstDiff.index, 1);
});

test('sliceOneEquivalence: the home folders of the compared apps stay until the comparison has ended, also when it answers later', async () => {
  const mig = mkdtempSync(join(tmp, 'eq-late-')); mkdirSync(join(mig, 'tools/split-by-feature'), { recursive: true });
  writeFileSync(join(mig, 'tools/split-by-feature/equivalence.mjs'), "import { existsSync } from 'node:fs';\n"
    + 'export async function compareTrees(a, b, { home }) { const dir = home(); await null; return { dir, there: existsSync(dir) }; }\n');
  const r = await sliceOneEquivalence('/base', mig);
  assert.equal(r.there, true);
  assert.equal(existsSync(r.dir), false, 'and are gone afterwards');
});

const SPLITTER = (by) => `import { readFileSync, writeFileSync } from 'node:fs';
export const assertExpress = () => {};
export const planSplit = () => ({ problems: [], files: new Map([['split-by.txt', '${by}'], ['caps.txt', '10']]) });
export const serverCeiling = (dir) => Number(readFileSync(dir + '/caps.txt', 'utf8'));
export const writeFiles = (dir, files) => [...files].map(([name, text]) => { writeFileSync(dir + '/' + name, text); return name; });\n`;
function smallRepo(by) {
  const root = mkdtempSync(join(tmp, 'small-')); mkdirSync(join(root, 'tools'));
  for (const [f, text] of [['tools/split-by-feature.mjs', SPLITTER(by)], ['caps.txt', '90'], ['.gitignore', 'node_modules/\n']]) writeFileSync(join(root, f), text);
  git(root, 'init', '-q', '-b', 'main'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'one');
  const sha = run('git', ['-C', root, 'rev-parse', 'HEAD']).stdout.trim();
  return { root, sha, clone: () => cloneAt(run, root, sha, `${root}-clone`) };
}

test('applySplit refuses a checkout that is not a scratch clone and changes nothing in it', async () => {
  const { root } = smallRepo('own');
  git(root, 'checkout', '-q', '--detach');
  await assert.rejects(applySplit(run, root), /not a readiness scratch clone/);
  assert.equal(run('git', ['-C', root, 'status', '--porcelain']).stdout, '');
});

test('applySplit runs the splitter it was given, never the copy in the tree it splits, and gives the ceiling from before the split', async () => {
  const dir = smallRepo('the tree itself').clone();
  const { ceiling } = await applySplit(run, dir, { splitter: smallRepo('the given one').root });
  assert.equal(readFileSync(join(dir, 'split-by.txt'), 'utf8'), 'the given one');
  assert.deepEqual([ceiling, readFileSync(join(dir, 'caps.txt'), 'utf8')], [90, '10']);
});

test('resetTree and the rollback rehearsal clear the new and edited files a test run left, and keep node_modules', async () => {
  const { sha, clone } = smallRepo('own'); const dir = clone();
  mkdirSync(join(dir, 'node_modules')); writeFileSync(join(dir, 'node_modules/x.js'), '');
  const leaveFiles = () => { writeFileSync(join(dir, 'left.tmp'), 'x'); appendFileSync(join(dir, 'caps.txt'), 'edited'); };
  leaveFiles();
  resetTree(run, dir, sha);
  assert.equal(run('git', ['-C', dir, 'status', '--porcelain']).stdout, '');
  assert.ok(existsSync(join(dir, 'node_modules/x.js')));
  await applySplit(run, dir);
  const migration = commitMigration(run, dir);
  leaveFiles();
  assert.equal(rehearseRollback(run, dir, sha, migration).ok, true);
  assert.ok(existsSync(join(dir, 'node_modules/x.js')));
});

test('hasSplitter: true with tools/split-by-feature.mjs, false without it', () => {
  const d = mkdtempSync(join(tmp, 'splitter-'));
  assert.equal(hasSplitter(d), false);
  mkdirSync(join(d, 'tools'), { recursive: true }); writeFileSync(join(d, 'tools/split-by-feature.mjs'), '');
  assert.equal(hasSplitter(d), true);
});

test('docsAndPackage: nested route files need a feature-files.md line, the feature index.mjs files do not; npm pack must list the folders', () => {
  const d = mkdtempSync(join(tmp, 'dp-')); mkdirSync(join(d, 'docs'));
  writeFileSync(join(d, 'docs/design-system.md'), 'Every colour is a token in `:root` of `ui/public/shell/self-hosted.css` (served as `/style.css`)\n');
  writeFileSync(join(d, 'docs/feature-files.md'), '| `ui/routes/chat/ask.mjs` | 2 |\n| `ui/public/chat/chat-shell.css` | 1 |\n');
  const plan = { files: new Map([['ui/routes/index.mjs', 'i'], ['ui/routes/chat/index.mjs', 'i'], ['ui/routes/chat/ask.mjs', 'a'], ['ui/public/chat/chat-shell.css', 'c'], ['ui/public/style.css', null]]) };
  const pack = (files) => () => ({ code: 0, stdout: JSON.stringify([{ files: files.map((path) => ({ path })) }]), stderr: '' });
  const ok = docsAndPackage(pack(['ui/routes/index.mjs', 'ui/routes/chat/ask.mjs', 'ui/public/chat/chat-shell.css']), d, plan);
  assert.deepEqual([ok.ok, ok.notListed, ok.notPacked, ok.dirs], [true, [], [], ['ui/public/chat/']]);
  writeFileSync(join(d, 'docs/feature-files.md'), '| `ui/public/chat/chat-shell.css` | 1 |\n');
  assert.deepEqual(docsAndPackage(pack(['ui/routes/chat/ask.mjs']), d, plan).notListed, ['ui/routes/chat/ask.mjs']);
});
