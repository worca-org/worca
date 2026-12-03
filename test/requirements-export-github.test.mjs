// test/requirements-export-github.test.mjs — the contracts that cross the host/connector boundary of a GitHub export (plans/…-githu-v5.md
// §4 Step 6, "Wired host + connector test"): the export host's d.callSource is the real github-source connector, and its `fetch` is the
// stateful fake (test/helpers/fake-github-issues.mjs). In process: no network, no `gh` spawn.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { fakeGithubIssues } from './helpers/fake-github-issues.mjs';
import { linkPlugin } from '../src/core/plugin-store.mjs';
import createTaskSource from '../plugins/github-source/connector/index.mjs';
import { emptySpec } from '../src/core/requirements/spec.mjs';
import { createFeature, updateFeature, appendTurn, getExportLink } from '../src/core/requirements/store.mjs';
import { previewExport, runExport, exportFieldsView, linkExport, _resetExportCaches } from '../src/core/requirements/export.mjs';
import { prepareImport, createImported } from '../src/core/requirements/import.mjs';

useTempHome(after, 'worca-req-export-github-');

const SCOPE = { scopeType: 'project', scopeKey: 'octo-1' };
const CONN = { plugin: 'github-source', sourceId: 'github', profile: null };
const TARGET = { ok: true, label: 'Project octo is registered' };
const memState = () => { const m = new Map(); return { get: async (k) => (m.has(k) ? m.get(k) : null), set: async (k, v) => { m.set(k, v); } }; };
const noGh = () => { throw new Error('the gh CLI must not be asked'); };

before(async () => {
  await linkPlugin('github-source', fileURLToPath(new URL('../plugins/github-source', import.meta.url)));
  _resetExportCaches();
});

/** A fake GitHub with Octo/Shop, the real connector on it, and the host's deps wired to that connector. `wrap` may intercept the fetch. */
function world({ issues = [], wrap, ...o } = {}) {
  const gh = fakeGithubIssues({ repos: [{ full_name: 'Octo/Shop' }], labels: ['bug', 'docs'], milestones: [{ number: 3, title: 'v3' }],
    issueTypes: { octo: ['Bug'] }, issues, ...o });
  const fetch = wrap ? wrap(gh.fetch) : gh.fetch;
  const src = createTaskSource({ apiVersion: 1, config: { token: 'tok' }, state: memState(), log: () => {} }, { fetch, ghAuthToken: noGh });
  const calls = [];
  const d = { callSource: async (o2) => { calls.push(o2); return src[o2.op](o2.args); }, coveredRepos: async () => ({ repos: ['Octo/Shop'], checkouts: 1 }) };
  return { gh, src, d, calls };
}
const posts = (gh) => gh.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/issues'));

function readyFeature(title = 'Cancel order') {
  const f = createFeature({ ...SCOPE, title, description: 'Before it ships' });
  appendTurn(f.seq, { kind: 'round', payload: { questions: [], done: true } });
  return updateFeature(f.seq, { status: 'done', criteriaSeq: 2, assumptionSeq: 1,
    spec: { ...emptySpec(), goal: { text: 'Customers cancel', measure: 'fewer calls' },
      criteria: [{ id: 'R-po-1', text: 'Cancel while unpaid' }, { id: 'R-po-2', text: 'Refund in 3 days' }],
      assumptions: [{ id: 'A-1', text: 'Full refund', status: 'confirmed' }] } });
}
async function send(d, seq, body) {
  const p = await previewExport(seq, body, { target: TARGET }, d);
  return runExport(seq, { ...body, previewHash: p.previewHash }, { by: 'po', target: TARGET }, d);
}
const CREATE = { mode: 'create', connection: CONN, project: 'octo/shop', issueType: '' };
const stateOf = async (w, key) => (await w.src.ticketState({ key })).fingerprint;

