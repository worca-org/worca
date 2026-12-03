// test/requirements-import.test.mjs — the import service (plans/requirements-a61-design.md D2–D9, D12, D16) in mock mode: the real callSource
// with the shim's canned answers, jira-source linked with two connections. No tracker, no model, nothing written by a preview.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { linkPlugin } from '../src/core/plugin-store.mjs';
import { createProfile, writePluginConfig } from '../src/core/plugin-config.mjs';
import { callSource, setMockSourceResponses, PluginOpError } from '../src/core/plugin-shim.mjs';
import { createFeature, saveExportLink, listFeatures, getFeature, listTurns, linkByTicket, getJiraChoice, getExportLink, listAttachments, insertAttachment, mintAttachmentId, updateFeature } from '../src/core/requirements/store.mjs';
import { readsSettled } from '../src/core/requirements/attachment-job.mjs';
import { fileOrigins } from '../src/core/requirements/attachments.mjs';
import { rememberChoice } from '../src/core/requirements/ticket-choices.mjs';
import { LIMITS } from '../src/core/requirements/spec.mjs';
import { claimTicket, releaseTicket, markExporting, unmarkExporting } from '../src/core/requirements/starting.mjs';
import { saveSetup, _resetExportCaches } from '../src/core/requirements/export.mjs';
import { IMPORT_TIMEOUT_MS, importView, importOptions, searchTickets, previewImport, prepareImport, createImported, linkTicket, keyOf, addFromTicket } from '../src/core/requirements/import.mjs';

useTempHome(after, 'worca-req-import-');
const prevMock = process.env.WORCA_MOCK;
process.env.WORCA_MOCK = '1';
after(() => { if (prevMock === undefined) delete process.env.WORCA_MOCK; else process.env.WORCA_MOCK = prevMock; setMockSourceResponses(null); });

const SCOPE = { scopeType: 'project', scopeKey: 'shop-1' };
const ACME = { plugin: 'jira-source', sourceId: 'jira', profile: 'acme' };
const seen = [];
const d = { callSource: (o) => { seen.push(o); return callSource(o); } };
const reset = () => { seen.length = 0; setMockSourceResponses(null); };

before(async () => {
  await linkPlugin('jira-source', fileURLToPath(new URL('../plugins/jira-source', import.meta.url)));
  createProfile('jira-source', 'acme', 'acme.atlassian.net (Cloud)');
  createProfile('jira-source', 'beta', 'jira.beta.test (Data Center)');
  _resetExportCaches();
});

test("importView (D2, D3): the sources that can import; defaults from an export setup on an importing connection, else A6's default and All projects", async () => {
  reset();
  assert.equal(IMPORT_TIMEOUT_MS, 60_000);
  const v0 = await importView(SCOPE, {}, d);
  assert.deepEqual(v0.sources, [{ plugin: 'jira-source', sourceId: 'jira', name: 'Jira',
    profiles: [{ id: 'acme', label: 'acme.atlassian.net (Cloud)' }, { id: 'beta', label: 'jira.beta.test (Data Center)' }],
    importFormat: { keyPattern: '^[A-Z][A-Z0-9_]*-\\d+$', keyFlags: 'i', keyExample: 'SHOP-124', upperCase: true, oneProject: false },
    rules: { repoScoped: false, projectWord: 'project', ticketWord: 'ticket', shortName: null, sectionTargets: [], worcaLabel: true, priority: true,
      issueTypeOptional: false, editableTitle: false, maxText: null } }]);
  assert.deepEqual([v0.defaultConnection, v0.defaultProject], [ACME, null]);
  await saveSetup(SCOPE, { ...ACME, profile: 'beta', project: 'OPS', projectName: 'OPS — Operations', issueType: '10001', issueTypeName: 'Story' }, { by: 'po' }, d);
  const v1 = await importView(SCOPE, {}, d);
  assert.deepEqual([v1.defaultConnection, v1.defaultProject], [{ ...ACME, profile: 'beta' }, 'OPS']);
  assert.equal(seen.filter((c) => c.op !== 'capabilities').length, 0, 'no tracker call but the probe');
});

test('importView: a source whose capabilities do not say import is not offered', async () => {
  reset();
  _resetExportCaches();
  setMockSourceResponses({ capabilities: { writeBack: true, export: true } });
  assert.deepEqual((await importView(SCOPE, {}, d)).sources, []);
  setMockSourceResponses(null);
  _resetExportCaches();
});

test("importOptions and searchTickets (D4, D12): the connection's projects; the search through it within a minute, each ticket with the feature it follows", async () => {
  reset();
  const f = createFeature({ ...SCOPE, title: 'Cancel an order before it ships', description: 'x' });
  saveExportLink(f.seq, { ...ACME, trackerProject: 'SHOP', key: 'SHOP-123', url: 'https://mock.test/browse/SHOP-123' });
  assert.deepEqual((await importOptions(SCOPE, ACME, d)).projects.map((p) => p.value), ['SHOP', 'OPS']);
  const r = await searchTickets(SCOPE, { ...ACME, project: 'SHOP', search: 'cancel' }, d);
  assert.deepEqual(r.tickets.map((t) => [t.key, t.updatedOn, t.linkedTo && t.linkedTo.id]),
    [['SHOP-123', '26 Oct', f.id], ['SHOP-124', '25 Oct', null], ['SHOP-131', '24 Oct', null], ['SHOP-98', '12 Oct', null]]);
  assert.deepEqual(r.tickets[1], { key: 'SHOP-124', title: 'Partial cancel for multi-item orders', url: 'https://mock.test/browse/SHOP-124', type: 'Story',
    status: 'In progress', updatedOn: '25 Oct', linkedTo: null });
  const call = seen.find((c) => c.op === 'searchTickets');
  assert.deepEqual([call.profile, call.timeoutMs, call.args], ['acme', 60_000, { project: 'SHOP', search: 'cancel', openOnly: false }]);
  assert.equal((await searchTickets(SCOPE, { ...ACME, profile: 'beta' }, d)).tickets[0].linkedTo, null, 'linked through another connection is no link');
  await assert.rejects(searchTickets(SCOPE, { ...ACME, profile: 'gamma' }, d), (e) => e.code === 'BAD_REQUEST' && e.message === 'Choose a connection from the list.');
});

test("a tracker failure (D16, U1): A6's reach sentence — fixed phrases for auth and timeout, the connector's own sentence when it is product copy, else \"the Jira plugin stopped unexpectedly\"; the log keeps the first line only; an op the connector lost says it cannot import", async () => {
  reset();
  const logged = [];
  const was = console.error;
  console.error = (...a) => { logged.push(a.join(' ')); };
  try {
    for (const [kind, message, reason] of [
      ['auth', 'Jira token invalid or expired', 'the API token was refused'],
      ['timeout', 'plugin "jira-source" op "searchTickets" exceeded 60000ms', 'it did not answer within a minute'],
      ['network', 'Jira unreachable: fetch failed.', 'Jira unreachable: fetch failed'],
      ['plugin', 'Jira refused the request: The value \'SHOP\' does not exist for the field \'project\'.',
        "Jira refused the request: The value 'SHOP' does not exist for the field 'project'"],
      ['plugin', 'Jira 500: secret detail (GET /rest/api/2/search)', 'the Jira plugin stopped unexpectedly'],
      ['plugin', 'TypeError: x is not a function\n    at run (file:///plugin/index.mjs:1:1)\nTOKEN=abc123', 'the Jira plugin stopped unexpectedly']]) {
      setMockSourceResponses({ searchTickets: () => { throw new PluginOpError(kind, message); } });
      await assert.rejects(searchTickets(SCOPE, ACME, d), (e) => e.code === 'TRACKER' && e.message === `Worca could not reach Jira: ${reason}.`
        && e.data.kind === kind && !/secret|rest\/|TOKEN/.test(e.message), `${kind}: ${reason}`);
    }
    assert.ok(logged.some((l) => /secret detail/.test(l)), 'the raw first line goes to the log');
    assert.ok(logged.some((l) => /TypeError: x is not a function/.test(l)), 'the first line of a multi-line message is logged');
    assert.ok(!logged.some((l) => /TOKEN=|file:\/\/\/plugin/.test(l)), 'never the lines after it (M3: no plugin stderr in the log)');
    setMockSourceResponses({ searchTickets: undefined });
    await assert.rejects(searchTickets(SCOPE, ACME, d), (e) => e.code === 'TRACKER' && e.message === 'Jira cannot import any more.');
  } finally { console.error = was; setMockSourceResponses(null); }
});

