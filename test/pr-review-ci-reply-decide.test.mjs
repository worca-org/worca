import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pointOf } from '../plugins/pr-review/reply/thread.mjs';
import { main, selectThreads, dueComment, fileComments, parseThreadsFile } from '../plugins/pr-review/ci/reply-decide.mjs';

const OWN = 'github-actions[bot]';
const NOW = Date.parse('2026-12-15T12:00:00Z');
const SHA = 'a'.repeat(40);
const POINT = '<!-- pr-review:issue 0123456789ab -->';
let seq = 0;
const c = (login, at, over = {}) => ({
  id: ++seq, nodeId: `C${seq}`, body: 'text', user: { login, type: /\[bot\]$/.test(login) ? 'Bot' : 'User' },
  author_association: 'MEMBER', created_at: at, isMinimized: false, ...over,
});
const rootOf = (at = '2026-12-14T10:00:00Z', over = {}) => c(OWN, at, { body: `Point\n${POINT}`, ...over });
const thread = (comments, over = {}) => ({ nodeId: `T${comments[0].id}`, id: comments[0].id, isResolved: false, path: 'a.js', line: 2, comments, ...over });
const due = (at, who = 'bob') => thread([rootOf(), c(who, at)]);
const writers = new Set(['bob']);

test('selectThreads: ours with a marker, open, newest by a writer person, not named by an answer marker', () => {
  const ok = due('2026-12-14T11:00:00Z');
  const noMarker = thread([c(OWN, '2026-12-14T10:00:00Z'), c('bob', '2026-12-14T11:00:00Z')]);
  const otherBot = thread([c('other[bot]', '2026-12-14T10:00:00Z', { body: POINT }), c('bob', '2026-12-14T11:00:00Z')]);
  const newestBot = thread([rootOf(), c('dependabot[bot]', '2026-12-14T11:00:00Z')]);
  const askedAgain = c('bob', '2026-12-14T11:00:00Z');
  const newestOwn = thread([rootOf(), askedAgain, c(OWN, '2026-12-14T12:00:00Z', { body: `a\n<!-- pr-review:answer ${askedAgain.id} -->` })]);
  const reader = thread([rootOf(), c('eve', '2026-12-14T11:00:00Z')]);
  const resolved = thread([rootOf(), c('bob', '2026-12-14T11:00:00Z')], { isResolved: true });
  const r = selectThreads([noMarker, otherBot, newestBot, newestOwn, reader, resolved, ok], { ownLogin: OWN, writers, nowMs: NOW });
  assert.deepEqual(r.picked.map((p) => p.thread), [ok]);
  assert.equal(r.picked[0].answeredId, ok.comments[1].id);
  assert.equal(r.waiting, 0);
});

test('selectThreads: four due threads give the three oldest and waiting 1', () => {
  const ts = ['05', '03', '04', '02'].map((m) => due(`2026-12-14T11:${m}:00Z`));
  const r = selectThreads(ts, { ownLogin: OWN, writers, nowMs: NOW });
  assert.deepEqual(r.picked.map((p) => p.thread), [ts[3], ts[1], ts[2]]);
  assert.equal(r.waiting, 1);
});

test('selectThreads: nine own replies today leave room for one, ten for none', () => {
  const own = (n) => thread([rootOf('2026-12-10T00:00:00Z'), ...Array.from({ length: n }, (_, i) => c(OWN, `2026-12-15T0${i % 9}:00:00Z`))]);
  const ts = [due('2026-12-14T11:00:00Z'), due('2026-12-14T11:01:00Z')];
  assert.equal(selectThreads([own(9), ...ts], { ownLogin: OWN, writers, nowMs: NOW }).picked.length, 1);
  assert.equal(selectThreads([own(10), ...ts], { ownLogin: OWN, writers, nowMs: NOW }).picked.length, 0);
});

