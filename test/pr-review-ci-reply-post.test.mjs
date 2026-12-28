import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { main, NO_ANSWER } from '../plugins/pr-review/ci/reply-post.mjs';
import { AUTOMATION_MARKER } from '../src/core/automations.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const NOW = Date.parse('2026-12-15T12:00:00Z');
const LOGIN = 'github-actions[bot]';
const POINT = '<!-- pr-review:issue 0123456789ab -->';
const HEAD = 'a'.repeat(40);
const reached = JSON.stringify({ version: 1, kind: 'reached', spentUsd: 25, limitUsd: 20, capUsd: 5, unknown: 0, inProgress: 0, resetsAt: '2027-01-01T00:00:00.000Z' });

const gql = (c) => ({ databaseId: c.id, id: c.nodeId, body: c.body, createdAt: c.at, isMinimized: Boolean(c.min), authorAssociation: 'MEMBER',
  author: { login: c.login.replace('[bot]', ''), __typename: c.login.endsWith('[bot]') ? 'Bot' : 'User' } });

function world({ threads, issueComments = [], failReply = false, failCollapse = false, head = HEAD, failHead = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'post-'));
  const w = { dir, calls: [], threads, issueComments };
  w.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    w.calls.push({ method: init.method, path: u.pathname, body });
    const res = (b, status = 200) => ({ status, headers: new Headers(), json: async () => b });
    if (u.pathname === '/graphql') {
      if (body.query.includes('minimizeComment')) {
        if (failCollapse) return res({ errors: [{ message: 'no' }] });
        const target = w.threads.flatMap((t) => t.comments).find((c) => c.nodeId === body.variables.id);
        target.min = true;
        return res({ data: { minimizeComment: { minimizedComment: { isMinimized: true } } } });
      }
      return res({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: w.threads.map((t) => ({
        id: t.nodeId, isResolved: Boolean(t.resolved), path: 'a.js', line: 1, comments: { pageInfo: { hasNextPage: false }, nodes: t.comments.map(gql) } })) } } } } });
    }
    if (u.pathname === '/repos/o/r/pulls/7') return failHead ? res({}, 500) : res({ head: { sha: head } });
    const reply = /\/pulls\/7\/comments\/(\d+)\/replies$/.exec(u.pathname);
    if (reply && init.method === 'POST') {
      if (failReply) return res({}, 500);
      const t = w.threads.find((x) => x.comments[0].id === Number(reply[1]));
      t.comments.push({ id: 900 + t.comments.length, nodeId: `N${t.comments.length}`, body: body.body, login: LOGIN, at: '2026-12-15T11:00:00Z' });
      return res({ id: 1 }, 201);
    }
    if (u.pathname === '/repos/o/r/issues/7/comments') {
      if (init.method === 'POST') { w.issueComments.push({ id: 5, body: body.body, user: { login: LOGIN, type: 'Bot' }, created_at: 'x' }); return res({ id: 5 }, 201); }
      return res(w.issueComments);
    }
    return res({}, 404);
  };
  w.answers = (list) => { const f = join(dir, `a-${Math.random()}.json`); writeFileSync(f, JSON.stringify({ version: 1, answers: list })); return f; };
  w.threadsFile = (ids, over = {}) => {
    const f = join(dir, `t-${Math.random()}.json`);
    const comment = (id, login, type) => ({ id, nodeId: `X${id}`, body: 'b', user: { login, type }, author_association: 'MEMBER', created_at: '2026-12-14T10:00:00Z', isMinimized: false });
    writeFileSync(f, JSON.stringify({ version: 1, repo: 'o/r', ownLogin: LOGIN, pr: { number: 7, title: 't', body: 'b', html_url: 'https://x/pull/7', user: { login: 'u' }, head: { sha: HEAD },
      base: { ref: 'main', repo: { full_name: 'o/r' } } }, threads: ids.map((id) => ({ id, nodeId: `T${id}`, path: 'a.js', line: 1, answeredId: id + 1,
      comments: [comment(id, 'github-actions[bot]', 'Bot'), comment(id + 1, 'bob', 'User')] })), ...over }));
    return f;
  };
  w.held = (text = reached) => { const f = join(dir, `h-${Math.random()}.json`); writeFileSync(f, text); return f; };
  w.run = (extra) => main(['--worca-app', ROOT, '--repo', 'o/r', '--number', '7', '--login', LOGIN, ...extra], { fetch: w.fetch, now: () => NOW, env: { GH_TOKEN: 't', GITHUB_API_URL: 'https://api.test', GITHUB_GRAPHQL_URL: 'https://api.test/graphql' } });
  w.mutations = () => w.calls.filter((c) => c.method === 'POST' && !(c.path === '/graphql' && !c.body.query.includes('minimizeComment')));
  return w;
}
const thread = (id, over = {}) => ({ nodeId: `T${id}`, resolved: false, comments: [
  { id, nodeId: `R${id}`, body: `Point\n${POINT}`, login: LOGIN, at: '2026-12-14T10:00:00Z' },
  { id: id + 1, nodeId: `U${id}`, body: 'still true?', login: 'bob', at: '2026-12-14T11:00:00Z' }], ...over });
