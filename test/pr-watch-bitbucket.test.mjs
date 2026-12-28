import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as bb from '../src/core/pr/bitbucket.mjs';
import { _testing as gitInfo } from '../src/core/git-info.mjs';

const PR = 'https://bitbucket.org/acme/api/pull-requests/12';
const ENV = { WORCA_BB_READ_TOKEN: 'read-tok', WORCA_BB_WRITE_TOKEN: 'write-tok' };
const HEAD = 'a'.repeat(40); const BASE = 'b'.repeat(40);
const ME = '{me}'; const REV = '{rev}'; const STRANGER = '{x}';
const res = (status, body, { location = null, text = null } = {}) => ({ status, ok: status >= 200 && status < 300,
  headers: { get: (k) => (k.toLowerCase() === 'location' ? location : null) }, json: async () => body, text: async () => (text ?? JSON.stringify(body)) });
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined, headers: init.headers || {} });
    for (const r of routes) if (r.match.test(u) && (!r.method || r.method === (init.method || 'GET'))) return typeof r.reply === 'function' ? r.reply(u, init) : r.reply;
    throw new Error(`unrouted ${init.method || 'GET'} ${u}`);
  };
  fn.calls = calls;
  return fn;
}
afterEach(() => { bb._testing.reset(); gitInfo.reset(); });

const prBody = (extra = {}) => ({ id: 12, state: 'OPEN', draft: false, title: 'T',
  source: { branch: { name: 'feat/x' }, commit: { hash: HEAD.slice(0, 12) }, repository: { full_name: 'acme/api' } },
  destination: { branch: { name: 'main' } }, author: { uuid: ME },
  reviewers: [{ uuid: REV }], participants: [{ user: { uuid: REV, display_name: 'Rev' }, state: 'changes_requested' }, { user: { uuid: ME }, state: 'approved' }],
  ...extra });
const comments = [
  { id: 1, content: { raw: 'please rename' }, user: { uuid: REV } },
  { id: 2, content: { raw: 'and this' }, user: { uuid: STRANGER }, parent: { id: 1 } },
  { id: 3, content: { raw: 'done already' }, user: { uuid: REV }, resolution: { type: 'resolved' } },
  { id: 4, content: { raw: 'draft' }, user: { uuid: REV }, pending: true },
  { id: 5, content: { raw: 'gone' }, user: { uuid: REV }, deleted: true, parent: { id: 1 } },
];
function routes({ pr = prBody(), priv = false, conflicts = [], headStatuses, baseStatuses = [], behind = 2 } = {}) {
  const hs = headStatuses || [
    { key: '{pipe-41}', name: 'Pipeline #41 for feat/x', state: 'FAILED', url: 'https://bitbucket.org/acme/api/addon/pipelines/home#!/results/41' },
    { key: 'sonar', name: 'Sonar', state: 'SUCCESSFUL', url: 'https://sonar.example.com/x' },
  ];
  return [
    { match: /\/pullrequests\/12$/, reply: res(200, pr) },
    { match: /\/refs\/branches\?q=/, reply: (u) => res(200, { values: [decodeURIComponent(u).includes('"main"')
      ? { name: 'main', target: { hash: BASE } } : { name: 'feat/x', target: { hash: HEAD } }] }) },
    { match: new RegExp(`/commit/${HEAD}/statuses`), reply: res(200, { values: hs }) },
    { match: new RegExp(`/commit/${BASE}/statuses`), reply: res(200, { values: baseStatuses }) },
    { match: /\/pullrequests\/12\/comments\?/, reply: res(200, { values: comments }) },
    { match: /\/repositories\/acme\/api\?fields=is_private$/, reply: res(200, { is_private: priv }) },
    { match: /\/pullrequests\/12\/conflicts\?/, reply: res(200, { values: conflicts }) },
    { match: /\/commits\?include=/, reply: res(200, { values: Array.from({ length: behind }, (_, i) => ({ hash: String(i) })) }) },
  ];
}

test('snapshot: facts with FULL shas, statuses as checks, threads by root, trust and reviews in the watcher\'s shape', async () => {
  const f = fakeFetch(routes());
  bb._testing.setFetch(f);
  const snap = await bb.prWatchSnapshot({ prUrl: PR, env: ENV });
  assert.equal(snap.ok, true, snap.error);
  const { contexts, threads, reviews, ...facts } = snap.pr;
  assert.deepEqual(facts, { url: PR, state: 'OPEN', branch: 'feat/x', base: 'main', author: { login: ME }, headSha: HEAD, baseSha: BASE,
    mergeable: 'MERGEABLE', behindBy: 2, baseFailing: [], basePassing: [], basePending: [], baseSettled: true });
  assert.deepEqual(contexts.map((c) => [c.type, c.databaseId ?? c.context, c.conclusion ?? c.state, c.runId ?? null, c.isRequired]),
    [['check', 41, 'FAILURE', null, false], ['status', 'Sonar', 'SUCCESS', null, false]]);
  assert.equal(contexts[0].name, bb.PIPELINES_CHECK, 'a Pipelines status has one stable name, whatever its build number');
  assert.deepEqual(threads.map((t) => [t.nodeId, t.isResolved, t.comments.map((c) => [c.databaseId, c.authorAssociation])]),
    [[1, false, [[1, 'MEMBER'], [2, 'NONE']]], [3, true, [[3, 'MEMBER']]]], 'public repo: a stranger is NONE; drafts and deleted comments are out');
  assert.deepEqual(reviews.map((r) => [r.databaseId, r.state, r.author.login, r.authorAssociation]), [[`${REV}:changes_requested`, 'CHANGES_REQUESTED', REV, 'MEMBER']]);
  for (const c of f.calls) { assert.equal(c.method, 'GET'); assert.equal(c.headers.authorization, 'Bearer read-tok'); }
});

