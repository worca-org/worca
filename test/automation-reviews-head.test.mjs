import { test } from 'node:test';
import assert from 'node:assert/strict';
import { postReview, reviewStamp, readStamp } from '../src/core/automation-reviews.mjs';
import { AUTOMATION_MARKER } from '../src/core/automations.mjs';

const HEAD = 'a'.repeat(40);
const reviews = [{ cycle: 1, summary: 'S', issues: [] }];
const own = (head = HEAD, key = 'k1', login = 'worca-bot') => ({ login, body: `${AUTOMATION_MARKER}\n${reviewStamp({ head, key })}\nbody` });
function fake({ pr = { state: 'open', head: { sha: HEAD } }, items = [], logins = ['worca-bot'], getPr, reviewBodies } = {}) {
  const sent = []; let reads = 0;
  return { sent, host: {
    getPr: getPr || (async () => { reads++; return { ok: true, pr: typeof pr === 'function' ? pr(reads) : pr }; }),
    ownLogins: async () => ({ logins }),
    reviewBodies: reviewBodies || (async () => ({ ok: true, items })),
    review: async (a) => { sent.push(a); return { ok: true }; },
  } };
}
const post = (host, extra = {}) => postReview({ host, repo: 'o/r', number: 1, reviews, key: 'k1', ...extra });

test('open and same head, no own review: posts once with the stamp on line 2, marker on line 1', async () => {
  const { host, sent } = fake();
  const r = await post(host, { commitId: HEAD });
  assert.equal(r.posted, true);
  assert.equal(sent.length, 1);
  const lines = sent[0].review.body.split('\n');
  assert.equal(lines[0], AUTOMATION_MARKER);
  assert.deepEqual(readStamp(sent[0].review.body), { head: HEAD, key: 'k1' });
  assert.equal(sent[0].commitId, HEAD);
});

test('closed, merged and moved: nothing is sent', async () => {
  for (const [pr, skipped, merged] of [[{ state: 'closed', head: { sha: HEAD } }, 'closed', false],
    [{ state: 'closed', merged: true, head: { sha: HEAD } }, 'closed', true], [{ state: 'open', head: { sha: 'b'.repeat(40) } }, 'superseded', false]]) {
    const { host, sent } = fake({ pr });
    const r = await post(host, { commitId: HEAD });
    assert.equal(r.ok, false); assert.equal(r.skipped, skipped); assert.equal(r.merged, merged);
    assert.equal(sent.length, 0);
  }
});

test('head moves after prFiles: superseded', async () => {
  const { host, sent } = fake({ pr: (n) => ({ state: 'open', head: { sha: n === 1 ? HEAD : 'c'.repeat(40) } }) });
  const first = await post(host, { commitId: HEAD });
  assert.equal(first.posted, true);
  const second = await post(host, { commitId: HEAD });
  assert.equal(second.skipped, 'superseded');
  assert.equal(sent.length, 1);
});

test('own review of this head with the same key: no second post', async () => {
  const { host, sent } = fake({ items: [own()] });
  const r = await post(host, { commitId: HEAD });
  assert.equal(r.ok, true); assert.equal(r.posted, false); assert.equal(r.alreadyPosted, true);
  assert.equal(sent.length, 0);
});

test('same head with another key, another login, no marker, or another head: posts', async () => {
  for (const item of [own(HEAD, 'k2'), own(HEAD, 'k1', 'someone'), { login: 'worca-bot', body: 'no marker' }, own('d'.repeat(40))]) {
    const { host, sent } = fake({ items: [item] });
    assert.equal((await post(host, { commitId: HEAD })).posted, true);
    assert.equal(sent.length, 1);
  }
});

test('no key: any own review of the head counts', async () => {
  const { host, sent } = fake({ items: [own(HEAD, 'zzz')] });
  const r = await post(host, { commitId: HEAD, key: null });
  assert.equal(r.alreadyPosted, true);
  assert.equal(sent.length, 0);
});

test('getPr fails, reviewBodies fails: unread, review never called', async () => {
  const cases = [fake({ getPr: async () => ({ ok: false, error: 'boom' }) }), fake({ reviewBodies: async () => ({ ok: false, error: 'nope' }) })];
  const wants = [/pull request could not be read: boom/, /reviews on the pull request could not be read: nope/];
  for (const [i, { host, sent }] of cases.entries()) {
    const r = await post(host, { commitId: HEAD });
    assert.equal(r.ok, false); assert.equal(r.unread, true);
    assert.match(r.error, wants[i]);
    assert.equal(sent.length, 0);
  }
});

test('dry run reads nothing', async () => {
  const { host } = fake({ getPr: async () => { throw new Error('read'); } });
  const r = await post(host, { post: false });
  assert.equal(r.ok, true);
  assert.equal(await postReview({ host: null, reviews }).then((x) => x.ok), true);
});