const answer = (id, disposition = 'kept', reply = 'Thanks @bob, see https://x.y') => ({ threadId: id, answeredId: id + 1, reply, disposition });
const quiet = (t) => t.mock.method(process.stdout, 'write', () => true);

test('a reply starts with the two marker lines, @name is cleaned, and kept never collapses', async (t) => {
  quiet(t);
  const w = world({ threads: [thread(10), thread(20)] });
  assert.equal(await w.run(['--answers', w.answers([answer(10)])]), 0);
  const post = w.calls.find((c) => c.path.endsWith('/replies'));
  const lines = post.body.body.split('\n');
  assert.equal(lines[0], AUTOMATION_MARKER);
  assert.equal(lines[1], '<!-- pr-review:answer 11 -->');
  assert.ok(lines[2].includes('@​bob'));
  assert.ok(!w.calls.some((c) => c.body?.query?.includes('minimizeComment')));
});

test('fixed minimizes the root with RESOLVED, withdrawn with OUTDATED; no call targets another author', async (t) => {
  quiet(t);
  const w = world({ threads: [thread(10), thread(20)] });
  assert.equal(await w.run(['--answers', w.answers([answer(10, 'fixed'), answer(20, 'withdrawn')]), '--threads', w.threadsFile([10, 20])]), 0);
  const mins = w.calls.filter((c) => c.body?.query?.includes('minimizeComment')).map((c) => [c.body.variables.id, c.body.variables.classifier]);
  assert.deepEqual(mins, [['R10', 'RESOLVED'], ['R20', 'OUTDATED']]);
  assert.ok(w.mutations().every((c) => c.path === '/graphql' || /comments\/(10|20)\/replies$/.test(c.path)));
});

test('a resolved thread and a thread not ours post nothing', async (t) => {
  quiet(t);
  const notOurs = thread(30);
  notOurs.comments[0].login = 'other[bot]';
  const noPoint = thread(40);
  noPoint.comments[0].body = 'plain';
  const w = world({ threads: [thread(20, { resolved: true }), notOurs, noPoint] });
  assert.equal(await w.run(['--answers', w.answers([answer(20), answer(30)])]), 0);
  assert.equal(await w.run(['--answers', w.answers([answer(40), answer(50)])]), 0);
  assert.deepEqual(w.mutations(), []);
});

test('a newer comment after the answered one does not stop the reply', async (t) => {
  quiet(t);
  const newer = thread(10);
  newer.comments.push({ id: 99, nodeId: 'U99', body: 'and another', login: 'bob', at: '2026-12-14T12:00:00Z' });
  const w = world({ threads: [newer] });
  assert.equal(await w.run(['--answers', w.answers([answer(10)])]), 0);
  assert.equal(w.calls.filter((c) => c.path.endsWith('/replies')).length, 1);
});

test('a chosen thread without an answer gets the one sentence with its marker, and is never collapsed', async (t) => {
  quiet(t);
  const w = world({ threads: [thread(10), thread(20)] });
  assert.equal(await w.run(['--answers', w.answers([answer(10, 'fixed')]), '--threads', w.threadsFile([10, 20])]), 0);
  const posted = w.calls.filter((c) => c.path.endsWith('/replies'));
  assert.deepEqual(posted.map((c) => c.path), ['/repos/o/r/pulls/7/comments/10/replies', '/repos/o/r/pulls/7/comments/20/replies']);
  assert.equal(posted[1].body.body, `${AUTOMATION_MARKER}\n<!-- pr-review:answer 21 -->\n${NO_ANSWER}`);
  const mins = w.calls.filter((c) => c.body?.query?.includes('minimizeComment')).map((c) => c.body.variables.id);
  assert.deepEqual(mins, ['R10']);
});