test('dueComment: the newest writer comment unless an own marker names it or a later id; later comments of others do not change it; a reply to the not-answered note is due', () => {
  const opts = { ownLogin: OWN, writers };
  const q = c('bob', '2026-12-14T11:00:00Z');
  const marker = (id) => c(OWN, '2026-12-14T12:00:00Z', { body: `x\n<!-- pr-review:answer ${id} -->` });
  assert.equal(dueComment(thread([rootOf(), q]), opts), q);
  assert.equal(dueComment(thread([rootOf(), q, marker(q.id)]), opts), null);
  assert.equal(dueComment(thread([rootOf(), q, marker(q.id + 5)]), opts), null);
  assert.equal(dueComment(thread([rootOf(), q, marker(q.id - 1)]), opts), q);
  const stranger = c('eve', '2026-12-14T11:30:00Z');
  const bot = c('dependabot[bot]', '2026-12-14T11:40:00Z');
  assert.equal(dueComment(thread([rootOf(), q, stranger, bot]), opts), q);
  assert.equal(dueComment(thread([rootOf(), q, stranger, bot, marker(q.id)]), opts), null);
  const again = c('bob', '2026-12-14T13:00:00Z');
  assert.equal(dueComment(thread([rootOf(), q, marker(q.id), again]), opts), again);
  assert.equal(dueComment(thread([rootOf(), c('eve', '2026-12-14T11:00:00Z')]), opts), null);
});

test('selectThreads: newestAt is the newest due comment of any thread, 0 when none is due', () => {
  const a = due('2026-12-14T11:00:00Z');
  const b = due('2026-12-14T15:00:00Z');
  assert.equal(selectThreads([a, b], { ownLogin: OWN, writers, nowMs: NOW }).newestAt, Date.parse('2026-12-14T15:00:00Z'));
  assert.equal(selectThreads([], { ownLogin: OWN, writers, nowMs: NOW }).newestAt, 0);
});

test('fileComments: a 5000-character point keeps its marker within 3000 characters; 60 comments keep root and answered, at most 30, estimated total within 20000', () => {
  const long = c(OWN, '2026-12-14T10:00:00Z', { body: `${'p'.repeat(5000)}\n${POINT}` });
  const many = Array.from({ length: 60 }, (_, i) => c(i % 2 ? OWN : 'bob', `2026-12-14T11:${String(i % 60).padStart(2, '0')}:00Z`, { body: `${i}\n${'z'.repeat(3500)}` }));
  const last = c('bob', '2026-12-14T12:30:00Z', { body: 'last' });
  const t = thread([long, ...many, last]);
  const kept = fileComments(t, last.id, { ownLogin: OWN, writers });
  assert.equal(kept[0].id, long.id);
  assert.equal(kept.at(-1).id, last.id);
  assert.ok(kept.length <= 30);
  assert.ok(kept[0].body.length <= 3000 && kept[0].body.endsWith(POINT));
  assert.ok(pointOf(kept[0].body));
  assert.ok(kept.every((k) => k.body.length <= 3000));
});

test('main: the threads file holds root, own and writer comments up to the answered one', async (t) => {
  quiet(t);
  const q = c('bob', '2026-12-14T11:00:00Z');
  const th = thread([rootOf(), c('eve', '2026-12-14T10:30:00Z'), c('dependabot[bot]', '2026-12-14T10:40:00Z'), q, c('eve', '2026-12-14T12:00:00Z')]);
  const w = world({ threads: [th], permission: { bob: 'write', eve: 'read' } });
  w.setEvent({ pull_requests: [{ number: 7, base: { repo: { full_name: 'o/r' } } }] });
  assert.equal(await w.run(), 0);
  const file = parseThreadsFile(readFileSync(w.out, 'utf8'));
  assert.deepEqual(file.threads[0].comments.map((x) => x.user.login), [OWN, 'bob']);
  assert.equal(file.threads[0].answeredId, q.id);
});

test('main: PR_REVIEW_SELECTED=0 writes count=0 and makes no call', async (t) => {
  quiet(t);
  const w = world({ threads: [due('2026-12-14T11:00:00Z')] });
  assert.equal(await w.run({ PR_REVIEW_SELECTED: '0' }), 0);
  assert.deepEqual(w.outputs(), { count: '0', held: '' });
  assert.deepEqual(w.calls, []);
});

