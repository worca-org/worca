import { test } from 'node:test';
import assert from 'node:assert/strict';
import createTaskSource from '../plugins/github-source/connector/index.mjs';
import { fakeGithubIssues } from './helpers/fake-github-issues.mjs';

function site(o = {}) {
  const gh = fakeGithubIssues(o);
  const ctx = { apiVersion: 1, config: { token: 'tok', closeOnComplete: o.close ?? 'no' }, log: () => {},
    state: { get: async () => null, set: async () => {} } };
  return { gh, src: createTaskSource(ctx, { fetch: gh.fetch }) };
}

const RESULT = { status: 'completed', summary: 'All done', links: [{ title: 'PR', url: 'https://github.com/Acme/API/pull/9' }] };
async function report(move, { state = 'open', reason = null, ...more } = {}) {
  const s = site({ issues: [{ repo: 'Acme/API', number: 7, state, state_reason: reason }], ...more });
  const out = await s.src.reportResult('Acme/API#7', { ...RESULT, move });
  const i = s.gh.issue('Acme/API', 7);
  return { out, comment: i.comments.at(-1), issue: i, calls: s.gh.requests.map((r) => r.method),
    patches: s.gh.requests.filter((r) => r.method === 'PATCH').map((r) => r.body), ...s };
}

test('a status move: closed as not planned, reopened, completed from not planned; already there; a value GitHub has not', async () => {
  const np = await report({ status: 'not_planned', name: 'Closed as not planned' });
  assert.deepEqual(np.patches, [{ state: 'closed', state_reason: 'not_planned' }]);
  const reopen = await report({ status: 'open', name: 'Open' }, { state: 'closed', reason: 'completed' });
  assert.deepEqual([reopen.patches, reopen.out.moved], [[{ state: 'open' }], { from: 'Closed', to: 'Open' }]);
  const fix = await report({ status: 'completed', name: 'Closed' }, { state: 'closed', reason: 'not_planned' });
  assert.deepEqual(fix.patches, [{ state: 'closed', state_reason: 'completed' }]);
  assert.deepEqual((await report({ status: 'open', name: 'Open' })).patches, []);
  const odd = await report({ status: 'wontfix', name: "Won't fix" });
  assert.deepEqual([odd.patches, odd.out.moved], [[], null]);
});

