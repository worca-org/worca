import test from 'node:test';
import assert from 'node:assert/strict';
import { githubReviewOps, githubReviewRequest } from '../src/core/automation-github.mjs';

test('githubReviewRequest: COMMENT stays a comment, exactly today\'s body', () => {
  const review = { event: 'COMMENT', body: 'b', comments: [] };
  assert.deepEqual(githubReviewRequest({ commitId: 'abc', review }), { commit_id: 'abc', event: 'COMMENT', body: 'b', comments: [] });
  assert.equal('commit_id' in githubReviewRequest({ review }), false);
});

test('githubReviewRequest: REQUEST_CHANGES is sent as is', () => {
  const out = githubReviewRequest({ commitId: 'abc', review: { event: 'REQUEST_CHANGES', body: 'b', comments: [], score: 40 } });
  assert.equal(out.event, 'REQUEST_CHANGES');
  assert.equal('score' in out, false);
});

test('githubReviewRequest: never an approval', () => {
  for (const event of ['APPROVE', 'approve', undefined, 'DISMISS']) {
    assert.equal(githubReviewRequest({ review: { event, body: 'b', comments: [] } }).event, 'COMMENT');
  }
});

test('githubReviewOps.review posts one review with the write role', async () => {
  const calls = [];
  const ops = githubReviewOps(async (a) => { calls.push(a); return { ok: true }; });
  const review = { event: 'REQUEST_CHANGES', body: 'b', comments: [] };
  await ops.review({ repo: 'o/r', number: '7', commitId: 'abc', review });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].role, 'write');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].path, 'repos/o/r/pulls/7/reviews');
  assert.deepEqual(calls[0].body, githubReviewRequest({ commitId: 'abc', review }));
});

test('githubReviewOps.prFiles lists file names, and hands a failure back as is', async () => {
  const ok = githubReviewOps(async () => ({ ok: true, json: [{ filename: 'a.js' }] }));
  assert.deepEqual(await ok.prFiles({ repo: 'o/r', number: 7 }), { ok: true, files: ['a.js'] });
  const bad = { ok: false, status: 404 };
  assert.equal(await githubReviewOps(async () => bad).prFiles({ repo: 'o/r', number: 7 }), bad);
});

test('githubPermissionOps: role_name wins, permission is the fallback, 404 is no role, a failed read is not ok', async () => {
  const { githubPermissionOps } = await import('../src/core/automation-github.mjs');
  const ask = (reply) => githubPermissionOps(async () => reply).permission({ repo: 'o/r', login: 'a b' });
  assert.deepEqual(await ask({ ok: true, json: { role_name: 'maintain', permission: 'write' } }), { ok: true, role: 'maintain' });
  assert.deepEqual(await ask({ ok: true, json: { permission: 'Read' } }), { ok: true, role: 'read' });
  assert.deepEqual(await ask({ ok: false, status: 404 }), { ok: true, role: '' });
  assert.equal((await ask({ ok: false, status: 500, error: 'x' })).ok, false);
  const seen = [];
  await githubPermissionOps(async (a) => { seen.push(a); return { ok: true, json: {} }; }).permission({ repo: 'o/r', login: 'a b' });
  assert.equal(seen[0].path, 'repos/o/r/collaborators/a%20b/permission');
  assert.equal(seen[0].role, undefined);
});

test('githubReviewOps.getPr and reviewBodies: paths, roles and mapping', async () => {
  const seen = [];
  const ops = githubReviewOps(async (a) => { seen.push(a); return a.path.endsWith('/pulls/7') ? { ok: true, json: { state: 'open' } }
    : { ok: true, json: [{ user: { login: 'Bot', type: 'Bot' }, body: 'B', commit_id: 'abc', author_association: 'MEMBER', state: 'COMMENTED' }, { user: null, body: null }] }; });
  assert.deepEqual(await ops.getPr({ repo: 'o/r', number: 7 }), { ok: true, pr: { state: 'open' } });
  assert.deepEqual(await ops.reviewBodies({ repo: 'o/r', number: 7 }), { ok: true, items: [{ login: 'Bot', body: 'B', commitId: 'abc', userType: 'Bot', association: 'MEMBER', state: 'COMMENTED' }, { login: '', body: '', commitId: null, userType: null, association: null, state: null }] });
  assert.equal(seen[1].path, 'repos/o/r/pulls/7/reviews?per_page=100');
  assert.equal(seen[0].role, undefined);
  const bad = { ok: false, status: 500 };
  assert.equal(await githubReviewOps(async () => bad).reviewBodies({ repo: 'o/r', number: 7 }), bad);
});
