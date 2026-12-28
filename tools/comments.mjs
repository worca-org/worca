#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { allFiles, changedFiles, namedFiles } from './comments/files.mjs';
import { gitLine } from './comments/git.mjs';
import { counted, deletedMessage, failureMessage, refusedMessage } from './comments/messages.mjs';
import { checkFiles, cleanFiles } from './comments/tree.mjs';

const USAGE = `usage: node tools/comments.mjs [--changed | FILE …] [--json]
       node tools/comments.mjs --fix (--all | --changed | FILE …) [--json]

Lists the comments that this repository does not allow; --fix deletes them.
--changed takes the files that differ from origin/dev, uncommitted ones too.`;

const OPTIONS = {
  all: { type: 'boolean' },
  changed: { type: 'boolean' },
  fix: { type: 'boolean' },
  json: { type: 'boolean' },
};

const EXIT = { clean: 0, found: 1, misused: 2 };

function readArguments(argv) {
  const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  const targets = [values.all, values.changed, positionals.length > 0].filter(Boolean).length;
  if (targets > 1) throw new Error('name files, or give one of --all and --changed');
  if (values.fix && !targets) throw new Error('--fix needs files, --changed or --all');
  return { ...values, names: positionals };
}

function chosenFiles(root, folder, { changed, names }) {
  if (changed) return changedFiles(root);
  if (names.length) return namedFiles(root, folder, names);
  return allFiles(root);
}

function checkText({ files, refused, kept, failures }) {
  const parts = [];
  if (refused.length) parts.push(refusedMessage(refused));
  if (failures.length) parts.push(failureMessage(failures));
  return parts.length ? parts.join('\n\n') : `${counted(files, 'file')}: no comment to delete, ${kept.length} may stay.`;
}

function fixText({ deleted, failures }) {
  return [deletedMessage(deleted), ...(failures.length ? [failureMessage(failures)] : [])].join('\n\n');
}

function taskFrom(argv, folder) {
  const choice = readArguments(argv);
  const root = gitLine(folder, ['rev-parse', '--show-toplevel']);
  return { ...choice, root, files: chosenFiles(root, folder, choice) };
}

export function main(argv, { folder = process.cwd(), print = console.log, warn = console.error } = {}) {
  let task;
  try {
    task = taskFrom(argv, folder);
  } catch (error) {
    warn(`${error.stderr?.trim() || error.message}\n\n${USAGE}`);
    return EXIT.misused;
  }
  const result = task.fix ? cleanFiles(task.root, task.files) : checkFiles(task.root, task.files);
  const text = task.fix ? fixText : checkText;
  print(task.json ? JSON.stringify(result, null, 1) : text(result));
  return result.failures.length || result.refused?.length ? EXIT.found : EXIT.clean;
}

const isStarted = process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (isStarted) process.exitCode = main(process.argv.slice(2));
