// test/plugin-shim-mock-jira-ops.test.mjs — the mock source's canned answers for the Jira field ops (plan §3.2): linkKey,
// exportFields (both shapes), attachmentAccess, importTicket's fields and the fingerprint rule over createTicket/updateTicket.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MOCK_DEFAULTS, resetMockTickets } from '../src/core/plugin-shim-mock.mjs';

const sha = (s) => createHash('sha256').update(s).digest('hex');
beforeEach(() => resetMockTickets());

test('linkKey reads a mock browse URL and answers null for anything else', () => {
  assert.deepEqual(MOCK_DEFAULTS.linkKey({ url: 'https://mock.test/browse/SHOP-12' }), { key: 'SHOP-12' });
  assert.equal(MOCK_DEFAULTS.linkKey({ url: 'https://example.com/browse/SHOP-12' }), null);
  assert.equal(MOCK_DEFAULTS.linkKey({ url: 'not a url' }), null);
  assert.equal(MOCK_DEFAULTS.linkKey({}), null);
});

test('exportFields({key}) answers the targets with their names, and {gone:true} for an unknown key', () => {
  const r = MOCK_DEFAULTS.exportFields({ key: 'SHOP-123' });
  assert.ok(r.targets.length >= 2);
  for (const t of r.targets) assert.deepEqual(Object.keys(t).sort(), ['id', 'kind', 'name']);
  assert.ok(r.targets.some((t) => t.kind === 'line') && r.targets.some((t) => t.kind === 'text'));
  for (const t of r.targets) assert.equal(r.names[t.id], t.name);
  assert.equal(r.projectKey, 'SHOP');
  assert.equal(typeof r.issueType, 'string');
  assert.deepEqual(MOCK_DEFAULTS.exportFields({ key: 'SHOP-999' }), { gone: true });
});

test('exportFields({project, issueType}) answers targets, required fields of each kind and the project URL', () => {
  const r = MOCK_DEFAULTS.exportFields({ project: 'SHOP', issueType: '10001' });
  assert.ok(r.targets.length >= 2);
  assert.equal(r.projectUrl, 'https://mock.test/browse/SHOP');
  const list = r.required.find((f) => f.kind === 'list');
  assert.ok(list && list.allowed.length >= 2 && list.allowed.every((a) => a.value && a.label));
  const text = r.required.find((f) => f.kind === 'text');
  assert.ok(text && typeof text.default === 'string' && text.default);
  assert.ok(r.required.some((f) => f.kind === 'other'));
  for (const f of r.required) assert.equal(r.names[f.id], f.name);
});

test('exportFields refuses anything but exactly one of key or project+issueType with a plugin error', () => {
  for (const args of [{}, { key: 'SHOP-1', project: 'SHOP', issueType: '1' }, { project: 'SHOP' }, { issueType: '1' }]) {
    assert.throws(() => MOCK_DEFAULTS.exportFields(args), (e) => e.kind === 'plugin', JSON.stringify(args));
  }
});

test('attachmentAccess answers ok for all but one forbidden attachment', () => {
  const ids = ['10041', '10042', '10043', '10044', '10045'];
  const { access } = MOCK_DEFAULTS.attachmentAccess({ key: 'SHOP-123', ids });
  assert.deepEqual(Object.keys(access).sort(), ids);
  const bad = ids.filter((id) => !access[id].ok);
  assert.equal(bad.length, 1);
  assert.deepEqual(access[bad[0]], { ok: false, reason: 'forbidden' });
  for (const id of ids.filter((i) => i !== bad[0])) assert.deepEqual(access[id], { ok: true });
});

test('importTicket gains fields, fieldsMore and knownFields and keeps its old shape', () => {
  const r = MOCK_DEFAULTS.importTicket({ key: 'SHOP-123' });
  assert.ok(r.fields.length >= 1);
  for (const f of r.fields) {
    assert.equal(typeof f.id, 'string'); assert.equal(typeof f.name, 'string');
    assert.equal(typeof f.text, 'string'); assert.equal(typeof f.cut, 'boolean');
  }
  assert.equal(typeof r.fieldsMore, 'number');
  assert.ok(r.knownFields.includes(r.fields[0].id));
  for (const k of ['key', 'url', 'title', 'description', 'criteria', 'comments', 'commentsTotal', 'restrictedComments', 'attachments', 'meta', 'fingerprint']) {
    assert.ok(k in r, k);
  }
  assert.deepEqual(MOCK_DEFAULTS.importTicket({ key: 'SHOP-999' }), { gone: true });
});

test('the fingerprint is sha256(description) for the legacy shape and for a description-only target', () => {
  const legacy = MOCK_DEFAULTS.createTicket({ ticket: { project: 'SHOP', description: 'Hello' } });
  assert.equal(legacy.fingerprint, sha('Hello'));
  const only = MOCK_DEFAULTS.createTicket({ ticket: { project: 'SHOP', description: 'Hello', fields: [{ id: 'description', kind: 'text', text: 'Hello' }] } });
  assert.equal(only.fingerprint, sha('Hello'));
  const upd = MOCK_DEFAULTS.updateTicket({ key: legacy.key, ticket: { description: 'Bye' } });
  assert.equal(upd.fingerprint, sha('Bye'));
  assert.equal(MOCK_DEFAULTS.ticketState({ key: legacy.key }).fingerprint, sha('Bye'));
});

test('a multi-field target hashes id, normalised value per id in sorted order, whatever the order sent', () => {
  const a = { id: 'customfield_10070', kind: 'text', text: 'Criteria  \r\nline' };
  const b = { id: 'description', kind: 'text', text: 'Body' };
  const want = sha('customfield_10070\nCriteria\nline\ndescription\nBody\n');
  const one = MOCK_DEFAULTS.createTicket({ ticket: { project: 'SHOP', description: 'Body', fields: [b, a] } });
  const two = MOCK_DEFAULTS.updateTicket({ key: one.key, ticket: { description: 'Body', fields: [a, b] } });
  assert.equal(one.fingerprint, want);
  assert.equal(two.fingerprint, want);
  assert.equal(MOCK_DEFAULTS.ticketState({ key: one.key }).fingerprint, want);
  assert.notEqual(want, sha('Body'));
});