test('a new head at Post posts the reply and collapses nothing; a failed head read collapses nothing and exits 1', async (t) => {
  quiet(t);
  const moved = world({ threads: [thread(10)], head: 'b'.repeat(40) });
  assert.equal(await moved.run(['--answers', moved.answers([answer(10, 'fixed')]), '--threads', moved.threadsFile([10])]), 0);
  assert.equal(moved.calls.filter((c) => c.path.endsWith('/replies')).length, 1);
  assert.ok(!moved.calls.some((c) => c.body?.query?.includes('minimizeComment')));
  const failing = world({ threads: [thread(10)], failHead: true });
  assert.equal(await failing.run(['--answers', failing.answers([answer(10, 'fixed')]), '--threads', failing.threadsFile([10])]), 1);
  assert.equal(failing.calls.filter((c) => c.path.endsWith('/replies')).length, 1);
  assert.ok(!failing.calls.some((c) => c.body?.query?.includes('minimizeComment')));
  const bare = world({ threads: [thread(10), thread(20)] });
  assert.equal(await bare.run(['--answers', bare.answers([answer(10, 'fixed')])]), 0);
  assert.ok(!bare.calls.some((c) => c.body?.query?.includes('minimizeComment')));
});

test('a threads file for another PR or repository exits 2 with zero calls', async (t) => {
  quiet(t);
  const w = world({ threads: [thread(10), thread(20)] });
  assert.equal(await w.run(['--threads', w.threadsFile([10], { repo: 'o/other' })]), 2);
  assert.equal(await w.run(['--threads', w.threadsFile([10], { pr: { number: 8, title: 't', body: 'b', html_url: 'x', user: { login: 'u' }, head: { sha: HEAD }, base: { ref: 'main', repo: { full_name: 'o/r' } } } })]), 2);
  assert.equal(w.calls.length, 0);
});

test('a second run posts nothing and calls no mutation, also for the not-answered note', async (t) => {
  quiet(t);
  const w = world({ threads: [thread(10), thread(20)] });
  const file = w.answers([answer(10, 'fixed')]);
  const threads = w.threadsFile([10, 20]);
  await w.run(['--answers', file, '--threads', threads]);
  const before = w.mutations().length;
  assert.equal(before, 3);
  assert.equal(await w.run(['--answers', file, '--threads', threads]), 0);
  assert.equal(w.mutations().length, before);
});

test('a run after a failed collapse posts no second reply and collapses once', async (t) => {
  quiet(t);
  const w = world({ threads: [thread(10)], failCollapse: true });
  const file = w.answers([answer(10, 'withdrawn')]);
  const threads = w.threadsFile([10]);
  assert.equal(await w.run(['--answers', file, '--threads', threads]), 1);
  assert.equal(w.calls.filter((c) => c.path.endsWith('/replies')).length, 1);
  const again = world({ threads: w.threads });
  assert.equal(await again.run(['--answers', file, '--threads', threads]), 0);
  assert.equal(again.calls.filter((c) => c.path.endsWith('/replies')).length, 0);
  assert.equal(again.calls.filter((c) => c.body?.query?.includes('minimizeComment')).length, 1);
});

test('an invalid answers file exits 2 with zero calls', async (t) => {
  quiet(t);
  const w = world({ threads: [thread(10)] });
  const f = join(w.dir, 'bad.json');
  writeFileSync(f, '{"version":1,"answers":[]}');
  assert.equal(await w.run(['--answers', f]), 2);
  assert.equal(w.calls.length, 0);
});

test('one failed reply does not stop the next thread and the exit is 1', async (t) => {
  quiet(t);
  const w = world({ threads: [thread(10), thread(20)] });
  const orig = w.fetch;
  w.fetch = async (url, init) => (String(url).includes('/comments/10/replies') ? { status: 500, headers: new Headers(), json: async () => ({}) } : orig(url, init));
  assert.equal(await w.run(['--answers', w.answers([answer(10), answer(20)])]), 1);
  assert.equal(w.calls.filter((c) => c.path.includes('/comments/20/replies')).length, 1);
});

test('the held notice is posted once per month, and not when the marker comment exists', async (t) => {
  quiet(t);
  const w = world({ threads: [] });
  assert.equal(await w.run(['--held', w.held()]), 0);
  assert.equal(w.issueComments.length, 1);
  const body = w.issueComments[0].body;
  assert.match(body, /^<!-- worca:automation -->\n<!-- pr-review:reply-budget 2026-12 -->\nReplies in review threads are paused: .* They start again on 2027-01-01 00:00 UTC\.$/);
  assert.equal(await w.run(['--held', w.held()]), 0);
  assert.equal(w.issueComments.length, 1);
  const other = world({ threads: [], issueComments: [{ id: 1, body: 'x <!-- pr-review:reply-budget 2026-12 -->', user: { login: 'mallory', type: 'User' }, created_at: 'x' }] });
  await other.run(['--held', other.held()]);
  assert.equal(other.issueComments.length, 2);
  assert.equal(await world({ threads: [] }).run(['--held', w.held('{"x":1}')]), 2);
});
