#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { CannotCatchUp, catchUp } from './comments/catch-up.mjs';
import { gitLine } from './comments/git.mjs';
import { excerpt } from './comments/messages.mjs';

const NEXT = `Next, in the branch's folder: bash tools/tests-catch-up.sh
It merges dev itself. A branch without that file uses the one of a dev checkout.`;

const USAGE = `usage: node tools/comments-catch-up.mjs [--on LOWER_BRANCH]

Brings the checked-out branch over the commit that deleted the comments. Get the
two tags first:
  git fetch --tags origin
Stacked branches: the lowest one first, then each next one with --on and the
name of the branch below it. Nothing is fetched or pushed.

${NEXT}`;

const LOST = 'This branch had changed the long form of these comments. Write each one again that is still true:';
const DELETED = 'These comments of this branch are gone. Where correct code looks wrong, write "// Why: " and one short sentence:';

function resultText({ lost, deleted }, branch) {
  const lines = ['Caught up with the comment removal. Nothing was pushed.'];
  if (lost.length) lines.push('', LOST, ...lost.map(({ file, text }) => `  ${file}: ${text}`));
  if (deleted.length) lines.push('', DELETED, ...deleted.map(({ file, line, text }) => `  ${file}:${line}: ${excerpt(text)}`));
  lines.push('', NEXT, `A branch that stands on this one is next: check it out, then run this command with --on ${branch}`);
  return lines.join('\n');
}

export function main(argv, { folder = process.cwd(), print = console.log, warn = console.error } = {}) {
  try {
    const { values } = parseArgs({ args: argv, options: { on: { type: 'string' } } });
    const root = gitLine(folder, ['rev-parse', '--show-toplevel']);
    const result = catchUp(root, values.on);
    print(result ? resultText(result, gitLine(root, ['rev-parse', '--abbrev-ref', 'HEAD'])) : 'This branch is caught up already.');
    return 0;
  } catch (error) {
    warn(error instanceof CannotCatchUp ? error.message : `${error.stderr?.trim() || error.message}\n\n${USAGE}`);
    return 1;
  }
}

const isStarted = process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (isStarted) process.exitCode = main(process.argv.slice(2));
