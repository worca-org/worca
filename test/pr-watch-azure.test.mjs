import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as az from '../src/core/pr/azure.mjs';
import { prWatchJobLog, _testing as gitInfo } from '../src/core/git-info.mjs';

const PR = 'https://dev.azure.com/acme/My%20Project/_git/api/pullrequest/12';
const API = 'https://dev.azure.com/acme/My%20Project/_apis';
const REPO_API = `${API}/git/repositories/api`;
const ENV = { WORCA_ADO_READ_TOKEN: 'read-pat', WORCA_ADO_WRITE_TOKEN: 'write-pat' };
const BUILD = '0609b952-1397-4640-95ec-e00a01b2c241';
const STATUS = 'cbdc66da-9728-4af8-aada-9a5a32e4a226';
const MIN_REVIEWERS = 'fa4e907d-c16b-4a4c-9dfa-4906e5d171dd';
const REVIEWERS = '9c1d4ab3-1111-2222-3333-444455556666';
const EV = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

const res = (status, body, text = null) => ({ status, ok: status >= 200 && status < 300,
  json: async () => body, text: async () => (text ?? JSON.stringify(body)) });
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers });
    for (const r of routes) if (r.match.test(u) && (!r.method || r.method === (init.method || 'GET'))) return typeof r.reply === 'function' ? r.reply(u, init) : r.reply;
    throw new Error(`unrouted ${init.method || 'GET'} ${u}`);
  };
  fn.calls = calls;
  return fn;
}
afterEach(() => { az._testing.reset(); gitInfo.reset(); });

const token = (call) => Buffer.from(call.headers.authorization.replace(/^Basic /, ''), 'base64').toString().slice(1);
const evaluation = (id, status, cfg, context = {}) => ({ evaluationId: EV(id), status, context,
  configuration: { id, isEnabled: true, isBlocking: true, ...cfg } });
const prBody = (extra = {}) => ({
  pullRequestId: 12, status: 'active', mergeStatus: 'succeeded', isDraft: false,
  sourceRefName: 'refs/heads/feat/x', targetRefName: 'refs/heads/main',
  lastMergeSourceCommit: { commitId: 'sha1' }, lastMergeTargetCommit: { commitId: 'base-old' },
  createdBy: { uniqueName: 'me@acme.com', id: 'u-me' }, repository: { project: { id: 'proj-guid' } },
  reviewers: [
    { id: 'u-rev', uniqueName: 'rev@acme.com', displayName: 'Rev', vote: -10 },
    { id: 'u-wait', uniqueName: 'wait@acme.com', displayName: 'Wait', vote: -5 },
    { id: 'u-ok', uniqueName: 'ok@acme.com', displayName: 'Ok', vote: 10 },
    { id: REVIEWERS, uniqueName: '[My Project]\\Reviewers', displayName: 'Reviewers', vote: -10, isContainer: true },
  ],
  ...extra,
});
const threads = [
  { id: 5, status: 'active', comments: [
    { id: 1, commentType: 'text', content: 'please rename', author: { uniqueName: 'rev@acme.com' } },
    { id: 2, commentType: 'text', content: 'gone', isDeleted: true, author: { uniqueName: 'rev@acme.com' } },
  ] },
  { id: 6, status: 'fixed', comments: [{ id: 1, commentType: 'text', content: 'done already', author: { uniqueName: 'rev@acme.com' } }] },
  { id: 7, comments: [{ id: 1, commentType: 'system', content: 'Rev voted -10', author: { uniqueName: 'rev@acme.com' } }] },
  { id: 8, status: 'pending', comments: [{ id: 3, commentType: 'text', content: 'and this', author: { uniqueName: 'other@acme.com' } }] },
];
const statuses = [
  { id: 1, state: 'pending', context: { genre: 'ci', name: 'lint' } },
  { id: 2, state: 'failed', context: { genre: 'ci', name: 'lint' }, targetUrl: 'https://ci/lint' },
  { id: 3, state: 'failed', context: { genre: 'sec', name: 'scan' } },
];
const evaluations = [
  evaluation(1, 'rejected', { type: { id: BUILD, displayName: 'Build' }, settings: { displayName: 'PR build', buildDefinitionId: 41 } }, { buildId: 900 }),
  evaluation(2, 'approved', { type: { id: BUILD }, isBlocking: false, settings: { displayName: 'Optional build', buildDefinitionId: 42 } }, { buildId: 901 }),
  evaluation(3, 'broken', { type: { id: BUILD }, settings: { displayName: 'No build' } }),
  evaluation(4, 'notApplicable', { type: { id: BUILD }, settings: { displayName: 'Path filtered' } }, { buildId: 902 }),
  evaluation(5, 'rejected', { type: { id: STATUS }, settings: { statusGenre: 'sec', statusName: 'scan' } }),
  evaluation(6, 'rejected', { type: { id: MIN_REVIEWERS, displayName: 'Minimum reviewers' } }),
];
function snapshotRoutes({ pr = prBody(), evals = evaluations, prStatuses = statuses, baseBuilds = [], baseStatuses = [], behindCount = 0 } = {}) {
  return [
    { match: /\/pullRequests\/12\?api-version=7\.1$/, reply: res(200, pr) },
    { match: /\/pullRequests\/12\/threads\?/, reply: res(200, { value: threads }) },
    { match: /\/pullRequests\/12\/statuses\?/, reply: res(200, { value: prStatuses }) },
    { match: /\/policy\/evaluations\?/, reply: res(200, { value: evals }) },
    { match: /\/refs\?filter=/, reply: res(200, { value: [{ name: 'refs/heads/main-old', objectId: 'nope' }, { name: 'refs/heads/main', objectId: 'base-live' }] }) },
    { match: /\/diffs\/commits\?/, reply: res(200, { behindCount, aheadCount: 1 }) },
    { match: /\/build\/builds\?definitions=/, reply: (u) => res(200, { value: baseBuilds.filter((b) => u.includes(`definitions=${b.def}&`)) }) },
    { match: /\/commits\/base-live\/statuses\?/, reply: res(200, { value: baseStatuses }) },
  ];
}