test("previewImport (D5–D9): the ticket as the preview shows it, its default ticks, the connection, the remembered criteria field on the same connection; nothing written", async () => {
  reset();
  const before = listFeatures({ archived: true }).length;
  rememberChoice('existing', { ...SCOPE, ...ACME, trackerProject: 'SHOP' }, { map: { acceptance_criteria: 'customfield_10070' } });
  const p = await previewImport(SCOPE, { ...ACME, key: 'shop-124' }, d);
  assert.deepEqual(seen.find((c) => c.op === 'importTicket').args, { key: 'SHOP-124', criteriaField: 'customfield_10070' });
  assert.deepEqual([p.key, p.tracker, p.connection, p.title], ['SHOP-124', 'Jira', 'acme.atlassian.net (Cloud)', 'Partial cancel for multi-item orders']);
  assert.ok(!/Acceptance criteria/.test(p.description), 'the criteria section is out of the description');
  assert.deepEqual([p.criteria.from, p.criteria.items.length, p.criteria.picked], ['section', 3, [true, true, true]]);
  assert.deepEqual(p.comments.map((c) => c.picked), [true, true, true, false, true, true], 'every comment by a person; the app one unticked');
  assert.equal(p.redacted, 1);
  assert.ok(p.comments.at(-1).body.includes('ghp_<redacted>'));
  assert.deepEqual(p.attachments.map((a) => [a.name, a.picked, a.refused]), [['packing-slip.png', true, null], ['partial-cancel-flow.pdf', true, null],
    ['support-macro.txt', true, null], ['refund-matrix.xlsx', false, 'Not offered: Worca reads text, images and PDF. Save it as PDF to attach it here.'],
    ['pick-route-scan.pdf', false, 'Not offered: it is over 25 MB.']]);
  assert.deepEqual([p.commentsTotal, p.restrictedComments, p.olderComments, p.linkedTo, p.descriptionFile, 'fingerprint' in p], [7, 1, 0, null, null, false]);
  const other = await previewImport(SCOPE, { ...ACME, profile: 'beta', key: 'SHOP-124' }, d);
  assert.deepEqual(seen.filter((c) => c.op === 'importTicket').at(-1).args, { key: 'SHOP-124' }, 'a mapping on another connection names no field');
  assert.equal(other.connection, 'jira.beta.test (Data Center)');
  assert.equal(listFeatures({ archived: true }).length, before, 'nothing created');
});

test("previewImport: the caps count the form's own files (D9); a ticket another feature follows says so (D12); a gone key and a bad key", async () => {
  reset();
  const full = await previewImport(SCOPE, { ...ACME, key: 'SHOP-124', formFiles: { count: 8, bytes: 0 } }, d);
  assert.deepEqual(full.attachments.slice(0, 3).map((a) => [a.picked, a.capped]), [[true, null], [false, 'files'], [false, 'files']]);
  const linked = await previewImport(SCOPE, { ...ACME, key: 'SHOP-123' }, d);
  assert.equal(linked.linkedTo.title, 'Cancel an order before it ships');
  await assert.rejects(previewImport(SCOPE, { ...ACME, key: 'SHOP-999' }, d), (e) => e.code === 'NOT_FOUND' && e.data.gone === true
    && e.message === 'SHOP-999 was not found in Jira, or this connection cannot see it.');
  await assert.rejects(previewImport(SCOPE, { ...ACME, key: 'not a key' }, d), (e) => e.code === 'BAD_REQUEST' && e.message === 'key must be a ticket key such as SHOP-124');
});

test('final review M3: the search cursor is capped both ways: one longer than the 500 the search takes back is dropped (no Show more), never sent clipped', async () => {
  reset();
  const page = (cursor) => ({ tickets: [{ key: 'SHOP-124', title: 'Partial cancel', url: 'https://mock.test/browse/SHOP-124' }], cursor });
  setMockSourceResponses({ searchTickets: () => page('c'.repeat(500)) });
  assert.equal((await searchTickets(SCOPE, ACME, d)).cursor, 'c'.repeat(500), 'a cursor of 500 is offered');
  setMockSourceResponses({ searchTickets: () => page('c'.repeat(501)) });
  const r = await searchTickets(SCOPE, ACME, d);
  assert.equal('cursor' in r, false, 'one that would come back clipped is dropped');
  assert.equal(r.tickets.length, 1, 'the page itself is kept');
  await searchTickets(SCOPE, { ...ACME, cursor: 'c'.repeat(500) }, d);
  assert.equal(seen.filter((c) => c.op === 'searchTickets').at(-1).args.cursor, 'c'.repeat(500), 'and one of 500 goes back whole');
});

test('final review M4: at Start a criterion is redacted before it is clipped, so a secret cut at the item limit is still hidden', async () => {
  reset();
  const secret = `sk-ant-${'Q'.repeat(40)}`;
  const straddle = `${'a'.repeat(LIMITS.item - 15)} ${secret}`;   // clipped first, only 14 of its characters would stay: too few to look like a key
  const plan = await prepareImport(SCOPE, { ...ACME, key: 'SHOP-124', criteria: [straddle, `Keep ${secret} out`] }, {}, d);
  assert.equal(plan.criteria.length, 2);
  for (const c of plan.criteria) {
    assert.ok(c.text.length <= LIMITS.item, 'still clipped');
    assert.equal(/Q/.test(c.text), false, `no part of the secret: ${c.text.slice(LIMITS.item - 20)}`);
  }
  assert.ok(plan.criteria[0].text.startsWith('a'.repeat(LIMITS.item - 15)));
});

// ---- keys in each source's own format (GitHub import D1, D9) ----
const GH_FORMAT = { keyPattern: '^[A-Za-z0-9][A-Za-z0-9-]{0,38}/(?!\\.\\.?#)[A-Za-z0-9._-]{1,100}#[1-9]\\d{0,9}$', keyExample: 'octo/shop#12', upperCase: false, oneProject: true };
const ghIssue = (key, extra = {}) => ({ key, url: `https://github.com/${key.replace('#', '/issues/')}`, title: 'Partial cancel', description: 'Body.\n\n- [ ] One\n- [ ] Two',
  criteria: { field: { id: 'task-list', name: 'Task list' }, items: ['One', 'Two'] },
  comments: [{ id: '501', author: 'ann', authorKind: 'person', created: '2026-10-20T12:00:00Z', body: 'Looks right.' }], commentsTotal: 1, restrictedComments: 0,
  attachments: [], meta: { project: 'octo/Shop', projectName: 'octo/Shop', type: null, status: 'Open', priority: null }, fingerprint: 'fp', ...extra });
const GH_SCOPE = { scopeType: 'project', scopeKey: 'octo-shop' };
const asGithub = (ops = {}) => { _resetExportCaches(); setMockSourceResponses({ capabilities: { import: true, export: true, importFormat: GH_FORMAT }, ...ops }); };

test('Jira regression (I1): keyOf refuses "foo" with the SHOP-124 sentence; shop-124 becomes SHOP-124; search keys upper-cased; non-key rows dropped', async () => {
  reset();
  _resetExportCaches();
  assert.throws(() => keyOf('foo'), (e) => e.code === 'BAD_REQUEST' && e.message === 'key must be a ticket key such as SHOP-124');
  assert.throws(() => keyOf('octo/shop#12'), (e) => e.code === 'BAD_REQUEST');
  assert.equal(keyOf(' shop-124 '), 'SHOP-124');
  setMockSourceResponses({ searchTickets: () => ({ tickets: [{ key: 'shop-7', title: '' }, { key: 'octo/shop#12', title: 'x' }, { key: 'nope', title: 'y' }] }) });
  assert.deepEqual((await searchTickets(GH_SCOPE, ACME, d)).tickets.map((t) => [t.key, t.title]), [['SHOP-7', 'SHOP-7']]);
});

