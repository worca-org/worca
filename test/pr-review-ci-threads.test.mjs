import { test } from 'node:test';
import assert from 'node:assert/strict';
import { githubClient, ownLogin, GithubError } from '../plugins/pr-review/ci/threads.mjs';

const TOKEN = 'ghs_secret_token';
const gqlComment = (n, over = {}) => ({
  databaseId: n, id: `C${n}`, body: `body ${n}`, createdAt: `2026-12-01T00:00:${String(n % 60).padStart(2, '0')}Z`, isMinimized: false,
  authorAssociation: 'MEMBER', author: { login: 'alice', __typename: 'User' }, ...over,
});

function fake() {
  const f = { calls: [], threads: [], extra: {}, rest: {}, errors: null };
  f.fetch = async (url, init = {}) => {
    const u = new URL(url);
    f.calls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    const res = (status, body, headers = {}) => ({ status, headers: new Headers(headers), json: async () => body });
    if (u.pathname === '/graphql') {
      const { query, variables } = JSON.parse(init.body);
      if (f.errors) return res(200, { errors: [{ message: `leaks ${TOKEN}` }] });
      if (query.includes('minimizeComment')) return res(200, { data: { minimizeComment: { minimizedComment: { isMinimized: true } } } });
      if (query.includes('node(id')) {
        const all = f.extra[variables.id];
        const from = variables.after ? Number(variables.after) : 0;
        const nodes = all.slice(from, from + 2);
        const more = from + 2 < all.length;
        return res(200, { data: { node: { comments: { pageInfo: { hasNextPage: more, endCursor: String(from + 2) }, nodes } } } });
      }
      const from = variables.after ? Number(variables.after) : 0;
      const nodes = f.threads.slice(from, from + 2);
      return res(200, { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: from + 2 < f.threads.length, endCursor: String(from + 2) }, nodes } } } } });
    }
    const key = `${init.method} ${u.pathname}`;
    const hit = f.rest[key];
    if (typeof hit === 'function') return hit(u);
    if (hit) return res(hit.status ?? 200, hit.body ?? {}, hit.headers);
    return res(404, {});
  };
  return f;
}
const clientOf = (f, over = {}) => githubClient({ fetch: f.fetch, apiUrl: 'https://api.test', graphqlUrl: 'https://api.test/graphql', token: TOKEN, ...over });
const thread = (id, comments, over = {}) => ({ id: `T${id}`, isResolved: false, path: 'a.js', line: 3, comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: comments }, ...over });

test('reviewThreads: pages of threads and of a long thread\'s comments are all read, oldest first', async () => {
  const f = fake();
  f.threads = [thread(1, [gqlComment(1)]), thread(2, [gqlComment(2)]), thread(3, [gqlComment(3), gqlComment(4)])];
  f.threads[2].comments.pageInfo = { hasNextPage: true, endCursor: '0' };
  f.extra.T3 = [gqlComment(5), gqlComment(6), gqlComment(7)];
  const threads = await clientOf(f).reviewThreads({ repo: 'o/r', number: 4 });
  assert.deepEqual(threads.map((t) => t.id), [1, 2, 3]);
  assert.deepEqual(threads[2].comments.map((c) => c.id), [3, 4, 5, 6, 7]);
  assert.equal(threads[0].nodeId, 'T1');
  assert.equal(threads[0].comments[0].nodeId, 'C1');
});

test('Bot logins get the [bot] suffix and type Bot; users stay as they are', async () => {
  const f = fake();
  f.threads = [thread(1, [gqlComment(1, { author: { login: 'github-actions', __typename: 'Bot' } }), gqlComment(2, { author: { login: 'x[bot]', __typename: 'Bot' } }), gqlComment(3)])];
  const [t] = await clientOf(f).reviewThreads({ repo: 'o/r', number: 4 });
  assert.deepEqual(t.comments.map((c) => [c.user.login, c.user.type]), [['github-actions[bot]', 'Bot'], ['x[bot]', 'Bot'], ['alice', 'User']]);
  assert.equal(t.comments[0].author_association, 'MEMBER');
});

test('permission: the permission field decides; role_name is ignored; 404 is none', async () => {
  const f = fake();
  f.rest['GET /repos/o/r/collaborators/bob/permission'] = { body: { role_name: 'maintain', permission: 'write' } };
  f.rest['GET /repos/o/r/collaborators/ann/permission'] = { body: { role_name: 'admin', permission: 'read' } };
  f.rest['GET /repos/o/r/collaborators/eve/permission'] = { status: 404 };
  const c = clientOf(f);
  assert.equal(await c.permission({ repo: 'o/r', login: 'bob' }), 'write');
  assert.equal(await c.permission({ repo: 'o/r', login: 'ann' }), 'read');
  assert.equal(await c.permission({ repo: 'o/r', login: 'eve' }), '');
});

