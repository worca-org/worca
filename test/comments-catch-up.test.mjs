import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main as comments } from '../tools/comments.mjs';
import { main as catchUp } from '../tools/comments-catch-up.mjs';
import { templateRepo } from './helpers/git-dir.mjs';

const lines = (...parts) => parts.map((part) => `${part}\n`).join('');

const LONG_COMMENT = lines('// Closes them in the order in which they were opened, since a later one', '// may still read an earlier one.').trimEnd();
const WHY = '// Why: a later file may still read an earlier one.';
const CLOSE_ALL = ['export function closeAll() {', '  open.forEach((file) => file.close());', '}'];

const OLD_FILES = {
  'src/list.mjs': lines('// The list of open files.', 'export const open = [];', '', LONG_COMMENT, ...CLOSE_ALL),
  'src/old.mjs': lines('// Nobody needs this.', 'export const old = 1;'),
  'src/page.css': lines('/* the page */', '.page { color: red; }'),
  'caps.json': lines('{ "src/list.mjs": 8 }'),
};

function workshop() {
  const folder = templateRepo('catch-up', { branch: 'dev', user: true, files: OLD_FILES });
  const git = (...args) => execFileSync('git', args, { cwd: folder, encoding: 'utf8' }).trim();
  const read = (file) => readFileSync(join(folder, file), 'utf8');
  const write = (file, text) => writeFileSync(join(folder, file), text);
  const change = (file, from, to) => {
    assert.ok(read(file).includes(from), `${file} holds "${from}"`);
    write(file, read(file).replace(from, to));
  };
  const commit = (message) => {
    git('add', '--all');
    git('commit', '-qm', message);
  };
  return { folder, git, read, write, change, commit };
}

function removeComments({ folder, git, change, write, commit }) {
  git('switch', '-q', 'dev');
  change('src/list.mjs', LONG_COMMENT, WHY);
  commit('Shorten the comments that stay');
  git('tag', 'comments/before');
  assert.equal(comments(['--fix', '--all'], { folder, print: () => {} }), 0);
  write('caps.json', lines('{ "src/list.mjs": 6 }'));
  commit('Remove the comments');
  git('tag', 'comments/after');
}

function run({ folder }, ...argv) {
  const printed = [];
  const say = (text) => printed.push(text);
  const code = catchUp(argv, { folder, print: say, warn: say });
  return { code, text: printed.join('\n') };
}

function mergeOf({ folder }, name) {
  return spawnSync('git', ['merge', '--no-edit', name], { cwd: folder, encoding: 'utf8' }).status;
}

function isStopped(shop, message, ...argv) {
  const head = shop.git('rev-parse', 'HEAD');
  const { code, text } = run(shop, ...argv);
  assert.equal(code, 1);
  assert.match(text, message);
  assert.match(text, /Nothing was changed\.$/);
  assert.equal(shop.git('rev-parse', 'HEAD'), head);
}

function featureBranch(shop) {
  const { git, change, write, commit, folder } = shop;
  git('switch', '-qc', 'feature');
  change('src/list.mjs', '// The list of open files.\nexport const open = [];', '// The list of open files.\n// A closed file leaves it.\nexport const open = new Set();');
  change('src/page.css', '.page { color: red; }', '.page { color: blue; } /* as on paper */');
  write('src/new.mjs', lines('// New here.', 'export const fresh = 1;'));
  rmSync(join(folder, 'src/old.mjs'));
  commit('Feature');
}

test('a caught-up branch keeps its code, loses its comments and merges the trunk without a conflict', () => {
  const shop = workshop();
  const { folder, git, read, write, commit } = shop;
  featureBranch(shop);
  removeComments(shop);
  write('src/later.mjs', lines('export const later = 1;'));
  commit('The trunk moves on');

  git('switch', '-q', 'feature');
  assert.equal(mergeOf(shop, 'dev'), 1, 'without the command the merge conflicts');
  git('merge', '--abort');

  const { code, text } = run(shop);
  assert.equal(code, 0, text);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(mergeOf(shop, 'dev'), 0);
  assert.equal(read('src/list.mjs'), lines('export const open = new Set();', '', WHY, ...CLOSE_ALL));
  assert.equal(read('src/page.css'), lines('.page { color: blue; }'));
  assert.equal(read('src/new.mjs'), lines('export const fresh = 1;'));
  assert.equal(read('caps.json'), lines('{ "src/list.mjs": 6 }'));
  assert.equal(existsSync(join(folder, 'src/old.mjs')), false);
  assert.equal(existsSync(join(folder, 'src/later.mjs')), true);

  assert.match(text, /src\/list\.mjs:1: The list of open files\. A closed file leaves it\./);
  assert.match(text, /src\/page\.css:2: as on paper/);
  assert.match(text, /src\/new\.mjs:1: New here\./);
  assert.doesNotMatch(text, /the page$/m, 'a comment that the trunk had too is not listed');
  assert.doesNotMatch(text, /changed the long form/);
});