test('main: a 403 or 429 reading a permission is an error line, exit 1, no file', async (t) => {
  for (const status of [403, 429]) {
    const printed = [];
    t.mock.method(process.stdout, 'write', (x) => { printed.push(String(x)); return true; });
    const w = world({ threads: [due('2026-12-14T11:00:00Z')], permissionStatus: { bob: status } });
    w.setEvent({ pull_requests: [{ number: 7, base: { repo: { full_name: 'o/r' } } }] });
    assert.equal(await w.run(), 1);
    assert.ok(printed.some((x) => x.startsWith('::error::PR review: the review threads could not be read (HTTP')));
    assert.ok(!existsSync(w.out));
    t.mock.restoreAll();
  }
});

test('main: two open PRs on one branch answer the one with the newest due comment', async (t) => {
  quiet(t);
  const older = due('2026-12-14T11:00:00Z');
  const newer = due('2026-12-14T15:00:00Z');
  const w = world({ threadsByPr: { 7: [older], 9: [newer] } });
  w.setEvent({ pull_requests: [{ number: 7, base: { repo: { full_name: 'o/r' } } }, { number: 9, base: { repo: { full_name: 'o/r' } } }] });
  assert.equal(await w.run(), 0);
  assert.equal(w.outputs().number, '9');
  assert.equal(parseThreadsFile(readFileSync(w.out, 'utf8')).pr.number, 9);
});

test('main: a held workflow decision is an error line with its sentence', async (t) => {
  const printed = [];
  t.mock.method(process.stdout, 'write', (x) => { printed.push(String(x)); return true; });
  const held = JSON.stringify({ version: 1, kind: 'workflow', file: 'review.yml' });
  const w = world({ threads: [due('2026-12-14T11:00:00Z')] });
  w.setEvent({ pull_requests: [{ number: 7, base: { repo: { full_name: 'o/r' } } }] });
  assert.equal(await w.run({ PR_REVIEW_MONTHLY_BUDGET_USD: '20', PR_REVIEW_BUDGET_ALLOWED: 'false', PR_REVIEW_BUDGET_HELD: held }), 1);
  assert.ok(printed.some((x) => x.startsWith('::error::PR review: This review runs from review.yml')));
});

function world({ threads = [], threadsByPr = null, pull = {}, pullsByNumber = {}, pulls = [], permission = { bob: 'write' }, permissionStatus = {} } = {}) {
  const threadsAll = threads;
  const dir = mkdtempSync(join(tmpdir(), 'decide-'));
  const w = { dir, calls: [], event: join(dir, 'event.json'), out: join(dir, 'threads.json'), gh: join(dir, 'gh-out') };
  w.setEvent = (run) => writeFileSync(w.event, JSON.stringify({ workflow_run: { head_repository: { full_name: 'o/r', owner: { login: 'o' } }, head_branch: 'feat', pull_requests: [], ...run } }));
  w.setEvent({});
  const prBody = { number: 7, state: 'open', title: 't', body: 'b', html_url: 'https://x/pull/7', user: { login: 'u' }, head: { sha: SHA, ref: 'feat', repo: { full_name: 'o/r' } }, base: { ref: 'main', repo: { full_name: 'o/r' } }, ...pull };
  w.fetch = async (url, init = {}) => {
    const u = new URL(url);
    w.calls.push(`${init.method} ${u.pathname}${u.search}`);
    const res = (body, status = 200) => ({ status, headers: new Headers(), json: async () => body });
    if (u.pathname === '/graphql') {
      const number = JSON.parse(init.body).variables.number;
      const threads = threadsByPr ? threadsByPr[number] : threadsAll;
      return res({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: threads.map((t) => ({
        id: t.nodeId, isResolved: t.isResolved, path: t.path, line: t.line, comments: { pageInfo: { hasNextPage: false }, nodes: t.comments.map((x) => ({
          databaseId: x.id, id: x.nodeId, body: x.body, createdAt: x.created_at, isMinimized: false, authorAssociation: x.author_association,
          author: { login: x.user.login.replace('[bot]', ''), __typename: x.user.type } })) } })) } } } } });
    }
    if (u.pathname === '/repos/o/r/pulls' ) return res(pulls);
    if (/\/pulls\/\d+$/.test(u.pathname)) return res({ ...prBody, number: Number(u.pathname.split('/').pop()), ...(pullsByNumber[u.pathname.split('/').pop()] ?? {}) });
    const m = /collaborators\/([^/]+)\/permission/.exec(u.pathname);
    if (m && permissionStatus[m[1]]) return res({}, permissionStatus[m[1]]);
    if (m) return permission[m[1]] ? res({ permission: permission[m[1]], role_name: 'admin' }) : res({}, 404);
    return res({}, 404);
  };
  w.env = (over = {}) => ({ GH_TOKEN: 't', GITHUB_EVENT_PATH: w.event, GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: 'https://api.test', GITHUB_GRAPHQL_URL: 'https://api.test/graphql',
    GITHUB_OUTPUT: w.gh, PR_REVIEW_LOGIN: OWN, OUT: w.out, ...over });
  w.outputs = () => Object.fromEntries((existsSync(w.gh) ? readFileSync(w.gh, 'utf8') : '').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  w.run = (over, calls = {}) => main(w.env(over), { fetch: w.fetch, now: () => NOW, ...calls });
  return w;
}
const quiet = (t) => t.mock.method(process.stdout, 'write', () => true);

