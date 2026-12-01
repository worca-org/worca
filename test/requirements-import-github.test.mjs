// test/requirements-import-github.test.mjs — Requirements' import of GitHub issues in the host (FEAT-2 plan §4.5, D2, D3, D7, D12, D15):
// jira-source AND github-source linked, `d.callSource` running the real GitHub connector against the fake GitHub (the shim's mock
// answers are keyed by op only and cannot make two trackers answer differently). Coverage comes from the saved covered
// repositories with the `ticketUpdates` flag OFF. A new file: it needs two plugins linked and its own fake.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { linkPlugin } from '../src/core/plugin-store.mjs';
import { createProfile, writeImportScope, writeTicketUpdates } from '../src/core/plugin-config.mjs';
import { setMockSourceResponses } from '../src/core/plugin-shim.mjs';
import { createFeature, saveExportLink, linkByTicket } from '../src/core/requirements/store.mjs';
import { _resetExportCaches } from '../src/core/requirements/export.mjs';
import { importView, importOptions, searchTickets, previewImport, prepareImport, keyOf, refusal } from '../src/core/requirements/import.mjs';
import { fakeGithubIssues } from './helpers/fake-github-issues.mjs';
import { githubHost, pngHost } from './helpers/github-host.mjs';

useTempHome(after, 'worca-req-import-gh-');
const prev = { mock: process.env.WORCA_MOCK, flags: process.env.WORCA_FLAGS };
process.env.WORCA_MOCK = '1';
delete process.env.WORCA_FLAGS;   // the ticketUpdates flag is off
after(() => { for (const [k, v] of [['WORCA_MOCK', prev.mock], ['WORCA_FLAGS', prev.flags]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } setMockSourceResponses(null); });

const SCOPE = { scopeType: 'project', scopeKey: 'shop-1' };
const GH = { plugin: 'github-source', sourceId: 'github', profile: '' };
const ASSET = 'https://github.com/user-attachments/assets/11111111-2222-3333-4444-555555555555';
const ISSUES = [
  { repo: 'Octo/Hello', number: 12, state: 'open', title: 'Login loop', body: `redirect loop\n\n![shot](${ASSET})`, updated_at: '2026-10-03T00:00:00Z',
    thread: [{ id: 1, login: 'ann', body: 'seen it too' }, { id: 2, login: 'ci-bot', type: 'Bot', body: 'built' }] },
  { repo: 'Octo/Hello', number: 13, state: 'closed', title: 'Login typo', body: 'x', updated_at: '2026-10-04T00:00:00Z' },
  { repo: 'Octo/Hello', number: 14, state: 'open', title: 'Login PR', body: 'x', pull_request: true },
  { repo: 'other/secret', number: 5, state: 'open', title: 'Login secret', body: 'x', updated_at: '2026-10-06T00:00:00Z' },
];
const world = (o = {}) => {
  const gh = fakeGithubIssues({ token: 'tok', issues: ISSUES, files: pngHost(), ...o });
  const host = githubHost({ gh });
  return { gh, host, d: { callSource: host.callSource } };
};
const cover = (...repos) => writeImportScope('github-source', null, 'github', { projects: repos.map((value) => ({ value, label: value })), savedAt: 'x', savedBy: 'test' });

before(async () => {
  await linkPlugin('jira-source', fileURLToPath(new URL('../plugins/jira-source', import.meta.url)));
  await linkPlugin('github-source', fileURLToPath(new URL('../plugins/github-source', import.meta.url)));
  createProfile('jira-source', 'acme', 'acme.atlassian.net (Cloud)');
  _resetExportCaches();
});

test('importView: GitHub is offered beside Jira, with its id kind, no export and its scope; a source whose capabilities lack import is not', async () => {
  const { d } = world();
  const v = await importView(SCOPE, {}, d);
  assert.deepEqual(v.sources.map((s) => [s.plugin, s.ref, s.exports]), [['github-source', 'github-issue', false], ['jira-source', 'jira-key', true]]);
  assert.deepEqual(v.sources[0].profiles, [{ id: null, label: 'GitHub Issues' }]);
  assert.equal('scope' in v.sources[0], false, 'scope stays server-side');
  _resetExportCaches();
  const old = { callSource: async (o) => (o.op === 'capabilities' && o.plugin === 'github-source' ? { writeBack: true } : world().host.callSource(o)) };
  assert.deepEqual((await importView(SCOPE, {}, old)).sources.map((s) => s.plugin), ['jira-source']);
  _resetExportCaches();
});

test('none chosen covers nothing: search refuses with no_repositories and makes no connector call; options are empty', async () => {
  const { d, host } = world();
  const r = await searchTickets(SCOPE, { ...GH, search: 'login' }, d);
  assert.deepEqual(r, { tickets: [], refusal: { kind: 'no_repositories',
    message: 'No repositories are chosen for the GitHub Issues connection yet. Ask your workspace admin to add the repositories it covers.' } });
  assert.deepEqual((await importOptions(SCOPE, GH, d)).projects, []);
  assert.equal(host.ofOp('searchTickets').length + host.ofOp('importOptions').length, 0);
  await assert.rejects(previewImport(SCOPE, { ...GH, key: 'Octo/Hello#12' }, d), (e) => e.code === 'BAD_REQUEST' && e.data.refused === 'no_repositories');
  assert.equal(host.ofOp('importTicket').length, 0);
});

test('coverage comes from the saved covered repositories with the flag off; an unrelated Ticket updates record is ignored', async () => {
  const { d, host } = world();
  writeTicketUpdates('github-source', null, 'github', { projects: [{ value: 'other/secret', label: 'x' }], rules: [{ project: '', moment: 'finished', target: { kind: 'none' } }] });
  await cover('octo/hello');
  assert.deepEqual((await importOptions(SCOPE, GH, d)).projects, [{ value: 'octo/hello', label: 'octo/hello' }], 'answered from the record, no connector call');
  assert.equal(host.ofOp('importOptions').length, 0);
  const r = await searchTickets(SCOPE, { ...GH, search: 'login' }, d);
  assert.deepEqual(r.tickets.map((t) => [t.key, t.title, t.status, t.linkedTo]), [['Octo/Hello#12', 'Login loop', 'Open', null]], 'open, covered, a key in GitHub\'s case');
  assert.deepEqual(host.ofOp('searchTickets')[0].args.projects, ['octo/hello'], 'the host passes the covered list');
});

test('search: a pasted link or id is normalised for the connector; a closed issue is returned; a pull request and an uncovered repository are refusals', async () => {
  const { d, host } = world();
  await cover('octo/hello');
  const closed = await searchTickets(SCOPE, { ...GH, search: 'https://github.com/Octo/Hello/issues/13' }, d);
  assert.deepEqual(closed.tickets.map((t) => [t.key, t.status]), [['Octo/Hello#13', 'Closed']]);
  const pr = await searchTickets(SCOPE, { ...GH, search: 'Octo/Hello#14' }, d);
  assert.deepEqual([pr.tickets, pr.refusal], [[], { kind: 'pull_request', message: 'Octo/Hello#14 is a pull request. Only issues can be brought in.' }]);
  const before = host.calls.length;
  const out = await searchTickets(SCOPE, { ...GH, search: 'other/secret#5' }, d);
  assert.deepEqual(out.refusal, { kind: 'not_covered', message: 'other/secret is not covered by the GitHub Issues connection. Ask your workspace admin to add that repository to the connection.' });
  assert.equal(host.calls.length, before, 'refused by the host before any call');
});

test('results outside the coverage are dropped, and a key of the wrong shape; the connector cannot widen coverage', async () => {
  const rows = [{ key: 'Octo/Hello#12', title: 'in' }, { key: 'other/secret#5', title: 'out' }, { key: 'SHOP-1', title: 'jira-shaped' }, { key: 'octo/hello#x', title: 'bad' }];
  const d = { callSource: async (o) => (o.op === 'capabilities' ? { import: true, ticketRef: 'github-issue' } : { tickets: rows }) };
  _resetExportCaches();
  await cover('octo/hello');
  const r = await searchTickets(SCOPE, { ...GH, search: 'x' }, d);
  assert.deepEqual(r.tickets.map((t) => t.key), ['Octo/Hello#12']);
  _resetExportCaches();
});

test('previewImport: the issue as the preview shows it; the key keeps GitHub\'s case; Closed shows; a pull request or an uncovered repository is a 400 refusal', async () => {
  const { d, host } = world();
  await cover('octo/hello');
  const p = await previewImport(SCOPE, { ...GH, key: 'https://github.com/octo/hello/issues/12' }, d);
  assert.deepEqual([p.key, p.tracker, p.title, p.meta.status, p.meta.project], ['Octo/Hello#12', 'GitHub Issues', 'Login loop', 'Open', 'Octo/Hello']);
  assert.deepEqual(host.ofOp('importTicket')[0].args, { key: 'octo/hello#12', projects: ['octo/hello'] }, 'the link became the id before the call');
  assert.deepEqual(p.comments.map((c) => [c.author, c.picked]), [['ann', true], ['ci-bot', false]]);
  assert.deepEqual(p.attachments.map((a) => [a.name, a.bytes, a.picked, a.refused]), [['shot.png', 12, true, null]]);
  assert.equal((await previewImport(SCOPE, { ...GH, key: 'octo/hello#13' }, d)).meta.status, 'Closed');
  await assert.rejects(previewImport(SCOPE, { ...GH, key: 'octo/hello#14' }, d), (e) => e.code === 'BAD_REQUEST' && e.data.refused === 'pull_request'
    && e.message === 'octo/hello#14 is a pull request. Only issues can be brought in.');
  host.calls.length = 0;
  await assert.rejects(previewImport(SCOPE, { ...GH, key: 'other/secret#5' }, d), (e) => e.code === 'BAD_REQUEST' && e.data.refused === 'not_covered' && /other\/secret is not covered/.test(e.message));
  assert.equal(host.ofOp('importTicket').length, 0, 'no issue read for an uncovered repository');
  await assert.rejects(previewImport(SCOPE, { ...GH, key: 'SHOP-124' }, d), (e) => e.code === 'BAD_REQUEST' && e.message === 'key must be a GitHub issue such as owner/repo#12');
});

test('an unreachable file is listed as Not offered with its reason, never picked', async () => {
  const { d } = world({ files: pngHost(['11111111']) });
  await cover('octo/hello');
  const p = await previewImport(SCOPE, { ...GH, key: 'octo/hello#12' }, d);
  assert.deepEqual(p.attachments.map((a) => [a.picked, a.bytes, a.refused]), [[false, 0, 'Not offered: Worca could not reach this file.']]);
});

test('an answer from another repository than asked is refused; coverage is re-checked on the second read', async () => {
  await cover('octo/hello');
  const moved = { callSource: async (o) => (o.op === 'capabilities' ? { import: true, ticketRef: 'github-issue' }
    : { key: 'moved/away#12', url: 'https://github.com/moved/away/issues/12', title: 't', description: '', comments: [], attachments: [], meta: { project: 'moved/away' }, fingerprint: 'f' }) };
  _resetExportCaches();
  await assert.rejects(previewImport(SCOPE, { ...GH, key: 'octo/hello#12' }, moved), (e) => e.data && e.data.refused === 'not_covered');
  _resetExportCaches();
  const { d } = world();
  const ft = { ...GH, key: 'octo/hello#12', comments: [], attachments: [] };
  const plan = await prepareImport(SCOPE, ft, {}, d);
  assert.deepEqual([plan.key, plan.ref, plan.scope], ['Octo/Hello#12', 'github-issue', 'projects']);
  await cover('octo/world');   // the admin changed the list between the preview and the create
  await assert.rejects(prepareImport(SCOPE, ft, {}, d), (e) => e.data && e.data.refused === 'not_covered');
});

test('a second import of the same issue finds the first link, with or without case', async () => {
  const f = createFeature({ ...SCOPE, title: 'From GitHub', description: 'x' });
  saveExportLink(f.seq, { ...GH, profile: null, trackerProject: 'Octo/Hello', key: 'Octo/Hello#12', url: 'https://github.com/Octo/Hello/issues/12' });
  await cover('octo/hello');
  const { d } = world();
  const r = await searchTickets(SCOPE, { ...GH, search: 'octo/hello#12' }, d);
  assert.equal(r.tickets[0].linkedTo.id, f.id);
  assert.equal(linkByTicket({ plugin: 'github-source', sourceId: 'github', profile: null, key: 'OCTO/HELLO#12' }).id, f.id);
});

test('keyOf: a Jira key is upper-cased with the unchanged sentence; a GitHub key keeps its case', () => {
  assert.equal(keyOf('shop-124'), 'SHOP-124');
  assert.throws(() => keyOf('nope'), /key must be a ticket key such as SHOP-124/);
  assert.equal(keyOf('Octo/Hello#12', 'github-issue'), 'Octo/Hello#12');
  assert.equal(keyOf('https://github.com/Octo/Hello/issues/12', 'github-issue'), 'Octo/Hello#12');
  assert.throws(() => keyOf('SHOP-1', 'github-issue'), /key must be a GitHub issue such as owner\/repo#12/);
  assert.equal(refusal('pull_request', { key: 'a/b#1' }).message, 'a/b#1 is a pull request. Only issues can be brought in.');
});