test('T6.14: a lost create is found again by its marker and footer; the link holds the canonical key and no second issue is made', async () => {
  let lose = true;
  const w = world({ wrap: (fetch) => async (url, init = {}) => {
    const res = await fetch(url, init);
    if (lose && init.method === 'POST' && new URL(url).pathname.endsWith('/issues')) { lose = false; throw new Error('socket hang up'); }
    return res;
  } });
  const f = readyFeature();
  await assert.rejects(send(w.d, f.seq, CREATE), (e) => e.code === 'TRACKER');
  assert.equal(posts(w.gh).length, 1, 'GitHub made the issue before the answer was lost');
  assert.equal(getExportLink(f.seq).key, null, 'no key yet');
  assert.ok(getExportLink(f.seq).pendingMarker, 'the marker is kept');

  const r = await send(w.d, f.seq, CREATE);
  assert.equal(r.action, 'updated', 'the found issue is followed and updated, not created again');
  assert.equal(posts(w.gh).length, 1, 'no second POST');
  assert.equal(r.key, 'Octo/Shop#1');
  const link = getExportLink(f.seq);
  assert.deepEqual([link.key, link.pendingMarker, link.fingerprint], ['Octo/Shop#1', null, await stateOf(w, 'Octo/Shop#1')]);
});

test('T6.16: the fingerprint stored after an import, a create and an update is what ticketState reads', async () => {
  const w = world({ issues: [{ repo: 'Octo/Shop', number: 5, state: 'open', title: 'Imported', body: 'A body\n\nFrom somewhere' }] });
  const plan = await prepareImport(SCOPE, { ...CONN, key: 'Octo/Shop#5' }, {}, w.d);
  const imported = createImported(SCOPE, { title: 'Imported', description: 'Body.' }, plan, { by: 'po' }, w.d);
  assert.equal(getExportLink(imported.seq).fingerprint, await stateOf(w, 'Octo/Shop#5'), 'after an import');

  const f = readyFeature('Create then update');
  const made = await send(w.d, f.seq, CREATE);
  assert.equal(made.action, 'created');
  assert.equal(getExportLink(f.seq).fingerprint, await stateOf(w, made.key), 'after a create');

  updateFeature(f.seq, { spec: { ...f.spec, rules: ['A new rule'] } });
  const upd = await send(w.d, f.seq, { mode: 'update' });
  assert.equal(upd.action, 'updated');
  assert.equal(getExportLink(f.seq).fingerprint, await stateOf(w, made.key), 'after an update');
});

test('T6.17: clearing the milestone ends with the issue holding no milestone', async () => {
  const w = world({ issues: [{ repo: 'Octo/Shop', number: 8, state: 'open', title: 'Has one', body: 'x\n\nFrom Worca FEAT-0 · v1', milestone: 3 }] });
  const f = readyFeature('Clear it');
  await linkExport(f.seq, { url: 'https://github.com/Octo/Shop/issues/8', connection: CONN }, w.d);
  assert.equal(w.gh.issue('Octo/Shop', 8).milestone, 3);
  const r = await send(w.d, f.seq, { mode: 'update', link: { url: 'https://github.com/Octo/Shop/issues/8', ...CONN }, extra: { 'gh-milestone': null }, force: true });
  assert.equal(r.action, 'updated');
  assert.equal(w.gh.issue('Octo/Shop', 8).milestone, null);
});

test('T6.18: a pasted octo/shop#40 whose issue is Octo/Shop#40 stores the canonical key', async () => {
  const w = world({ issues: [{ repo: 'Octo/Shop', number: 40, state: 'open', title: 'Mixed case', body: 'x' }] });
  const f = readyFeature('Pasted');
  const link = { url: 'https://github.com/octo/shop/issues/40', ...CONN };
  const r = await send(w.d, f.seq, { mode: 'update', link, force: true });
  assert.equal(r.key, 'Octo/Shop#40');
  assert.equal(getExportLink(f.seq).key, 'Octo/Shop#40');
});

test('T6.23: a user-owned repository has no issue types: the fields view omits gh-type and the create sends no type', async () => {
  const w = world({ issueTypes: {} });
  const f = readyFeature('No types');
  const v = await exportFieldsView(f.seq, { mode: 'new', ...CONN, project: 'octo/shop' }, w.d);
  assert.equal(v.readFailed, false);
  assert.deepEqual(v.settable.map((x) => x.id), ['gh-labels', 'gh-assignees', 'gh-milestone']);
  assert.ok(w.gh.requests.every((q) => !q.path.includes('issue-types')), 'the create target is not asked for its types');
  await send(w.d, f.seq, CREATE);
  assert.equal(posts(w.gh).length, 1);
  assert.ok(!('type' in posts(w.gh)[0].body), 'no type is sent');
});
