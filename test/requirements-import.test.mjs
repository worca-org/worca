// test/requirements-import.test.mjs — the import service (plans/requirements-a61-design.md D2–D9, D12, D16) in mock mode: the real callSource
// with the shim's canned answers, jira-source linked with two connections. No tracker, no model, nothing written by a preview.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { linkPlugin } from '../src/core/plugin-store.mjs';
import { createProfile, writePluginConfig } from '../src/core/plugin-config.mjs';
import { callSource, setMockSourceResponses, PluginOpError } from '../src/core/plugin-shim.mjs';
import { createFeature, saveExportLink, listFeatures, getFeature, listTurns, linkByTicket, getJiraChoice } from '../src/core/requirements/store.mjs';
import { rememberChoice } from '../src/core/requirements/ticket-choices.mjs';
import { LIMITS } from '../src/core/requirements/spec.mjs';
import { claimTicket, releaseTicket } from '../src/core/requirements/starting.mjs';
import { saveSetup, _resetExportCaches } from '../src/core/requirements/export.mjs';
import { IMPORT_TIMEOUT_MS, importView, importOptions, searchTickets, previewImport, prepareImport, createImported, linkTicket, addFromTicket } from '../src/core/requirements/import.mjs';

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