test('permission: 403, 429 and 500 throw GithubError with the status', async () => {
  const f = fake();
  for (const status of [403, 429, 500]) f.rest[`GET /repos/o/r/collaborators/u${status}/permission`] = { status };
  const c = clientOf(f);
  for (const status of [403, 429, 500]) {
    await assert.rejects(c.permission({ repo: 'o/r', login: `u${status}` }), (e) => e instanceof GithubError && e.status === status);
  }
});

test('reviewThreads: an outdated thread takes originalLine when line is null', async () => {
  const f = fake();
  f.threads = [thread(1, [gqlComment(1)], { line: null, originalLine: 12 }), thread(2, [gqlComment(2)], { line: 5, originalLine: 9 }), thread(3, [gqlComment(3)], { line: null })];
  const threads = await clientOf(f).reviewThreads({ repo: 'o/r', number: 4 });
  assert.deepEqual(threads.map((t) => t.line), [12, 5, null]);
});

test('collapse refuses a classifier other than RESOLVED or OUTDATED with no call', async () => {
  const f = fake();
  const c = clientOf(f);
  await assert.rejects(c.collapse({ nodeId: 'C1', classifier: 'SPAM' }), GithubError);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(await c.collapse({ nodeId: 'C1', classifier: 'OUTDATED' }), { isMinimized: true });
  assert.equal(f.calls[0].body.variables.classifier, 'OUTDATED');
});

test('a GraphQL errors answer throws GithubError and the token never appears in the message', async () => {
  const f = fake();
  f.errors = true;
  await assert.rejects(clientOf(f).reviewThreads({ repo: 'o/r', number: 4 }), (e) => e instanceof GithubError && !e.message.includes(TOKEN) && !e.message.includes('leaks'));
});

test('a non-2xx answer throws GithubError with the status and no body text', async () => {
  const f = fake();
  f.rest['GET /repos/o/r/pulls/4'] = { status: 500, body: { message: TOKEN } };
  await assert.rejects(clientOf(f).pullRequest({ repo: 'o/r', number: 4 }), (e) => e.status === 500 && !e.message.includes(TOKEN));
});

test('a next page off the API origin throws; pages on the origin are followed', async () => {
  const f = fake();
  const item = (id) => ({ id, body: 'b', user: { login: 'a', type: 'User' }, created_at: 'x' });
  f.rest['GET /repos/o/r/issues/4/comments'] = (u) => (u.searchParams.get('page')
    ? { status: 200, headers: new Headers(), json: async () => [item(2)] }
    : { status: 200, headers: new Headers({ link: '<https://api.test/repos/o/r/issues/4/comments?page=2>; rel="next"' }), json: async () => [item(1)] });
  assert.deepEqual((await clientOf(f).issueComments({ repo: 'o/r', number: 4 })).map((c) => c.id), [1, 2]);
  f.rest['GET /repos/o/r/issues/4/comments'] = { headers: { link: '<https://evil.test/x>; rel="next"' }, body: [item(1)] };
  await assert.rejects(clientOf(f).issueComments({ repo: 'o/r', number: 4 }), /left the API/);
});

test('reply, addIssueComment and the sent headers', async () => {
  const f = fake();
  f.rest['POST /repos/o/r/pulls/4/comments/9/replies'] = { status: 201, body: { id: 77 } };
  f.rest['POST /repos/o/r/issues/4/comments'] = { status: 201, body: { id: 78 } };
  const c = clientOf(f);
  assert.deepEqual(await c.reply({ repo: 'o/r', number: 4, rootId: 9, body: 'hi' }), { id: 77 });
  assert.deepEqual(await c.addIssueComment({ repo: 'o/r', number: 4, body: 'hi' }), { id: 78 });
  assert.equal(f.calls[0].headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(f.calls[0].headers['X-GitHub-Api-Version'], '2022-11-28');
});

test('ownLogin: the app slug or github-actions; a bad slug throws', () => {
  assert.equal(ownLogin({ appSlug: 'my-app' }), 'my-app[bot]');
  assert.equal(ownLogin({ appSlug: '' }), 'github-actions[bot]');
  assert.equal(ownLogin({}), 'github-actions[bot]');
  assert.throws(() => ownLogin({ appSlug: 'Bad Slug' }));
});