test('a source declaring a GitHub importFormat: search keeps octo/Shop#12 as is and drops a Jira-shaped row; the preview reads it; a malformed key refuses; another shape is the protocol error', async () => {
  reset();
  asGithub({ searchTickets: () => ({ tickets: [{ key: 'octo/Shop#12', title: '' }, { key: 'SHOP-124', title: 'Jira-shaped' }] }), importTicket: (a) => ghIssue(a.key) });
  try {
    assert.deepEqual((await searchTickets(GH_SCOPE, { ...ACME, project: 'octo/Shop' }, d)).tickets.map((t) => [t.key, t.title]), [['octo/Shop#12', 'octo/Shop#12']]);
    const p = await previewImport(GH_SCOPE, { ...ACME, key: 'octo/Shop#12' }, d);
    assert.deepEqual(seen.find((c) => c.op === 'importTicket').args, { key: 'octo/Shop#12' }, 'the key goes as typed, case kept');
    assert.deepEqual([p.key, p.criteria.from, p.criteria.items, p.comments.length], ['octo/Shop#12', 'field', ['One', 'Two'], 1]);
    seen.length = 0;
    await assert.rejects(previewImport(GH_SCOPE, { ...ACME, key: 'SHOP-124' }, d), (e) => e.code === 'BAD_REQUEST' && e.message === 'key must be a ticket key such as octo/shop#12');
    assert.equal(seen.filter((c) => c.op === 'importTicket').length, 0, 'I2: a refused key calls no tracker');
    setMockSourceResponses({ capabilities: { import: true, importFormat: GH_FORMAT }, importTicket: () => ghIssue('SHOP-124') });
    const logged = console.error;
    console.error = () => {};
    try {
      await assert.rejects(previewImport(GH_SCOPE, { ...ACME, key: 'octo/Shop#12' }, d), (e) => e.code === 'TRACKER' && e.data.kind === 'protocol');
    } finally { console.error = logged; }
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});

test('createImported for a GitHub key links it with meta.project as trackerProject; without meta.project it is "" (a Jira key still falls back to its prefix)', async () => {
  reset();
  asGithub({ importTicket: (a) => ghIssue(a.key) });
  try {
    const plan = await prepareImport(GH_SCOPE, { ...ACME, key: 'octo/Shop#12', comments: ['501'], criteria: ['One'] }, {}, d);
    const made = createImported(GH_SCOPE, { title: 'Partial cancel', description: 'Body.' }, plan, { by: 'po' }, d);
    const link = getExportLink(made.seq);
    assert.deepEqual([link.key, link.trackerProject, link.origin], ['octo/Shop#12', 'octo/Shop', 'import']);
    const turn = listTurns(made.seq).find((t) => t.kind === 'import');
    assert.equal(turn.payload.commentsFile, 'octo-Shop#12 comments.md');
    assert.deepEqual(listAttachments('feature', made.seq).map((a) => a.name), [turn.payload.commentsFile], 'I4: the stored name is the turn\'s');
    setMockSourceResponses({ capabilities: { import: true, importFormat: GH_FORMAT }, importTicket: (a) => ghIssue(a.key, { meta: {} }) });
    const bare = await prepareImport(GH_SCOPE, { ...ACME, key: 'octo/Shop#13' }, {}, d);
    assert.equal(getExportLink(createImported(GH_SCOPE, { title: 'x', description: 'y' }, bare, { by: 'po' }, d).seq).trackerProject, '');
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
  setMockSourceResponses({ importTicket: () => ({ ...ghIssue('SHOP-140'), meta: {} }) });
  const jira = await prepareImport(SCOPE, { ...ACME, key: 'SHOP-140' }, {}, d);
  assert.equal(getExportLink(createImported(SCOPE, { title: 'x', description: 'y' }, jira, { by: 'po' }, d).seq).trackerProject, 'SHOP');
  setMockSourceResponses(null);
});

test('importView sources carry importFormat; a project of 140 characters reaches searchTickets whole', async () => {
  reset();
  asGithub({ searchTickets: () => ({ tickets: [] }) });
  try {
    const v = await importView(GH_SCOPE, {}, d);
    assert.deepEqual(v.sources[0].importFormat, { ...GH_FORMAT, keyFlags: '' });
    const project = `${'o'.repeat(39)}/${'r'.repeat(100)}`;
    await searchTickets(GH_SCOPE, { ...ACME, project }, d);
    assert.equal(seen.find((c) => c.op === 'searchTickets').args.project, project);
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});

// ---- the connection's project list is kept for 10 minutes (importOptions pages through every project of the tracker) ----
const optionCalls = () => seen.filter((c) => c.op === 'importOptions').length;
const clocked = (t) => ({ callSource: (o) => { seen.push(o); return callSource(o); }, now: () => t.at });

test('importOptions keeps the project list per connection for 10 minutes, then asks the tracker again', async () => {
  reset();
  _resetExportCaches();
  const t = { at: 1_000_000 };
  const dd = clocked(t);
  const first = await importOptions(SCOPE, ACME, dd);
  assert.deepEqual((await importOptions(SCOPE, ACME, dd)).projects, first.projects);
  assert.equal(optionCalls(), 1, 'the second ask is answered from memory');
  await importOptions(SCOPE, { ...ACME, profile: 'beta' }, dd);
  assert.equal(optionCalls(), 2, 'another profile is another connection');
  t.at += 10 * 60_000 - 1;
  await importOptions(SCOPE, ACME, dd);
  assert.equal(optionCalls(), 2, 'still inside the 10 minutes');
  t.at += 2;
  await importOptions(SCOPE, ACME, dd);
  assert.equal(optionCalls(), 3, 'after the 10 minutes');
});

test('importOptions: a change to the connection\'s settings, or to the plugin\'s install, drops the kept list', async () => {
  reset();
  _resetExportCaches();
  const t = { at: 5_000_000 };
  const dd = clocked(t);
  await importOptions(SCOPE, ACME, dd);
  await writePluginConfig('jira-source', [{ key: 'baseUrl' }], { baseUrl: 'https://other.atlassian.net' }, 'acme');
  await importOptions(SCOPE, ACME, dd);
  assert.equal(optionCalls(), 2, 'the profile\'s configuration changed');
  await importOptions(SCOPE, ACME, dd);
  assert.equal(optionCalls(), 2);
  await linkPlugin('jira-source', fileURLToPath(new URL('../plugins/jira-source', import.meta.url)));
  await importOptions(SCOPE, ACME, dd);
  assert.equal(optionCalls(), 3, 'the plugin was linked again');
});

test('importOptions: a failure is not kept, and calls at the same moment share one tracker call', async () => {
  reset();
  _resetExportCaches();
  const logged = console.error;
  console.error = () => {};
  try {
    let n = 0;
    const dd = { callSource: async (o) => { seen.push(o); if (o.op !== 'importOptions') return callSource(o); n += 1; await new Promise((r) => setTimeout(r, 20)); if (n === 1) throw new PluginOpError('network', 'Jira unreachable: fetch failed.'); return callSource(o); } };
    await assert.rejects(importOptions(SCOPE, ACME, dd), (e) => e.code === 'TRACKER');
    const [a, b] = await Promise.all([importOptions(SCOPE, ACME, dd), importOptions(SCOPE, ACME, dd)]);
    assert.deepEqual(a, b);
    assert.equal(optionCalls(), 2, 'one failed call, then one shared call for the two askers');
  } finally { console.error = logged; }
});

// ---- Jira fields, readable attachments, the criteria source, a pasted link and Remember (plan §3.4, D5–D7, D12–D14) ----
const scopeN = (n) => ({ scopeType: 'project', scopeKey: `shop-f${n}` });
const choiceKey = (scope, over = {}) => ({ ...scope, ...ACME, trackerProject: 'SHOP', ...over });
const tickedFields = (p) => p.fields.filter((f) => f.picked).map((f) => f.id);

test('R-jira-1: two connections are two importView entries named as their profiles were given', async () => {
  reset();
  const v = await importView(scopeN(1), {}, d);
  assert.deepEqual(v.sources[0].profiles.map((p) => [p.id, p.label]), [['acme', 'acme.atlassian.net (Cloud)'], ['beta', 'jira.beta.test (Data Center)']]);
  assert.equal((await previewImport(scopeN(1), { ...ACME, profile: 'beta', key: 'SHOP-124' }, d)).connection, 'jira.beta.test (Data Center)');
});

test('pasted link: one connected Jira resolves; none is notConnected; two are ambiguous; a connection that does not own the link is refused', async () => {
  reset();
  const url = 'https://mock.test/browse/shop-124';
  const both = await linkTicket(scopeN(2), { url }, d);
  assert.deepEqual([both.ambiguous, both.choices.map((c) => [c.profile, c.label])],
    [true, [['acme', 'acme.atlassian.net (Cloud)'], ['beta', 'jira.beta.test (Data Center)']]]);
  const one = await linkTicket(scopeN(2), { url, connection: { ...ACME, profile: 'beta' } }, d);
  assert.deepEqual(one, { connection: { ...ACME, profile: 'beta', label: 'jira.beta.test (Data Center)' }, key: 'SHOP-124' });
  const refuse = (e) => e.code === 'BAD_REQUEST' && e.data.notConnected === true && e.message === 'That link points to a tracker that is not connected in Worca.';
  await assert.rejects(linkTicket(scopeN(2), { url: 'https://elsewhere.test/browse/SHOP-1' }, d), refuse);
  await assert.rejects(linkTicket(scopeN(2), { url: 'https://elsewhere.test/browse/SHOP-1', connection: ACME }, d), refuse);
  await assert.rejects(linkTicket(scopeN(2), { url, connection: { ...ACME, profile: 'gamma' } }, d), (e) => e.code === 'BAD_REQUEST' && e.message === 'Choose a connection from the list.');
  await assert.rejects(linkTicket(scopeN(2), { url: '  ' }, d), (e) => e.code === 'BAD_REQUEST');
  assert.equal(seen.filter((c) => c.op !== 'capabilities' && c.op !== 'linkKey').length, 0, 'only the link is asked');
});

test('searchTickets: the server derives openOnly — on with no search text, off once there is one', async () => {
  reset();
  await searchTickets(scopeN(3), ACME, d);
  await searchTickets(scopeN(3), { ...ACME, search: 'cancel' }, d);
  assert.deepEqual(seen.filter((c) => c.op === 'searchTickets').map((c) => c.args.openOnly), [true, false]);
});

test('preview fields (I9, I6): none ticked without a saved choice; the remembered ones for this connection and Jira project only; a stale id is dropped', async () => {
  reset();
  const sc = scopeN(4);
  const none = await previewImport(sc, { ...ACME, key: 'SHOP-124' }, d);
  assert.deepEqual(none.fields, [
    { id: 'customfield_10070', name: 'Acceptance Criteria', text: '- A customer can cancel the items that have not been picked up.', cut: false, picked: false },
    { id: 'customfield_10072', name: 'Release note', text: 'Partial cancel for multi-item orders.', cut: false, picked: false }]);
  assert.equal(none.fieldsMore, 0);
  assert.equal('knownFields' in none, false);
  rememberChoice('import', choiceKey(sc), { fields: ['customfield_10072', 'customfield_gone'] });
  assert.deepEqual(tickedFields(await previewImport(sc, { ...ACME, key: 'SHOP-124' }, d)), ['customfield_10072']);
  assert.deepEqual(getJiraChoice({ ...choiceKey(sc), kind: 'import' }), { fields: ['customfield_10072', 'customfield_gone'] }, 'M9: a preview never rewrites the stored choice');
  assert.deepEqual(tickedFields(await previewImport(sc, { ...ACME, profile: 'beta', key: 'SHOP-124' }, d)), [], 'another connection');
  assert.deepEqual(tickedFields(await previewImport(sc, { ...ACME, key: 'OPS-7' }, d)), [], 'another Jira project');
  assert.deepEqual(tickedFields(await previewImport(scopeN(5), { ...ACME, key: 'SHOP-124' }, d)), [], 'another Worca project');
});

test('preview fields: a ticket that sends more than it lists reports fieldsMore; fields are redacted (counted with the secret the ticket already hides)', async () => {
  reset();
  const secret = `ghp_${'a'.repeat(36)}`;
  const base = (await callSource({ plugin: 'jira-source', sourceId: 'jira', profile: 'acme', op: 'importTicket', args: { key: 'SHOP-124' } }));
  setMockSourceResponses({ importTicket: { ...base, fieldsMore: 4, fields: [{ id: 'customfield_1', name: 'Notes', text: `token ${secret}`, cut: true }] } });
  const p = await previewImport(scopeN(6), { ...ACME, key: 'SHOP-124' }, d);
  assert.deepEqual([p.fieldsMore, p.fields[0].cut, p.fields[0].text.includes(secret), p.redacted], [4, true, false, 2]);
  setMockSourceResponses({ importTicket: { ...base, fields: undefined, fieldsMore: undefined } });
  const old = await previewImport(scopeN(6), { ...ACME, key: 'SHOP-124' }, d);
  assert.deepEqual([old.fields, old.fieldsMore], [[], 0], 'a connector that sends no fields');
});

test('preview attachments (D14): attachmentAccess is asked with every id, a forbidden or gone file is unreadable and unticked, a failure or a late answer marks nothing', async () => {
  reset();
  const ids = ['10041', '10042', '10043', '10044', '10045'];
  const p = await previewImport(scopeN(7), { ...ACME, key: 'SHOP-124' }, d);
  const call = seen.find((c) => c.op === 'attachmentAccess');
  assert.deepEqual([call.args, call.profile, call.timeoutMs], [{ key: 'SHOP-124', ids }, 'acme', 15_000]);
  assert.deepEqual(p.attachments.map((a) => [a.id, a.unreadable && a.unreadable.reason ? true : null, a.picked]),
    [['10041', null, true], ['10042', null, true], ['10043', null, true], ['10044', null, false], ['10045', true, false]]);
  assert.equal(p.attachments[4].unreadable.code, 'forbidden');
  assert.equal(p.attachments[4].refused, 'Not offered: it is over 25 MB.', 'the size reason stays');
  setMockSourceResponses({ attachmentAccess: { access: { 10042: { ok: false, reason: 'gone' }, 10043: { ok: true } } } });
  const g = await previewImport(scopeN(7), { ...ACME, key: 'SHOP-124' }, d);
  assert.deepEqual(g.attachments.map((a) => [a.picked, a.unreadable ? a.unreadable.code : null]).slice(0, 3), [[true, null], [false, 'gone'], [true, null]]);
  assert.ok(g.attachments[1].unreadable.reason.length > 10, 'a sentence the page can show');
  setMockSourceResponses({ attachmentAccess: () => { throw new PluginOpError('network', 'down'); } });
  const f = await previewImport(scopeN(7), { ...ACME, key: 'SHOP-124' }, d);
  assert.deepEqual(f.attachments.map((a) => a.unreadable), [null, null, null, null, null]);
  setMockSourceResponses({ attachmentAccess: () => new Promise(() => {}) });
  const late = await previewImport(scopeN(7), { ...ACME, key: 'SHOP-124' }, { ...d, accessTimeoutMs: 30 });
  assert.deepEqual(late.attachments.map((a) => a.unreadable), [null, null, null, null, null]);
  setMockSourceResponses({ attachmentAccess: undefined });
  const unknown = await previewImport(scopeN(7), { ...ACME, key: 'SHOP-124' }, d);
  assert.equal(unknown.attachments.every((a) => a.unreadable === null), true, 'a connector without the op marks nothing');
});

test('criteria source (D6): the remembered mapping field is asked for; with none the criteria come from a description section, and a field named like it is not used', async () => {
  reset();
  const sc = scopeN(8);
  const asked = () => seen.filter((c) => c.op === 'importTicket').at(-1).args;
  const p = await previewImport(sc, { ...ACME, key: 'SHOP-124' }, d);
  assert.deepEqual(asked(), { key: 'SHOP-124' }, 'no mapping, no field');
  assert.deepEqual([p.criteria.from, p.criteria.items.length], ['section', 3]);
  assert.equal(tickedFields(p).length, 0);
  rememberChoice('existing', choiceKey(sc), { map: { acceptance_criteria: 'customfield_10070' } });
  await previewImport(sc, { ...ACME, key: 'SHOP-124' }, d);
  assert.deepEqual(asked(), { key: 'SHOP-124', criteriaField: 'customfield_10070' });
  await previewImport(sc, { ...ACME, key: 'OPS-3' }, d);
  assert.deepEqual(asked(), { key: 'OPS-3' }, 'a mapping of another Jira project');
  await previewImport(sc, { ...ACME, profile: 'beta', key: 'SHOP-124' }, d);
  assert.deepEqual(asked(), { key: 'SHOP-124' }, 'a mapping of another connection');
  const seeded = scopeN(9);
  const f = createFeature({ ...seeded, title: 'Linked', description: 'x' });
  saveExportLink(f.seq, { ...ACME, trackerProject: 'SHOP', key: 'SHOP-50', fields: { criteria: { target: 'field', field: 'customfield_10071' } } });
  await previewImport(seeded, { ...ACME, key: 'SHOP-124' }, d);
  assert.equal(asked().criteriaField, 'customfield_10071', 'the seed from a linked ticket of this scope');
  await prepareImport(sc, { ...ACME, key: 'SHOP-124' }, {}, d);
  assert.equal(asked().criteriaField, 'customfield_10070', 'the second read asks for it too');
});

test('prepareImport: fromTicket.fields keeps the ids on the ticket and drops the rest, and the Remember flag travels with the plan', async () => {
  reset();
  const plan = await prepareImport(scopeN(10), { ...ACME, key: 'SHOP-124', fields: ['customfield_10072', 'customfield_10072', 'nope', 7], remember: true }, {}, d);
  assert.deepEqual([plan.fields, plan.remember], [['customfield_10072'], true]);
  const bare = await prepareImport(scopeN(10), { ...ACME, key: 'SHOP-124' }, {}, d);
  assert.deepEqual([bare.fields, bare.remember], [[], false]);
  assert.equal((await prepareImport(scopeN(10), { ...ACME, key: 'SHOP-124', remember: 'yes' }, {}, d)).remember, false, 'only true counts');
});

test('create (I7, I2, I5): the choice is saved after the commit only when asked, the turn records the fields, a failed write never fails the import, a failed create saves nothing and links nothing', async () => {
  reset();
  const sc = scopeN(11);
  const read = (over) => prepareImport(sc, { ...ACME, key: 'SHOP-124', fields: ['customfield_10070', 'customfield_10072'], ...over }, {}, d);
  const key = { ...choiceKey(sc), kind: 'import' };
  const plain = createImported(sc, { title: 'One', description: 'The form text.' }, await read({}), {}, d);
  assert.equal(getJiraChoice(key), null, 'not asked, not saved');
  assert.deepEqual(listTurns(plain.seq).find((t) => t.kind === 'import').payload.fields, ['customfield_10070', 'customfield_10072']);
  assert.equal(getFeature(plain.seq).description, 'The form text.', 'the description is the form’s own');
  const made = createImported(sc, { title: 'Two', description: 'x' }, await read({ key: 'SHOP-131', remember: true, fields: ['customfield_10072'] }), { by: 'po' }, d);
  assert.deepEqual(getJiraChoice(key), { fields: ['customfield_10072'] });
  assert.deepEqual(tickedFields(await previewImport(sc, { ...ACME, key: 'SHOP-124' }, d)), ['customfield_10072'], 'the next import starts ticked');
  assert.equal(linkByTicket({ ...ACME, key: 'SHOP-131' }).seq, made.seq);
  const again = createImported(sc, { title: 'Three', description: 'x' }, await read({ key: 'SHOP-131' }), {}, d);
  assert.equal(listTurns(again.seq).find((t) => t.kind === 'import').payload.linked, false, 'I5: a second import of the ticket does not relink');
  assert.equal(linkByTicket({ ...ACME, key: 'SHOP-131' }).seq, made.seq);
  const logged = console.error;
  const errors = [];
  console.error = (...a) => errors.push(a.join(' '));
  try {
    const boom = { ...d, putJiraChoice: () => { throw new Error('disk full'); } };
    const ok = createImported(sc, { title: 'Four', description: 'x' }, await read({ key: 'SHOP-98', remember: true }), {}, boom);
    assert.ok(ok.seq, 'the import stands');
    assert.ok(errors.some((e) => /disk full/.test(e)), 'and the failure is logged');
    const before = listFeatures({ archived: true }).length;
    const plan = await read({ key: 'SHOP-77', remember: true, fields: ['customfield_10070'] });
    assert.throws(() => createImported(sc, { title: '', description: 'x' }, plan, {}, d));
    assert.equal(listFeatures({ archived: true }).length, before, 'no feature');
    assert.equal(linkByTicket({ ...ACME, key: 'SHOP-77' }), null, 'no link');
    assert.deepEqual(getJiraChoice(key), { fields: ['customfield_10072'] }, 'and nothing remembered');
  } finally { console.error = logged; }
});

// ---- review fixes: M8 (redact, then cut), M1 (a ticket an export holds is not linked by an import) ----

test('M8: a field text is redacted whole before it is cut at 4,000, so a secret across the cut is hidden; the host also caps the fields, their ids and names', async () => {
  reset();
  const secret = `sk-ant-${'Q'.repeat(40)}`;
  const straddle = `${'a'.repeat(3990)} ${secret} tail`;
  const many = Array.from({ length: 33 }, (_, i) => ({ id: `customfield_${i}`, name: `F${i}`, text: `v${i}`, cut: false }));
  setMockSourceResponses({ importTicket: (args) => ({ key: args.key, url: 'https://mock.test/browse/SHOP-124', title: 'T', description: 'd', comments: [], attachments: [], meta: {},
    fields: [{ id: 'customfield_straddle', name: `N${'n'.repeat(300)}`, text: straddle, cut: false }, { id: 'i'.repeat(300), name: '', text: 'x', cut: false }, ...many], fieldsMore: 2,
    knownFields: [] }) });
  const p = await previewImport(scopeN(20), { ...ACME, key: 'SHOP-124' }, d);
  const first = p.fields[0];
  assert.equal(/Q/.test(first.text), false, `no part of the secret: ${first.text.slice(3970)}`);
  assert.deepEqual([first.cut, first.text.length <= 4000 + 40, first.name.length], [true, true, 200]);
  assert.ok(first.text.endsWith('(cut at 4,000 characters)'));
  assert.deepEqual([p.fields.length, p.fieldsMore, p.fields[1].id.length, p.fields[1].name], [30, 2 + 5, 100, p.fields[1].id]);
});

test('M1: a ticket a feature\'s export holds is not linked by an import of it: the feature is made, follows nothing, and the turn names the holder', async () => {
  reset();
  const holder = createFeature({ ...SCOPE, title: 'Exporting', description: 'd' });
  const sc = scopeN(21);
  const plan = await prepareImport(sc, { ...ACME, key: 'SHOP-777' }, {}, d);
  assert.equal(claimTicket(ACME, 'SHOP-777', holder.seq), true);
  try {
    const made = createImported(sc, { title: 'Imported', description: 'x' }, plan, {}, d);
    assert.equal(linkByTicket({ ...ACME, key: 'SHOP-777' }), null);
    const turn = listTurns(made.seq).find((t) => t.kind === 'import').payload;
    assert.deepEqual([turn.linked, turn.linkedTo], [false, holder.id]);
  } finally { releaseTicket(ACME, 'SHOP-777', holder.seq); }
});

test('M8b: a field the connector cut may end inside a secret: an unterminated private key and the last word are dropped before the text is kept', async () => {
  reset();
  const block = `-----BEGIN RSA PRIVATE KEY-----\n${'MIIEowIBAAKCAQEA'.repeat(60)}\n-----END RSA PRIVATE KEY-----`;
  const half = `-----BEGIN RSA PRIVATE KEY-----\n${'MIIEowIBAAKCAQEA'.repeat(60)}`;
  const text = `${block}\n${block}\nnotes ${half}`;
  const many = [{ id: 'customfield_key', name: 'Key', text, cut: true }, { id: 'customfield_tok', name: 'Tok', text: 'notes ghp_ABCDE', cut: true },
    { id: 'customfield_whole', name: 'Whole', text: 'notes ghp_ABCDE', cut: false }];
  setMockSourceResponses({ importTicket: (args) => ({ key: args.key, url: 'https://mock.test/browse/SHOP-124', title: 'T', description: 'd', comments: [], attachments: [], meta: {},
    fields: many, fieldsMore: 0, knownFields: [] }) });
  const p = await previewImport(scopeN(21), { ...ACME, key: 'SHOP-124' }, d);
  assert.equal(/MIIEow|BEGIN RSA/.test(p.fields[0].text), false, p.fields[0].text);
  assert.equal(/ghp_/.test(p.fields[1].text), false, 'the last word of a cut field goes');
  assert.ok(p.fields[2].text.includes('ghp_'), 'a field that was not cut keeps its text');
});

// ---- GitHub import on the host: covered repositories, keys, Fields, files, Remember and Add from a ticket (plan §3.4, §3.6, Steps 1, 2, 4, 5) ----
// The stand-in connector is jira-source's mock with GitHub's capabilities, so the tracker's own name stays "Jira" in the sentences and turns.
const REPO_CAPS = { import: true, export: true, importFormat: GH_FORMAT, repoScoped: true, projectWord: 'repository' };
const asRepos = (ops = {}) => asGithub({ capabilities: REPO_CAPS, ...ops });
const covering = (...repos) => ({ ...d, coveredRepos: async () => ({ repos, checkouts: 1 }) });
const downloadsFail = { callSource: (o) => { seen.push(o); return o.op === 'downloadAttachment' ? Promise.reject(new PluginOpError('network', 'down')) : callSource(o); } };
const quietly = async (fn) => { const was = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = was; } };
const ghFile = (id, name, bytes = null) => ({ id, name, bytes });
const repoOfKey = (key) => key.slice(0, key.lastIndexOf('#'));
const ghStand = (extra = {}) => (a) => ghIssue(a.key, { meta: { project: repoOfKey(a.key), projectName: repoOfKey(a.key) }, ...extra });
const turnsOf = (seq) => listTurns(seq).map((t) => t.kind);

test('T1.6: the criteria-field lookup of a repository-scoped ticket uses its lower-cased repository', async () => {
  reset();
  const sc = { scopeType: 'project', scopeKey: 'gh-t16' };
  asRepos({ importTicket: ghStand() });
  try {
    rememberChoice('existing', { ...sc, ...ACME, trackerProject: 'acme/my-app' }, { map: { acceptance_criteria: 'task-list' } });
    await previewImport(sc, { ...ACME, key: 'Acme/My-App#3' }, covering('Acme/My-App'));
    assert.deepEqual(seen.find((c) => c.op === 'importTicket').args, { key: 'Acme/My-App#3', criteriaField: 'task-list' });
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});

test('T2.8: options of a repository-scoped tracker list only the covered repositories, and the connector got `only`', async () => {
  reset();
  asRepos({ importOptions: () => ({ projects: [{ value: 'octo/shop' }, { value: 'other/leak' }, { value: 'octo/lib' }] }) });
  try {
    const r = await importOptions(GH_SCOPE, ACME, covering('octo/shop', 'octo/lib'));
    assert.deepEqual(r.projects.map((p) => p.value), ['octo/shop', 'octo/lib'], 'a repository the scope does not cover is never listed');
    assert.deepEqual(seen.find((c) => c.op === 'importOptions').args, { only: ['octo/shop', 'octo/lib'] });
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});

test('T2.9: a search in an uncovered repository, or for an uncovered issue, is 400 notCovered and calls no tracker', async () => {
  reset();
  asRepos({ searchTickets: () => ({ tickets: [{ key: 'octo/shop#1', title: 'One' }, { key: 'other/leak#2', title: 'Leaked' }] }) });
  const dd = covering('octo/shop');
  try {
    const refused = (repo) => (e) => e.code === 'BAD_REQUEST' && e.data.notCovered === true && e.data.repo === repo;
    await assert.rejects(searchTickets(GH_SCOPE, { ...ACME, project: 'other/leak' }, dd), refused('other/leak'));
    await assert.rejects(searchTickets(GH_SCOPE, { ...ACME, project: 'octo/shop', search: 'other/leak#2' }, dd), refused('other/leak'));
    // M1: the forms the key format does not match (a URL, leading zeros) name a repository too
    await assert.rejects(searchTickets(GH_SCOPE, { ...ACME, project: 'octo/shop', search: 'https://github.com/other/leak/issues/3' }, dd), refused('other/leak'));
    await assert.rejects(searchTickets(GH_SCOPE, { ...ACME, project: 'octo/shop', search: 'other/leak#012' }, dd), refused('other/leak'));
    assert.equal(seen.filter((c) => c.op === 'searchTickets').length, 0);
    const ok = await searchTickets(GH_SCOPE, { ...ACME, project: 'OCTO/Shop' }, dd);
    assert.deepEqual(ok.tickets.map((t) => t.key), ['octo/shop#1'], 'the covered repository is searched, case aside; a row of another repository is dropped');
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});

test('T2.10, T2.11: a pasted link to an uncovered repository is 400 notCovered ("repository"); a pull request link is 400 notIssue', async () => {
  reset();
  asRepos({ linkKey: (a) => (/pull/.test(a.url) ? { notIssue: true } : { key: 'other/leak#7' }) });
  try {
    await assert.rejects(linkTicket(GH_SCOPE, { url: 'https://github.com/other/leak/issues/7' }, covering('octo/shop')),
      (e) => e.code === 'BAD_REQUEST' && e.data.notCovered === true && e.data.repo === 'other/leak' && /repository/.test(e.message));
    await assert.rejects(linkTicket(GH_SCOPE, { url: 'https://github.com/octo/shop/pull/7' }, covering('octo/shop')),
      (e) => e.code === 'BAD_REQUEST' && e.data.notIssue === true);
    const ok = await linkTicket(GH_SCOPE, { url: 'https://github.com/other/leak/issues/7', connection: ACME }, covering('other/leak'));
    assert.equal(ok.key, 'other/leak#7');
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});

test('T2.12: a Jira tracker is not repository-scoped: nothing is refused and the covered repositories are never read', async () => {
  reset();
  _resetExportCaches();
  const never = { ...d, coveredRepos: async () => { throw new Error('read the repositories of a Jira scope'); } };
  assert.deepEqual((await importOptions(SCOPE, ACME, never)).projects.map((p) => p.value), ['SHOP', 'OPS']);
  assert.ok((await searchTickets(SCOPE, { ...ACME, project: 'ANY' }, never)).tickets, 'a project of any name is searched');
  assert.equal((await previewImport(SCOPE, { ...ACME, key: 'SHOP-124' }, never)).key, 'SHOP-124');
  assert.equal('coveredRepos' in (await importView(SCOPE, {}, never)).sources[0], false);
});

test('T2.14 (M3): two scopes on one connection within the TTL each list only their own repositories', async () => {
  reset();
  const { _resetCoveredRepos } = await import('../src/core/requirements/covered-repos.mjs');
  _resetCoveredRepos();
  asRepos({ importOptions: (a) => ({ projects: a.only.map((v) => ({ value: v })) }) });
  const dd = { ...clocked({ at: 9_000_000 }), listProjects: async () => [{ key: 'ta', path: '/a' }, { key: 'tb', path: '/b' }],
    listRemotes: async (dir) => ({ ok: true, remotes: [{ forge: 'github', host: 'github.com', slug: dir === '/a' ? 'octo/a' : 'octo/b' }] }) };
  try {
    const a = await importOptions({ scopeType: 'project', scopeKey: 'ta' }, ACME, dd);
    const b = await importOptions({ scopeType: 'project', scopeKey: 'tb' }, ACME, dd);
    assert.deepEqual([a.projects.map((p) => p.value), b.projects.map((p) => p.value)], [['octo/a'], ['octo/b']]);
    assert.deepEqual(seen.filter((c) => c.op === 'importOptions').map((c) => c.args.only), [['octo/a'], ['octo/b']]);
    await importOptions({ scopeType: 'project', scopeKey: 'ta' }, ACME, dd);
    assert.equal(optionCalls(), 2, 'the same scope again is answered from memory');
  } finally { setMockSourceResponses(null); _resetExportCaches(); _resetCoveredRepos(); }
});

test('importView: a repository-scoped source carries its rules and the covered repositories; the single one is the default project', async () => {
  reset();
  asRepos();
  try {
    const one = await importView(GH_SCOPE, {}, covering('octo/shop'));
    assert.deepEqual([one.sources[0].rules.repoScoped, one.sources[0].rules.projectWord, one.sources[0].coveredRepos, one.defaultProject], [true, 'repository', ['octo/shop'], 'octo/shop']);
    const two = await importView(GH_SCOPE, {}, covering('octo/shop', 'octo/lib'));
    assert.deepEqual([two.sources[0].coveredRepos, two.defaultProject], [['octo/shop', 'octo/lib'], null]);
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});

test('previewImport and the create refuse an uncovered repository before any tracker call', async () => {
  reset();
  asRepos({ importTicket: ghStand() });
  const dd = covering('octo/shop');
  try {
    const refused = (e) => e.code === 'BAD_REQUEST' && e.data.notCovered === true && e.data.repo === 'other/leak';
    await assert.rejects(previewImport(GH_SCOPE, { ...ACME, key: 'other/leak#1' }, dd), refused);
    await assert.rejects(prepareImport(GH_SCOPE, { ...ACME, key: 'other/leak#1' }, {}, dd), refused);
    assert.equal(seen.filter((c) => c.op === 'importTicket').length, 0);
    assert.equal((await previewImport(GH_SCOPE, { ...ACME, key: 'Octo/Shop#1' }, dd)).key, 'Octo/Shop#1', 'the case of the repository does not matter');
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});

const GH_FIELDS = [{ id: 'labels', name: 'Labels', text: 'bug, ui' }, { id: 'assignees', name: 'Assignees', text: '@ann' },
  { id: 'milestone', name: 'Milestone', text: 'v2' }, { id: 'type', name: 'Issue type', text: 'Bug' }];

test('T4.1: a GitHub preview lists the four fields, none ticked without a remembered choice', async () => {
  reset();
  asRepos({ importTicket: ghStand({ fields: GH_FIELDS, knownFields: GH_FIELDS.map((f) => f.id) }) });
  try {
    const p = await previewImport(GH_SCOPE, { ...ACME, key: 'octo/Shop#1' }, covering('octo/shop'));
    assert.deepEqual(p.fields.map((f) => [f.id, f.picked]), [['labels', false], ['assignees', false], ['milestone', false], ['type', false]]);
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});

test('T4.2: a file the person may not read is unreadable and unticked; a create with the other one makes exactly one download row', async () => {
  reset();
  const files = [ghFile('f1', 'one.png'), ghFile('f2', 'two.png')];
  asRepos({ importTicket: ghStand({ attachments: files }), attachmentAccess: { access: { f1: { ok: false, reason: 'forbidden' }, f2: { ok: true, bytes: 2000 } } } });
  const dd = { ...covering('octo/shop'), ...downloadsFail };
  try {
    const p = await previewImport(GH_SCOPE, { ...ACME, key: 'octo/Shop#1' }, dd);
    assert.deepEqual(p.attachments.map((a) => [a.id, a.picked, a.bytes, a.unreadable && a.unreadable.code]), [['f1', false, 0, 'forbidden'], ['f2', true, 2000, null]]);
    assert.match(p.attachments[0].unreadable.reason, /not allowed to read it in Jira/, 'the tracker\'s own name, not a fixed "Jira"');
    const plan = await prepareImport(GH_SCOPE, { ...ACME, key: 'octo/Shop#1', attachments: ['f2'] }, {}, dd);
    const made = await quietly(async () => {
      const m = createImported(GH_SCOPE, { title: 'T', description: 'x' }, plan, { by: 'po' }, dd);
      assert.equal(listAttachments('feature', m.seq).length, 1, 'exactly one download row');
      await readsSettled({ type: 'feature', id: m.seq });
      return m;
    });
    assert.deepEqual(listAttachments('feature', made.seq).map((r) => [r.fetch.id, r.fetch.key]), [['f2', 'octo/Shop#1']]);
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});

test('T4.3: Remember keeps a repository-scoped choice per scope and per repository, whatever the case of the repository', async () => {
  reset();
  const sc = { scopeType: 'project', scopeKey: 'gh-t43' };
  asRepos({ importTicket: ghStand({ fields: GH_FIELDS, knownFields: GH_FIELDS.map((f) => f.id) }) });
  const dd = { ...covering('Octo/Shop', 'octo/other'), ...downloadsFail };
  const ticked = async (scope, key) => (await previewImport(scope, { ...ACME, key }, dd)).fields.filter((f) => f.picked).map((f) => f.id);
  try {
    const plan = await prepareImport(sc, { ...ACME, key: 'Octo/Shop#1', fields: ['labels', 'milestone'], remember: true }, {}, dd);
    createImported(sc, { title: 'T', description: 'x' }, plan, { by: 'po' }, dd);
    assert.deepEqual(getJiraChoice({ ...sc, ...ACME, trackerProject: 'octo/shop', kind: 'import' }), { fields: ['labels', 'milestone'] }, 'stored under the lower-cased repository');
    assert.deepEqual(await ticked(sc, 'octo/Shop#2'), ['labels', 'milestone']);
    assert.deepEqual(await ticked(sc, 'octo/other#1'), [], 'another repository');
    assert.deepEqual(await ticked({ scopeType: 'project', scopeKey: 'gh-t43b' }, 'octo/Shop#2'), [], 'another scope');
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});

test('T4.4: a 5,000-character label text is cut to 4,000 characters, with the note', async () => {
  reset();
  asRepos({ importTicket: ghStand({ fields: [{ id: 'labels', name: 'Labels', text: `${'label '.repeat(900)}` }], knownFields: ['labels'] }) });
  try {
    const f = (await previewImport(GH_SCOPE, { ...ACME, key: 'octo/Shop#1' }, covering('octo/shop'))).fields[0];
    assert.deepEqual([f.cut, f.text.length <= 4000 + 40, f.text.endsWith('(cut at 4,000 characters)')], [true, true, true]);
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});

test('T4.6: a Jira import pre-ticks the remembered fields with knownFields and with knownFields null', async () => {
  reset();
  const sc = scopeN(30);
  const base = await callSource({ plugin: 'jira-source', sourceId: 'jira', profile: 'acme', op: 'importTicket', args: { key: 'SHOP-124' } });
  rememberChoice('import', choiceKey(sc), { fields: ['customfield_10072'] });
  try {
    for (const knownFields of [['customfield_10070', 'customfield_10072'], null]) {
      setMockSourceResponses({ importTicket: { ...base, knownFields } });
      assert.deepEqual(tickedFields(await previewImport(sc, { ...ACME, key: 'SHOP-124' }, d)), ['customfield_10072'], JSON.stringify(knownFields));
    }
  } finally { setMockSourceResponses(null); }
});

test('a file with no size in the ticket takes it from attachmentAccess, and is not "empty" when none is given', async () => {
  reset();
  asRepos({ importTicket: ghStand({ attachments: [ghFile('f1', 'one.png'), ghFile('f2', 'two.png')] }), attachmentAccess: { access: { f1: { ok: true, bytes: 5 }, f2: { ok: true } } } });
  try {
    const p = await previewImport(GH_SCOPE, { ...ACME, key: 'octo/Shop#1' }, covering('octo/shop'));
    assert.deepEqual(p.attachments.map((a) => [a.bytes, a.refused, a.picked]), [[5, null, true], [0, null, true]]);
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});

// ---- Add from a ticket (D17) ----
const GH_TICKET_FILES = [ghFile('a1', 'one.png', 100), ghFile('a2', 'two.png', 200), ghFile('a3', 'pad.xlsx', 10)];
const withTicket = (extra = {}) => asRepos({ importTicket: ghStand({ attachments: GH_TICKET_FILES, ...extra }) });
const newFeature = (scope, title = 'A feature') => createFeature({ ...scope, title, description: 'Body.' });
const ghDeps = { ...covering('Octo/Shop'), ...downloadsFail };
const specOf = (seq) => JSON.stringify(getFeature(seq).spec);
const addNow = async (seq, body, dd = ghDeps) => quietly(async () => {
  const r = await addFromTicket(seq, { ...ACME, key: 'Octo/Shop#2', ...body }, { by: 'po' }, dd);
  await readsSettled({ type: 'feature', id: seq });
  return r;
});

test('T5.1, T5.2: adding from another ticket keeps the link and the spec, and adds exactly one file/added turn per file', async () => {
  reset();
  withTicket();
  try {
    const f = newFeature(GH_SCOPE);
    saveExportLink(f.seq, { ...ACME, trackerProject: 'Octo/Shop', key: 'Octo/Shop#1', url: 'https://github.com/Octo/Shop/issues/1', origin: 'import' });
    const link = getExportLink(f.seq);
    const spec = specOf(f.seq);
    const before = listTurns(f.seq).length;
    const r = await addNow(f.seq, { attachments: ['a1', 'a2'] });
    assert.deepEqual([r.filesNotStored, r.alreadyOn, r.notOnTicket], [[], [], { key: 'Octo/Shop#2', attachments: [] }]);
    assert.deepEqual(getExportLink(f.seq), link, 'key and origin kept');
    assert.equal(specOf(f.seq), spec, 'spec byte-identical');
    const added = listTurns(f.seq).slice(before);
    assert.deepEqual(added.map((t) => [t.kind, t.payload.action, t.payload.name, t.payload.from]),
      [['file', 'added', 'one.png', { tracker: 'Jira', key: 'Octo/Shop#2' }], ['file', 'added', 'two.png', { tracker: 'Jira', key: 'Octo/Shop#2' }]]);
    assert.deepEqual(added.map((t) => t.payload.id), listAttachments('feature', f.seq).map((x) => x.id));
    assert.equal(fileOrigins(listTurns(f.seq)).get(added[0].payload.id).key, 'Octo/Shop#2');
    assert.equal(linkByTicket({ ...ACME, key: 'Octo/Shop#2' }), null, 'the ticket is not linked to the feature');
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});

test('T5.3: a Jira ticket works the same way; T5.4: a feature that follows no ticket still follows none', async () => {
  reset();
  const sc = scopeN(31);
  const f = newFeature(sc);
  const spec = specOf(f.seq);
  const holder = linkByTicket({ ...ACME, key: 'SHOP-124' });   // an earlier test's feature may follow it
  const r = await quietly(async () => {
    const out = await addFromTicket(f.seq, { ...ACME, key: 'shop-124', attachments: ['10041', '10042'] }, { by: 'po' }, downloadsFail);
    await readsSettled({ type: 'feature', id: f.seq });
    return out;
  });
  assert.deepEqual([r.alreadyOn, r.notOnTicket.key], [[], 'SHOP-124']);
  assert.deepEqual(turnsOf(f.seq).filter((k) => k !== 'created'), ['file', 'file']);
  assert.deepEqual(listAttachments('feature', f.seq).map((x) => [x.fetch.key, x.fetch.id]), [['SHOP-124', '10041'], ['SHOP-124', '10042']]);
  assert.equal(getExportLink(f.seq), null, 'still unlinked');
  assert.deepEqual(linkByTicket({ ...ACME, key: 'SHOP-124' }), holder, 'the ticket is followed by whom it was');
  assert.equal(specOf(f.seq), spec);
});

test('T5.5: going over the 10 files or the 100 MB is 400 and leaves no row and no turn', async () => {
  reset();
  withTicket();
  try {
    const f = newFeature(GH_SCOPE);
    for (let i = 0; i < 9; i += 1) insertAttachment({ id: mintAttachmentId(), ownerType: 'feature', ownerId: f.seq, name: `have${i}.txt`, kind: 'text', mime: 'text/plain', bytes: 10, sha256: `s${i}` });
    const turns = turnsOf(f.seq);
    await assert.rejects(addNow(f.seq, { attachments: ['a1', 'a2'] }), (e) => e.code === 'BAD_REQUEST' && e.message === 'two.png was not added: a feature takes up to 10 files.');
    assert.deepEqual([listAttachments('feature', f.seq).length, turnsOf(f.seq)], [9, turns]);
    const g = newFeature(GH_SCOPE);
    insertAttachment({ id: mintAttachmentId(), ownerType: 'feature', ownerId: g.seq, name: 'big.txt', kind: 'text', mime: 'text/plain', bytes: 100 * 1024 * 1024 - 150, sha256: 'big' });
    await assert.rejects(addNow(g.seq, { attachments: ['a1', 'a2'] }), (e) => e.code === 'BAD_REQUEST' && /two\.png was not added: the feature would be over 100 MB/.test(e.message));
    assert.equal(listAttachments('feature', g.seq).length, 1);
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});

test('T5.8 (m14): the same file added twice from one ticket is `alreadyOn` the second time: no row, no turn', async () => {
  reset();
  withTicket();
  try {
    const f = newFeature(GH_SCOPE);
    await addNow(f.seq, { attachments: ['a1'] });
    const [rows, turns] = [listAttachments('feature', f.seq).length, listTurns(f.seq).length];
    const again = await addNow(f.seq, { key: 'octo/shop#2', attachments: ['a1', 'a2'] });
    assert.deepEqual(again.alreadyOn, ['one.png']);
    assert.deepEqual([listAttachments('feature', f.seq).length, listTurns(f.seq).length], [rows + 1, turns + 1], 'only a2 was added');
    const none = await addNow(f.seq, { attachments: ['a1', 'a2'] });
    assert.deepEqual([none.alreadyOn, listAttachments('feature', f.seq).length, listTurns(f.seq).length], [['one.png', 'two.png'], rows + 1, turns + 1]);
    const p = await previewImport(GH_SCOPE, { ...ACME, key: 'Octo/Shop#2', seq: f.seq }, ghDeps);
    assert.deepEqual(p.attachments.map((a) => [a.id, a.already === true, a.picked]), [['a1', true, false], ['a2', true, false], ['a3', false, false]]);
    insertAttachment({ id: mintAttachmentId(), ownerType: 'feature', ownerId: f.seq, name: 'have.txt', kind: 'text', mime: 'text/plain', bytes: 50, sha256: 'have' });
    assert.deepEqual((await previewImport(GH_SCOPE, { ...ACME, key: 'Octo/Shop#2', seq: f.seq }, ghDeps)).feature, { count: 3, bytes: 50 }, 'a failed download counts no bytes');
    assert.equal(p.attachments[2].refused !== null, true, 'an office file is still not offered');
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});

test('Add from a ticket: ids the ticket no longer has or cannot offer are notOnTicket; a busy, archived, missing or uncovered case adds nothing', async () => {
  reset();
  withTicket();
  try {
    const f = newFeature(GH_SCOPE);
    const r = await addNow(f.seq, { attachments: ['a1', 'gone', 'a3'] });
    assert.deepEqual(r.notOnTicket.attachments.map((x) => [x.id, x.reason === null ? null : /Save it as PDF/.test(x.reason)]), [['gone', null], ['a3', true]]);
    assert.equal(listAttachments('feature', f.seq).length, 1);
    markExporting(f.seq);
    try { await assert.rejects(addNow(f.seq, { attachments: ['a2'] }), (e) => e.code === 'BUSY'); } finally { unmarkExporting(f.seq); }
    await assert.rejects(addNow(999999, { attachments: ['a2'] }), (e) => e.code === 'NOT_FOUND');
    await assert.rejects(addNow(f.seq, { key: 'other/leak#1', attachments: ['a2'] }), (e) => e.code === 'BAD_REQUEST' && e.data.notCovered === true);
    await assert.rejects(addNow(f.seq, { key: 'SHOP-1', attachments: ['a2'] }), (e) => e.code === 'BAD_REQUEST');
    assert.equal(listAttachments('feature', f.seq).length, 1);
    updateFeature(f.seq, { status: 'archived' }, { by: 'po' });
    await assert.rejects(addNow(f.seq, { attachments: ['a2'] }), (e) => e.code === 'CONFLICT');
  } finally { setMockSourceResponses(null); _resetExportCaches(); }
});