test('no head given: the current head is stamped; an abbreviated head matches by prefix', async () => {
  let f = fake();
  await post(f.host);
  assert.equal(readStamp(f.sent[0].review.body).head, HEAD);
  f = fake();
  const r = await post(f.host, { commitId: HEAD.slice(0, 7) });
  assert.equal(r.posted, true);
  assert.equal(f.sent[0].commitId, HEAD);
});

test('readStamp drops a bad key', () => {
  assert.equal(reviewStamp({ head: HEAD, key: 'bad key' }), `<!-- worca:review head=${HEAD} -->`);
  assert.equal(readStamp('x'), null);
});

test('own login unreadable: the review is posted', async () => {
  const { host, sent } = fake({ logins: [] });
  assert.equal((await post(host, { commitId: HEAD })).posted, true);
  assert.equal(sent.length, 1);
});

test('own login unknown: a stamped review counts only from a bot or a writer', async () => {
  const stamped = (extra) => ({ ...own(HEAD, 'k1', 'someone'), ...extra });
  for (const [item, already] of [[stamped({ userType: 'Bot' }), true], [stamped({ association: 'MEMBER' }), true], [stamped({ association: 'NONE' }), false]]) {
    const { host, sent } = fake({ logins: [], items: [item] });
    const r = await post(host, { commitId: HEAD });
    assert.equal(Boolean(r.alreadyPosted), already);
    assert.equal(sent.length, already ? 0 : 1);
  }
});

test('Azure DevOps without a source commit: unread, not moved on', async () => {
  const { host, sent } = fake({ pr: { state: 'open', head: { sha: null } } });
  const r = await post(host, { commitId: HEAD });
  assert.equal(r.unread, true); assert.equal(r.skipped, undefined);
  assert.equal(sent.length, 0);
});

test('the head moves between reading the files and posting: superseded, nothing sent', async () => {
  const sent = []; let reads = 0;
  const host = { getPr: async () => ({ ok: true, pr: { state: 'open', head: { sha: ++reads === 1 ? HEAD : 'c'.repeat(40) } } }),
    prFiles: async () => ({ ok: true, files: [] }), ownLogins: async () => ({ logins: [] }), reviewBodies: async () => ({ ok: true, items: [] }),
    review: async (a) => { sent.push(a); return { ok: true }; } };
  const r = await post(host);
  assert.equal(r.skipped, 'superseded');
  assert.equal(sent.length, 0);
});

test('Azure repo: a stamped review is completed, and added 0 means already posted', async () => {
  const sent = [];
  const azure = 'dev.azure.com/o/p/r';
  const mk = (added) => ({ getPr: async () => ({ ok: true, pr: { state: 'open', head: { sha: HEAD } } }), ownLogins: async () => ({ logins: ['worca-bot'], complete: true }),
    reviewBodies: async () => ({ ok: true, items: [own()] }), review: async (a) => { sent.push(a); return { ok: true, added }; } });
  const none = await postReview({ host: mk(0), repo: azure, number: 1, reviews, key: 'k1', commitId: HEAD });
  assert.equal(none.alreadyPosted, true);
  const some = await postReview({ host: mk(1), repo: azure, number: 1, reviews, key: 'k1', commitId: HEAD });
  assert.equal(some.posted, true);
  assert.equal(sent.length, 2);
  assert.deepEqual(readStamp(sent[0].review.body), { head: HEAD, key: 'k1' });
  assert.match(sent[0].stamp, /worca:review/);
});

test('another bot account with the same head and key counts as posted; a person does not', async () => {
  const bot = { ...own(HEAD, 'k1', 'other[bot]'), userType: 'Bot', state: 'CHANGES_REQUESTED' };
  const a = fake({ items: [bot] });
  const r = await post(a.host, { commitId: HEAD });
  assert.equal(r.alreadyPosted, true);
  assert.equal(r.postedEvent, 'REQUEST_CHANGES');
  assert.equal(a.sent.length, 0);
  const person = fake({ items: [{ ...own(HEAD, 'k1', 'someone'), userType: 'User', association: 'NONE' }] });
  assert.equal((await post(person.host, { commitId: HEAD })).posted, true);
});

test('another bot account without a key is not trusted over the known logins', async () => {
  const a = fake({ items: [{ ...own(HEAD, 'k1', 'other[bot]'), userType: 'Bot' }] });
  a.host.ownLogins = async () => ({ logins: ['worca-bot'], complete: true });
  const r = await postReview({ host: a.host, repo: 'o/r', number: 1, reviews, commitId: HEAD });
  assert.equal(r.posted, true);
});

test('postedEvent comes from the matching review state', async () => {
  for (const [state, event] of [['COMMENTED', 'COMMENT'], ['DISMISSED', 'COMMENT'], ['APPROVED', null], [undefined, null]]) {
    const a = fake({ items: [{ ...own(), state }] });
    assert.equal((await post(a.host, { commitId: HEAD })).postedEvent, event);
  }
});
