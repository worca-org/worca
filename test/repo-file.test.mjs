import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repoFileError } from '../src/shared/repo-file.mjs';

test('repoFileError accepts a repo-relative json path', () => {
  assert.equal(repoFileError('.worca/pr-review/fix.json'), null);
});

test('repoFileError refuses unsafe or non-json paths', () => {
  for (const bad of ['/abs.json', 'a/../b.json', './a.json', 'a//b.json', '-x.json', 'a\\b.json', 'x.txt', '', '  ', null, 7, 'a\0b.json', `${'a'.repeat(196)}.json`]) {
    assert.equal(typeof repoFileError(bad), 'string', String(bad));
  }
});
