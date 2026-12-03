// test/requirements-ticket-link.test.mjs — the pasted-link resolver: every connection that can import (or export) is asked
// whether it owns the link, in parallel; one match resolves, two are ambiguous, none is the same refusal for both purposes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveLink, LINK_TIMEOUT_MS } from '../src/core/requirements/ticket-link.mjs';
import { RequirementsError } from '../src/core/requirements/spec.mjs';

const URL_ = 'https://acme.example/browse/ABC-1';
const NOT_CONNECTED = 'That link points to a tracker that is not connected in Worca.';

const tracker = (plugin, profiles) => ({ plugin, sourceId: 'jira', name: 'Jira', multiProfile: true,
  profiles: profiles.map((id) => ({ id, label: `${plugin}:${id}` })) });

/** A stub dependency bag: trackersWith answers `trackers`, callSource answers linkKey per `${plugin}/${profile}`. */
function stub(trackers, answers, extra = {}) {
  const calls = [];
  const d = {
    trackersWith: async (cap) => { calls.push({ cap }); return trackers; },
    callSource: async (o) => {
      calls.push(o);
      const a = answers[`${o.plugin}/${o.profile || ''}`];
      if (typeof a === 'function') return a(o);
      if (a instanceof Error) throw a;
      return a;
    },
    connectionLabel: (c) => `${c.plugin}:${c.profile}`,
    ...extra,
  };
  return { d, calls };
}
const scope = { scopeType: 'project', scopeKey: 'p1', url: URL_ };
const covScope = { type: 'project', key: 'p1' };
const ghUrl = 'https://github.com/octo/shop/issues/12';
const unimplemented = () => Object.assign(new Error('no such op'), { kind: 'unimplemented' });

test('one connection owns the link: resolved with its connection and key', async () => {
  const { d, calls } = stub([tracker('jira', ['a', 'b'])], { 'jira/a': { key: 'ABC-1' }, 'jira/b': unimplemented() });
  const r = await resolveLink({ ...scope, purpose: 'import' }, d);
  assert.deepEqual(r, { connection: { plugin: 'jira', sourceId: 'jira', profile: 'a' }, key: 'ABC-1', url: URL_ });
  assert.equal(calls[0].cap, 'import');
  const asked = calls.filter((c) => c.op === 'linkKey');
  assert.equal(asked.length, 2);
  assert.deepEqual(asked[0].args, { url: URL_ });
  assert.equal(asked[0].timeoutMs, LINK_TIMEOUT_MS);
});

test('purpose export asks the export-capable connections', async () => {
  const { d, calls } = stub([tracker('jira', ['a'])], { 'jira/a': { key: 'ABC-1' } });
  await resolveLink({ ...scope, purpose: 'export' }, d);
  assert.equal(calls[0].cap, 'export');
});

test('two connections own the link: ambiguous with a labelled choice each', async () => {
  const { d } = stub([tracker('jira', ['a', 'b'])], { 'jira/a': { key: 'ABC-1' }, 'jira/b': { key: 'ABC-1' } });
  const r = await resolveLink({ ...scope, purpose: 'import' }, d);
  assert.equal(r.ambiguous, true);
  assert.equal(r.key, 'ABC-1');
  assert.deepEqual(r.choices, [
    { plugin: 'jira', sourceId: 'jira', profile: 'a', label: 'jira:a' },
    { plugin: 'jira', sourceId: 'jira', profile: 'b', label: 'jira:b' }]);
});

for (const purpose of ['import', 'export']) {
  test(`no connection owns the link: the same notConnected refusal for ${purpose}`, async () => {
    const { d } = stub([tracker('jira', ['a', 'b'])], { 'jira/a': {}, 'jira/b': { key: '' } });
    await assert.rejects(resolveLink({ ...scope, purpose }, d), (e) => {
      assert.ok(e instanceof RequirementsError);
      assert.equal(e.code, 'BAD_REQUEST');
      assert.equal(e.message, NOT_CONNECTED);
      assert.deepEqual(e.data, { notConnected: true });
      return true;
    });
  });
}

test('a connector that throws or is unimplemented counts as no match', async () => {
  const { d } = stub([tracker('jira', ['a', 'b', 'c'])],
    { 'jira/a': new Error('boom'), 'jira/b': unimplemented(), 'jira/c': { key: 'ABC-1' } });
  const r = await resolveLink({ ...scope, purpose: 'import' }, d);
  assert.equal(r.connection.profile, 'c');
});

test('a slow connector does not block the others', async () => {
  const { d } = stub([tracker('jira', ['a', 'b'])], { 'jira/a': () => new Promise(() => {}), 'jira/b': { key: 'ABC-1' } },
    { linkTimeoutMs: 20 });
  const r = await resolveLink({ ...scope, purpose: 'import' }, d);
  assert.equal(r.connection.profile, 'b');
});

test('with a connection given: only that connection is asked', async () => {
  const { d, calls } = stub([tracker('jira', ['a', 'b'])], { 'jira/a': { key: 'ABC-1' }, 'jira/b': { key: 'ABC-1' } });
  const connection = { plugin: 'jira', sourceId: 'jira', profile: 'b' };
  const r = await resolveLink({ ...scope, purpose: 'export', connection }, d);
  assert.deepEqual(r, { connection, key: 'ABC-1', url: URL_ });
  const asked = calls.filter((c) => c.op === 'linkKey');
  assert.deepEqual(asked.map((c) => c.profile), ['b']);
});