test('snapshot: PR facts, live base, policy checks, statuses, unresolved threads and rejecting votes in the watcher\'s shape; the log of a failed build comes without its secrets', async () => {
  const f = fakeFetch(snapshotRoutes({ behindCount: 3 }));
  az._testing.setFetch(f);
  const snap = await az.prWatchSnapshot({ prUrl: PR, env: ENV });
  assert.equal(snap.ok, true, snap.error);
  const { contexts, threads: th, reviews, ...facts } = snap.pr;
  assert.deepEqual(facts, { url: PR, state: 'OPEN', branch: 'feat/x', headSha: 'sha1', base: 'main', baseSha: 'base-live',
    author: { login: 'me@acme.com' }, mergeable: 'MERGEABLE', behindBy: 3,
    baseFailing: [], basePassing: [], basePending: [], baseSettled: true });

  assert.deepEqual(contexts.map((c) => [c.type, c.databaseId ?? c.context, c.isRequired, c.conclusion ?? c.state]), [
    ['check', 900, true, 'FAILURE'],
    ['check', 901, false, 'SUCCESS'],
    ['status', 'No build', true, 'ERROR'],
    ['status', 'sec/scan', true, 'FAILURE'],
    ['status', 'ci/lint', false, 'FAILURE'],
  ]);
  assert.equal(contexts[0].detailsUrl, 'https://dev.azure.com/acme/My%20Project/_build/results?buildId=900');

  assert.deepEqual(th.map((t) => [t.nodeId, t.isResolved, t.comments.map((c) => c.databaseId)]),
    [[5, false, ['5.1']], [6, true, ['6.1']], [7, true, []], [8, false, ['8.3']]]);
  assert.deepEqual(th[0].comments[0], { databaseId: '5.1', body: 'please rename', author: { login: 'rev@acme.com' }, authorAssociation: 'MEMBER' });
  assert.deepEqual(reviews.map((r) => r.databaseId), ['u-rev:-10', 'u-wait:-5']);

  const ev = f.calls.find((c) => c.url.includes('/policy/evaluations'));
  assert.ok(ev.url.startsWith(`${API}/policy/evaluations?artifactId=${encodeURIComponent('vstfs:///CodeReview/CodeReviewId/proj-guid/12')}`));
  assert.match(ev.url, /api-version=7\.1-preview\.1$/);
  const diff = f.calls.find((c) => c.url.includes('/diffs/commits'));
  assert.equal(diff.url, `${REPO_API}/diffs/commits?baseVersion=base-live&baseVersionType=commit&targetVersion=sha1&targetVersionType=commit&$top=1&api-version=7.1`);
  assert.ok(f.calls.some((c) => c.url === `${API}/build/builds?definitions=41&branchName=${encodeURIComponent('refs/heads/main')}&queryOrder=queueTimeDescending&$top=20&api-version=7.1`));
  for (const c of f.calls) { assert.equal(c.method, 'GET'); assert.equal(token(c), 'read-pat'); }

  const pat = 'ghp_' + 'A1b2C3d4E5'.repeat(4);
  const key = 'sk-ant-api03-' + 'q9W8e7R6t5'.repeat(5);
  az._testing.setFetch(fakeFetch([
    { match: /\/timeline/, reply: res(200, { records: [{ type: 'Task', result: 'failed', name: 'Tests', log: { id: 4 }, issues: [{ type: 'error', message: `push with ${pat} refused` }] }] }) },
    { match: /\/logs\/4/, reply: res(200, null, `2026-10-08T10:00:00.0000000Z ANTHROPIC_API_KEY=${key}\n2026-10-08T10:00:01.0000000Z FAIL the assertion`) },
  ]));
  const log = await prWatchJobLog({ prUrl: PR, databaseId: 77, env: ENV });
  assert.equal(log.ok, true, log.error);
  for (const secret of [pat, key]) assert.equal(log.text.includes(secret), false, log.text);
  assert.match(log.text, /^## Tests\npush with [\s\S]*FAIL the assertion$/);

  az._testing.setFetch(fakeFetch([{ match: /\/diffs\/commits\?/, reply: res(429, {}) }, ...snapshotRoutes()]));
  assert.equal((await az.prWatchSnapshot({ prUrl: PR, env: ENV })).class, 'rate-limit', 'a limited host is no branch that is up to date');
});

