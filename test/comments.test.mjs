import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { allFiles } from '../tools/comments/files.mjs';
import { failureMessage, refusedMessage } from '../tools/comments/messages.mjs';
import { checkFiles } from '../tools/comments/tree.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MOST_WHY_COMMENTS = 550;

const tooMany = (count) => `there are ${count} "// Why: " comments, the most is ${MOST_WHY_COMMENTS}. Make the code say it instead: a better name, a small function. The limit does not grow.`;

test('no comment but the allowed kinds, and no more "// Why:" lines than the limit', () => {
  const { files, refused, kept, failures } = checkFiles(ROOT, allFiles(ROOT));
  assert.ok(files > 1000, `git listed only ${files} files`);
  assert.equal(failures.length, 0, failureMessage(failures));
  assert.equal(refused.length, 0, refusedMessage(refused));
  const whys = kept.filter(({ label }) => label === 'Why');
  assert.ok(whys.length <= MOST_WHY_COMMENTS, tooMany(whys.length));
});