test('with a connection given and no match: notConnected', async () => {
  const { d } = stub([tracker('jira', ['a', 'b'])], { 'jira/a': { key: 'ABC-1' }, 'jira/b': {} });
  await assert.rejects(
    resolveLink({ ...scope, purpose: 'import', connection: { plugin: 'jira', sourceId: 'jira', profile: 'b' } }, d),
    (e) => e.code === 'BAD_REQUEST' && e.message === NOT_CONNECTED && e.data.notConnected === true);
});

for (const [purpose, sentence] of [['import', 'That is a pull request link. Only issues can be imported.'],
  ['export', 'That is a pull request link. Only issues can be exported to.']]) {
  test(`T1.8 a notIssue answer is its own refusal for ${purpose}, not notConnected`, async () => {
    const { d } = stub([tracker('gh', ['a', 'b'])], { 'gh/a': { notIssue: true }, 'gh/b': {} });
    await assert.rejects(resolveLink({ ...scope, purpose }, d), (e) => {
      assert.ok(e instanceof RequirementsError);
      assert.equal(e.code, 'BAD_REQUEST');
      assert.equal(e.message, sentence);
      assert.deepEqual(e.data, { notIssue: true });
      return true;
    });
  });
}

test('a notIssue answer beside a key still resolves the key', async () => {
  const { d } = stub([tracker('gh', ['a', 'b'])], { 'gh/a': { notIssue: true }, 'gh/b': { key: 'octo/shop#12' } });
  const r = await resolveLink({ ...scope, purpose: 'import' }, d);
  assert.equal(r.key, 'octo/shop#12');
});

const repoScoped = (v) => async () => ({ repoScoped: v });
const covering = (repos) => async () => ({ repos, checkouts: 1 });

test('a repo-scoped match on an uncovered repository is refused as notCovered', async () => {
  const { d } = stub([tracker('gh', ['a'])], { 'gh/a': { key: 'octo/shop#12' } },
    { rulesFor: repoScoped(true), coveredRepos: covering(['octo/other']) });
  await assert.rejects(resolveLink({ ...scope, url: ghUrl, purpose: 'import', scope: covScope }, d), (e) => {
    assert.equal(e.code, 'BAD_REQUEST');
    assert.equal(e.data.notCovered, true);
    assert.equal(e.data.repo, 'octo/shop');
    assert.match(e.message, /repository/);
    return true;
  });
});

test('a repo-scoped match on a covered repository resolves, ignoring case', async () => {
  const { d } = stub([tracker('gh', ['a'])], { 'gh/a': { key: 'octo/shop#12' } },
    { rulesFor: repoScoped(true), coveredRepos: covering(['Octo/Shop']) });
  const r = await resolveLink({ ...scope, url: ghUrl, purpose: 'import', scope: covScope }, d);
  assert.equal(r.key, 'octo/shop#12');
});

test('a tracker that is not repo-scoped is not checked against coverage', async () => {
  let asked = 0;
  const { d } = stub([tracker('jira', ['a'])], { 'jira/a': { key: 'ABC-1' } },
    { rulesFor: repoScoped(false), coveredRepos: async () => { asked++; return { repos: [], checkouts: 0 }; } });
  const r = await resolveLink({ ...scope, purpose: 'import', scope: covScope }, d);
  assert.equal(r.key, 'ABC-1');
  assert.equal(asked, 0);
});

test('without a scope nothing is checked against coverage', async () => {
  const { d } = stub([tracker('gh', ['a'])], { 'gh/a': { key: 'octo/shop#12' } },
    { rulesFor: repoScoped(true), coveredRepos: async () => { throw new Error('must not be asked'); } });
  const r = await resolveLink({ ...scope, url: ghUrl, purpose: 'import' }, d);
  assert.equal(r.key, 'octo/shop#12');
});

test('an ambiguous result keeps every covered choice and refuses when none is covered', async () => {
  const answers = { 'gh/a': { key: 'octo/shop#12' }, 'gh2/c': { key: 'octo/shop#12' } };
  const both = stub([tracker('gh', ['a']), tracker('gh2', ['c'])], answers,
    { rulesFor: repoScoped(true), coveredRepos: covering(['octo/shop']) });
  const r = await resolveLink({ ...scope, url: ghUrl, purpose: 'import', scope: covScope }, both.d);
  assert.equal(r.ambiguous, true);
  assert.deepEqual(r.choices.map((c) => c.plugin), ['gh', 'gh2']);

  const none = stub([tracker('gh', ['a']), tracker('gh2', ['c'])], answers,
    { rulesFor: repoScoped(true), coveredRepos: covering(['octo/other']) });
  await assert.rejects(resolveLink({ ...scope, url: ghUrl, purpose: 'import', scope: covScope }, none.d), (e) => e.data.notCovered === true);
});

test('an ambiguous result drops the uncovered choice and resolves to the one left', async () => {
  const { d } = stub([tracker('gh', ['a']), tracker('jira', ['b'])],
    { 'gh/a': { key: 'octo/shop#12' }, 'jira/b': { key: 'octo/shop#12' } },
    { rulesFor: async (c) => ({ repoScoped: c.plugin === 'gh' }), coveredRepos: covering(['octo/other']) });
  const r = await resolveLink({ ...scope, url: ghUrl, purpose: 'import', scope: covScope }, d);
  assert.equal(r.connection.plugin, 'jira');
});
