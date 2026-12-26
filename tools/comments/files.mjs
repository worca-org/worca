import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import { gitLine, gitNames } from './git.mjs';

const LANGUAGES = { '.mjs': 'js', '.js': 'js', '.cjs': 'js', '.css': 'css', '.html': 'html' };

const LEFT_OUT = [
  /^assets\//,
  /^docs\//,
  /^plans\//,
  /(^|\/)fixtures\//,
  /\.min\.js$/,
  /^\.claude\/skills\/worca-changelog\/template\.html$/,
];

const NEW_FILES = ['--others', '--exclude-standard'];

export function languageOf(file) {
  if (LEFT_OUT.some((pattern) => pattern.test(file))) return null;
  return LANGUAGES[extname(file)] ?? null;
}

const readable = (root, files) => files.filter((file) => languageOf(file) && existsSync(join(root, file)));

export const allFiles = (root) => readable(root, gitNames(root, ['ls-files', '-z']));

export function changedFiles(root) {
  const base = gitLine(root, ['merge-base', 'HEAD', 'origin/dev']);
  const changed = gitNames(root, ['diff', '--name-only', '--no-renames', '-z', base]);
  const added = gitNames(root, ['ls-files', '-z', ...NEW_FILES]);
  return readable(root, [...new Set([...changed, ...added])]);
}

export function namedFiles(root, folder, names) {
  const files = gitNames(folder, ['ls-files', '-z', '--full-name', '--error-unmatch', '--cached', ...NEW_FILES, '--', ...names]);
  return readable(root, [...new Set(files)]);
}
