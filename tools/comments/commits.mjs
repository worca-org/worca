import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { languageOf } from './files.mjs';
import { git, gitLine, gitNames } from './git.mjs';
import { decode } from './text.mjs';

const REGULAR_FILE = /^100/;

export const commitOf = (root, name) => gitLine(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`]);

export const includes = (root, commit, ancestor) => spawnSync('git', ['merge-base', '--is-ancestor', ancestor, commit], { cwd: root }).status === 0;

export const changedBetween = (root, from, to) => gitNames(root, ['diff-tree', '-r', '-z', '--no-renames', '--name-only', from, to]);

function sourceOf(root, { blob, file }) {
  try {
    return decode(git(root, ['cat-file', 'blob', blob], { encoding: 'buffer' }));
  } catch {
    throw new Error(`${file} is not UTF-8 text`);
  }
}

export function sourcesIn(root, commit, names) {
  const wanted = new Set(names);
  return gitNames(root, ['ls-tree', '-r', '-z', commit])
    .map((entry) => /^(\d+) \w+ (\w+)\t(.+)$/s.exec(entry))
    .map(([, mode, blob, file]) => ({ mode, blob, file }))
    .filter(({ mode, file }) => wanted.has(file) && languageOf(file) && REGULAR_FILE.test(mode))
    .map((entry) => ({ ...entry, source: sourceOf(root, entry) }));
}

export function commitTree(root, tree, parents, message) {
  return gitLine(root, ['commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', message]);
}

function storedEntry(root, { mode, file, source }) {
  const blob = gitLine(root, ['hash-object', '-w', '--stdin'], { input: source });
  return `${mode} ${blob}\t${file}\0`;
}

export function treeWith(root, commit, sources) {
  const folder = mkdtempSync(join(tmpdir(), 'worca-comments-'));
  const env = { ...process.env, GIT_INDEX_FILE: join(folder, 'index') };
  try {
    git(root, ['read-tree', commit], { env });
    git(root, ['update-index', '-z', '--index-info'], { env, input: sources.map((source) => storedEntry(root, source)).join('') });
    return gitLine(root, ['write-tree'], { env });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export function mergeTrees(root, { ours, theirs, base }) {
  const from = base ? [`--merge-base=${base}`] : [];
  const args = ['merge-tree', '--write-tree', '--no-messages', '--name-only', '-z', ...from, ours, theirs];
  const { status, stdout, stderr } = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (status > 1 || status === null) throw new Error(stderr || 'git merge-tree did not run');
  const [tree, ...conflicts] = stdout.split('\0').filter(Boolean);
  return { tree, conflicts };
}
