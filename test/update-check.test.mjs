import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVersion, compareVersions } from '../src/core/update-check.mjs';

test('compareVersions follows SemVer precedence', () => {
  const cmp = (a, b) => compareVersions(parseVersion(a), parseVersion(b));
  assert.equal(cmp('1.13.1', '1.13.1'), 0);
  assert.equal(cmp('1.13.1', '1.14.0'), -1);
  assert.equal(cmp('2.0.0', '1.99.99'), 1);
  assert.equal(cmp('1.14.0-rc.1', '1.14.0'), -1, 'a prerelease sorts before its release');
  assert.equal(cmp('1.14.0-rc.2', '1.14.0-rc.10'), -1, 'numeric identifiers compare as numbers');
  assert.equal(cmp('1.14.0-rc.1', '1.14.0-rc.1.1'), -1, 'more identifiers win when the rest is equal');
  assert.equal(cmp('1.14.0-1', '1.14.0-rc'), -1, 'numeric identifiers sort before alphanumeric');
  assert.equal(cmp('1.2.3+a', '1.2.3+b'), 0, 'build metadata is ignored');
});

