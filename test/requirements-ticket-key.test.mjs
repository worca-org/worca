// test/requirements-ticket-key.test.mjs — the tracker-neutral ticket key helpers (KEY_MAX, normKey, checkKey, projectOfKey, sameKey).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEY_MAX, PROJECT_MAX, normKey, checkKey, projectOfKey, sameKey } from '../src/core/requirements/ticket-key.mjs';

const JIRA = { re: /^[A-Za-z][A-Za-z0-9_]*-\d+$/, upperCase: true, keyExample: 'SHOP-124' };
const GITHUB = { re: /^[\w.-]+\/[\w.-]+#\d+$/, upperCase: false, keyExample: 'owner/repo#12' };

test('the limits are 200', () => {
  assert.equal(KEY_MAX, 200);
  assert.equal(PROJECT_MAX, 200);
});

test('projectOfKey cuts a GitHub key at the last # and a Jira key at the last dash', () => {
  assert.equal(projectOfKey('Octo/Shop#12'), 'Octo/Shop');
  assert.equal(projectOfKey('acme/my-app#3'), 'acme/my-app');
  assert.equal(projectOfKey('SHOP-124'), 'SHOP');
});

test('normKey keeps the case unless the format upper-cases', () => {
  assert.equal(normKey(GITHUB, 'Octo/Shop#12'), 'Octo/Shop#12');
  assert.equal(normKey(JIRA, 'shop-124'), 'SHOP-124');
});

test('sameKey ignores case', () => {
  assert.equal(sameKey('Octo/Shop#12', 'octo/shop#12'), true);
  assert.equal(sameKey('Octo/Shop#12', 'octo/shop#13'), false);
});

test('checkKey returns the normalised key and throws 400 for a key the format rejects', () => {
  assert.equal(checkKey(' Octo/Shop#12 ', GITHUB), 'Octo/Shop#12');
  assert.equal(checkKey('shop-124', JIRA), 'SHOP-124');
  for (const bad of ['nope', '', 42, undefined, `${'a'.repeat(KEY_MAX)}-1`]) {
    assert.throws(() => checkKey(bad, JIRA), (e) => e.code === 'BAD_REQUEST' && /such as SHOP-124/.test(e.message));
  }
});