test('a second run finds nothing to do', () => {
  const shop = workshop();
  featureBranch(shop);
  removeComments(shop);
  shop.git('switch', '-q', 'feature');
  assert.equal(run(shop).code, 0);
  const head = shop.git('rev-parse', 'HEAD');
  assert.deepEqual(run(shop), { code: 0, text: 'This branch is caught up already.' });
  assert.equal(shop.git('rev-parse', 'HEAD'), head);
});

test('a conflict in the first merge is left to the person, and the lost Why line is named after it', () => {
  const shop = workshop();
  const { git, change, read, commit } = shop;
  git('switch', '-qc', 'feature');
  change('src/list.mjs', '// may still read an earlier one.', '// may still read or write an earlier one.');
  commit('Other words');
  removeComments(shop);
  git('switch', '-q', 'feature');
  isStopped(shop, /Run "git merge [0-9a-f]{40}", resolve the conflicts.*\n {2}src\/list\.mjs\n/);
  assert.equal(git('status', '--porcelain'), '');

  assert.equal(mergeOf(shop, 'comments/before'), 1);
  git('checkout', '--ours', 'src/list.mjs');
  commit('Merge comments/before');
  const resolved = git('rev-parse', 'HEAD');
  const { code, text } = run(shop);
  assert.equal(code, 0, text);
  assert.equal(git('rev-parse', 'HEAD^1'), resolved);
  assert.match(text, /changed the long form[^\n]*\n {2}src\/list\.mjs: Why: a later file may still read an earlier one\.\n/);
  assert.doesNotMatch(read('src/list.mjs'), /\/\//);
  assert.equal(mergeOf(shop, 'dev'), 0);
});

test('nothing is changed when a file of the branch does not parse', () => {
  const shop = workshop();
  shop.git('switch', '-qc', 'feature');
  shop.write('src/broken.mjs', lines('// x', 'const = 1;'));
  shop.commit('Broken');
  removeComments(shop);
  shop.git('switch', '-q', 'feature');
  isStopped(shop, /Repair these files.*\n {2}src\/broken\.mjs: Unexpected token/);
});

test('a checkout with changes and a repository without the tags are refused', () => {
  const shop = workshop();
  featureBranch(shop);
  isStopped(shop, /Git does not know comments\/before\. .*git fetch --tags origin/);
  removeComments(shop);
  shop.git('switch', '-q', 'feature');
  shop.write('caps.json', '{}');
  isStopped(shop, /Commit or drop the changes/);
  assert.equal(shop.read('caps.json'), '{}');
});

test('a branch that stands on another one catches up with --on after it', () => {
  const shop = workshop();
  const { git, change, read, commit } = shop;
  featureBranch(shop);
  git('switch', '-qc', 'upper');
  change('src/new.mjs', '// New here.\nexport const fresh = 1;', '// New here, in the upper branch.\nexport const fresh = 2;');
  commit('Upper');
  removeComments(shop);

  git('switch', '-q', 'upper');
  isStopped(shop, /feature is not caught up yet/, '--on', 'feature');
  git('switch', '-q', 'feature');
  assert.match(run(shop).text, /with --on feature$/);
  git('switch', '-q', 'upper');
  const { code, text } = run(shop, '--on', 'feature');
  assert.equal(code, 0, text);
  assert.match(text, /src\/new\.mjs:1: New here, in the upper branch\./);
  assert.doesNotMatch(text, /as on paper/, 'the lower branch has listed its own comments');
  assert.equal(git('diff', '--name-only', 'feature', 'upper'), 'src/new.mjs');
  assert.equal(read('src/new.mjs'), lines('export const fresh = 2;'));
  assert.equal(mergeOf(shop, 'feature'), 0);
  assert.equal(mergeOf(shop, 'dev'), 0);
});