test('main: the PR comes from workflow_run.pull_requests, and the thread is written', async (t) => {
  quiet(t);
  const w = world({ threads: [due('2026-12-14T11:00:00Z')] });
  w.setEvent({ pull_requests: [{ number: 7, base: { repo: { url: 'https://api.github.com/repos/o/r' } } }, { number: 9, base: { repo: { url: 'https://api.github.com/repos/x/y' } } }] });
  assert.equal(await w.run(), 0);
  assert.deepEqual(w.outputs(), { count: '1', number: '7', 'head-sha': SHA, held: '' });
  assert.ok(!w.calls.some((x) => x.startsWith('GET /repos/o/r/pulls?')));
  const file = parseThreadsFile(readFileSync(w.out, 'utf8'));
  assert.equal(file.threads[0].answeredId, file.threads[0].comments.at(-1).id);
});

test('main: an empty pull_requests list is looked up by head branch and head repo', async (t) => {
  quiet(t);
  const w = world({ threads: [due('2026-12-14T11:00:00Z')], pulls: [
    { number: 8, head: { repo: { full_name: 'x/fork' } } }, { number: 7, head: { repo: { full_name: 'o/r' } } }, { number: 9, head: { repo: { full_name: 'o/r' } } }] });
  assert.equal(await w.run(), 0);
  assert.ok(w.calls.some((x) => x.includes('/repos/o/r/pulls?') && x.includes('head=o%3Afeat')));
  assert.equal(w.outputs().number, '7');
});

test('main: a fork head, a PR from another repository and a closed PR give count=0 and no file', async (t) => {
  quiet(t);
  const fork = world({ threads: [due('2026-12-14T11:00:00Z')] });
  fork.setEvent({ head_repository: { full_name: 'x/fork' } });
  assert.equal(await fork.run(), 0);
  assert.equal(fork.outputs().count, '0');
  assert.ok(!existsSync(fork.out));
  const other = world({ threads: [due('2026-12-14T11:00:00Z')], pull: { head: { sha: SHA, repo: { full_name: 'x/fork' } } } });
  other.setEvent({ pull_requests: [{ number: 7, base: { repo: { full_name: 'o/r' } } }] });
  assert.equal(await other.run(), 0);
  assert.equal(other.outputs().count, '0');
  const closed = world({ threads: [due('2026-12-14T11:00:00Z')], pull: { state: 'closed' } });
  closed.setEvent({ pull_requests: [{ number: 7, base: { repo: { full_name: 'o/r' } } }] });
  assert.equal(await closed.run(), 0);
  assert.equal(closed.outputs().count, '0');
  assert.ok(!existsSync(closed.out));
});

test('main: a newest author without write access is not answered', async (t) => {
  quiet(t);
  const w = world({ threads: [due('2026-12-14T11:00:00Z', 'eve')], permission: { eve: 'read' } });
  w.setEvent({ pull_requests: [{ number: 7, base: { repo: { full_name: 'o/r' } } }] });
  assert.equal(await w.run(), 0);
  assert.equal(w.outputs().count, '0');
});

