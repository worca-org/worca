// test/route-helpers.test.mjs
// The small request readers every route file shares (ui/routes/http.mjs): which run a query names, a store key in the
// path, and a yes/no or text field of a body. Only `keyParam` and `badRequest` write an answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { badRequest, keyParam, optBool, optStr, parseRunScope } from '../ui/routes/http.mjs';

/** A response that records what a helper sent. */
const fakeRes = () => ({
  sent: null, code: 200,
  status(n) { this.code = n; return this; },
  json(body) { this.sent = body; return this; },
});
const NOT_FOUND = { ok: false, status: 404, error: 'pipeline not found' };

test('parseRunScope: a workspace, a store key or a folder names the run', () => {
  assert.deepEqual(parseRunScope({ workspaceId: ' wks-team-0123abcd ' }), { ok: true, scope: { workspaceId: 'wks-team-0123abcd', projectKey: '', projectDir: null } });
  assert.deepEqual(parseRunScope({ projectKey: ' demo-0123abcd ' }), { ok: true, scope: { workspaceId: '', projectKey: 'demo-0123abcd', projectDir: null } });
  assert.deepEqual(parseRunScope({ projectDir: '/tmp/demo' }), { ok: true, scope: { workspaceId: '', projectKey: '', projectDir: resolve('/tmp/demo') } });
});

test('parseRunScope: a malformed id or key is an unknown run, and no name at all is a bad request', () => {
  for (const query of [{ workspaceId: '../evil' }, { workspaceId: 'demo-0123abcd' }, { projectKey: '../evil' }, { projectKey: 'Demo-0123ABCD' },
    { projectKey: '../evil', projectDir: '/tmp/demo' }, { workspaceId: '../evil', projectKey: 'demo-0123abcd' }]) {
    assert.deepEqual(parseRunScope(query), NOT_FOUND, JSON.stringify(query));
  }
  const none = { ok: false, status: 400, error: 'workspaceId, projectKey or projectDir is required' };
  for (const query of [{}, { projectKey: '  ' }, { projectKey: ['demo-0123abcd', 'demo-0123abcd'] }]) assert.deepEqual(parseRunScope(query), none, JSON.stringify(query));
});

test('keyParam: a store key passes; anything else has been answered with 404', () => {
  const storeKey = keyParam('key');
  const good = fakeRes();
  assert.equal(storeKey({ params: { key: 'demo-0123abcd' } }, good), 'demo-0123abcd');
  assert.equal(good.sent, null);
  for (const key of ['../evil', 'workspaces', 'demo-0123ABCD', undefined]) {
    const res = fakeRes();
    assert.equal(storeKey({ params: { key } }, res), null, String(key));
    assert.deepEqual([res.code, res.sent], [404, { error: 'pipeline not found' }], String(key));
  }
});

test('optBool and optStr: a field may be left out; a wrong one gets its sentence', () => {
  assert.equal(optBool({}, 'draft'), '');
  assert.equal(optBool({ draft: false }, 'draft'), '');
  for (const draft of ['true', 1, null, {}]) assert.equal(optBool({ draft }, 'draft'), 'draft must be a boolean', JSON.stringify(draft));
  for (const title of [undefined, null, '', 'abc']) assert.equal(optStr({ title }, 'title', 3), '', String(title));
  for (const title of ['abcd', 3, ['a']]) assert.equal(optStr({ title }, 'title', 3), 'title must be a string of at most 3 characters', JSON.stringify(title));
});

test('badRequest: a 400 with the sentence', () => {
  const res = fakeRes();
  badRequest(res, 'mode must be one or separate');
  assert.deepEqual([res.code, res.sent], [400, { error: 'mode must be one or separate' }]);
});
