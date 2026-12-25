import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { allFiles } from '../tools/comments/files.mjs';
import { failureMessage, refusedMessage } from '../tools/comments/messages.mjs';
import { checkFiles } from '../tools/comments/tree.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MOST_WHY_COMMENTS = 2934;

const TOO_MANY = `there are more than ${MOST_WHY_COMMENTS} "// Why: " comments. Make the code say it instead: a better name, a small function. The limit does not grow.`;

test('the code of this repository explains itself', () => {
  const { files, refused, kept, failures } = checkFiles(ROOT, allFiles(ROOT));
  assert.ok(files > 1000, `git listed only ${files} files`);
  assert.equal(failures.length, 0, failureMessage(failures));
  assert.equal(refused.length, 0, refusedMessage(refused));
  const whys = kept.filter(({ label }) => label === 'Why');
  assert.ok(whys.length <= MOST_WHY_COMMENTS, TOO_MANY);
});