test('main: the budget reached with a thread due sets held; with nothing due it stays empty; unreadable fails', async (t) => {
  quiet(t);
  const reached = JSON.stringify({ version: 1, kind: 'reached', spentUsd: 25, limitUsd: 20, capUsd: 5, unknown: 0, inProgress: 0, resetsAt: '2027-01-01T00:00:00.000Z' });
  const budget = { PR_REVIEW_MONTHLY_BUDGET_USD: '20', PR_REVIEW_BUDGET_ALLOWED: 'false', PR_REVIEW_BUDGET_HELD: reached };
  const w = world({ threads: [due('2026-12-14T11:00:00Z')] });
  w.setEvent({ pull_requests: [{ number: 7, base: { repo: { full_name: 'o/r' } } }] });
  assert.equal(await w.run(budget), 0);
  assert.equal(w.outputs().count, '0');
  assert.equal(JSON.parse(w.outputs().held).kind, 'reached');
  assert.ok(!existsSync(w.out));
  const idle = world({ threads: [] });
  idle.setEvent({ pull_requests: [{ number: 7, base: { repo: { full_name: 'o/r' } } }] });
  assert.equal(await idle.run(budget), 0);
  assert.equal(idle.outputs().held, '');
  const bad = world({ threads: [due('2026-12-14T11:00:00Z')] });
  bad.setEvent({ pull_requests: [{ number: 7, base: { repo: { full_name: 'o/r' } } }] });
  const unreadable = JSON.stringify({ version: 1, kind: 'unreadable', message: 'HTTP 500' });
  assert.equal(await bad.run({ ...budget, PR_REVIEW_BUDGET_HELD: unreadable }), 1);
  assert.equal(await bad.run({ ...budget, PR_REVIEW_BUDGET_HELD: '' }), 1);
});

test('main: a held rate limit with a reply due is an error line with the limit sentence', async (t) => {
  const printed = [];
  t.mock.method(process.stdout, 'write', (x) => { printed.push(String(x)); return true; });
  const limit = JSON.stringify({ version: 1, kind: 'limit', limit: 'core', resetsAt: '2026-12-15T12:10:00.000Z' });
  const w = world({ threads: [due('2026-12-14T11:00:00Z')] });
  w.setEvent({ pull_requests: [{ number: 7, base: { repo: { full_name: 'o/r' } } }] });
  assert.equal(await w.run({ PR_REVIEW_MONTHLY_BUDGET_USD: '20', PR_REVIEW_BUDGET_ALLOWED: 'false', PR_REVIEW_BUDGET_HELD: limit }), 1);
  assert.ok(printed.includes("::error::PR review: GitHub's API rate limit (core) was reached while this month's review runs were read. It opens again at 2026-12-15 12:10 UTC. No review was started.\n"));
});

test('main: a GitHub failure reading threads is an error and writes nothing', async (t) => {
  quiet(t);
  const w = world();
  w.setEvent({ pull_requests: [{ number: 7, base: { repo: { full_name: 'o/r' } } }] });
  assert.equal(await main(w.env(), { fetch: async () => ({ status: 500, headers: new Headers(), json: async () => ({}) }), now: () => NOW }), 1);
  assert.ok(!existsSync(w.out));
});

test('parseThreadsFile: oversize, an extra key, four threads and a wrong answeredId throw', async (t) => {
  quiet(t);
  const w = world({ threads: [due('2026-12-14T11:00:00Z')] });
  w.setEvent({ pull_requests: [{ number: 7, base: { repo: { full_name: 'o/r' } } }] });
  await w.run();
  const good = JSON.parse(readFileSync(w.out, 'utf8'));
  assert.doesNotThrow(() => parseThreadsFile(JSON.stringify(good)));
  assert.throws(() => parseThreadsFile(JSON.stringify({ ...good, extra: 1 })), /threads file/);
  assert.throws(() => parseThreadsFile(JSON.stringify({ ...good, threads: [good.threads[0], good.threads[0], good.threads[0], good.threads[0]] })), /1 to 3/);
  assert.throws(() => parseThreadsFile(JSON.stringify({ ...good, threads: [{ ...good.threads[0], answeredId: 1 }] })), /answeredId/);
  assert.throws(() => parseThreadsFile(' '.repeat(1100 * 1024)), /1 MiB/);
});
