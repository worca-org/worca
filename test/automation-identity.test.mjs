import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGithubOwnIdentity } from '../src/core/automation-identity.mjs';

const ghFor = (logins) => async ({ role, asPerson }) => ({ ok: true, json: { login: logins[asPerson ? 'person' : role] ?? null } });

test('split read and write tokens give both logins', async () => {
  const env = { WORCA_GH_READ_TOKEN: 'r', WORCA_GH_WRITE_TOKEN: 'w' };
  const own = await createGithubOwnIdentity({ ghApi: ghFor({ read: 'reader', write: 'writer' }), env })('o/r');
  assert.deepEqual([...own.logins].sort(), ['reader', 'writer']);
});

test('as a person adds the person\'s login', async () => {
  const env = { GH_TOKEN: 't', WORCA_GH_AS_PERSON: 'prefer', WORCA_BROKER_URL: 'http://127.0.0.1:1' };
  const seen = [];
  const ghApi = async (a) => { seen.push(a); return { ok: true, json: { login: a.asPerson ? 'alice' : 'bot' } }; };
  const own = await createGithubOwnIdentity({ ghApi, env })('o/r');
  assert.ok(seen.some((a) => a.asPerson === true && a.role === 'write'));
  assert.equal(own.complete, false);
});
