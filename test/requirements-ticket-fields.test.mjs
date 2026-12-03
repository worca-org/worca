// test/requirements-ticket-fields.test.mjs — the export-field reader and the server-side copies of the "Jira needs these"
// rules: reading never throws (I4), neededFields drops what Worca supplies, validateExtra refuses a stale field set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readExportFields, neededFields, validateExtra } from '../src/core/requirements/ticket-fields.mjs';

const conn = { plugin: 'jira', sourceId: 'jira', profile: 'a' };
const withCall = (fn) => ({ callSource: async (o) => fn(o) });
const unimplemented = () => Object.assign(new Error('no such op'), { kind: 'unimplemented' });
const FAILED = { targets: [], required: [], fields: [], names: {}, readFailed: true, gone: false };

test('readExportFields: an existing issue asks by key, a new one by project and issue type', async () => {
  const seen = [];
  const d = withCall((o) => { seen.push(o); return { targets: [], required: [], names: [] }; });
  await readExportFields(d, conn, { key: 'ABC-1' });
  await readExportFields(d, conn, { project: 'ABC', issueType: 'Bug' });
  assert.deepEqual(seen.map((o) => [o.op, o.args, o.profile]),
    [['exportFields', { key: 'ABC-1' }, 'a'], ['exportFields', { project: 'ABC', issueType: 'Bug' }, 'a']]);
});

test('readExportFields: success passes targets, required, names and projectUrl through', async () => {
  const answer = { targets: [{ id: 'customfield_1', name: 'Team', kind: 'list' }], required: [{ id: 'customfield_2', kind: 'text' }],
    fields: [{ id: 'customfield_3', kind: 'number' }], names: { customfield_1: 'Team' }, projectUrl: 'https://acme.example/projects/ABC' };
  const r = await readExportFields(withCall(() => answer), conn, { key: 'ABC-1' });
  assert.deepEqual(r, { ...answer, settable: [], readFailed: false, gone: false });
});

test('readExportFields: projectUrl is left out when the connector has none', async () => {
  const r = await readExportFields(withCall(() => ({ targets: [], required: [], names: [] })), conn, { key: 'ABC-1' });
  assert.equal('projectUrl' in r, false);
});

test('readExportFields: a throw, unimplemented or an empty answer is readFailed, never a throw; gone is told apart (M4)', async () => {
  for (const fn of [() => { throw new Error('boom'); }, () => { throw unimplemented(); }, () => null]) {
    assert.deepEqual(await readExportFields(withCall(fn), conn, { key: 'ABC-1' }), FAILED);
  }
  assert.deepEqual(await readExportFields(withCall(() => ({ gone: true })), conn, { key: 'ABC-1' }), { ...FAILED, gone: true });
});

test('validateExtra: the screen\'s other fields count, a target or required one of the same id wins; a cut list is not checked', () => {
  const others = [{ id: 'components', kind: 'list', allowed: [{ value: '1' }] }, { id: 'points', kind: 'number' }, { id: 'long', kind: 'list', allowed: [], allowedCut: true }];
  assert.deepEqual(validateExtra({ components: '1', points: 3, long: 'anything' }, [], [], others), { ok: true });
  assert.deepEqual(validateExtra({ components: '2', points: '3', nope: 'x' }, [], [], others), { ok: false, stale: true, ids: ['components', 'points', 'nope'] });
  assert.deepEqual(validateExtra({ components: 'A' }, [{ id: 'components', kind: 'list', allowed: [{ value: 'A' }] }], [], others), { ok: true });
});

const REQ = [
  { id: 'project', kind: 'other' }, { id: 'issuetype', kind: 'other' }, { id: 'summary', kind: 'text' },
  { id: 'description', kind: 'text' }, { id: 'labels', kind: 'other' }, { id: 'priority', kind: 'list', allowed: [{ value: 'High' }] },
  { id: 'customfield_1', kind: 'list', allowed: [{ value: 'A' }] }, { id: 'customfield_2', kind: 'number' },
  { id: 'customfield_3', kind: 'text' }];

test('neededFields: drops what Worca always supplies, keeps kind on the rest', () => {
  const r = neededFields(REQ, {}, []);
  assert.deepEqual(r.map((f) => f.id), ['priority', 'customfield_1', 'customfield_2', 'customfield_3']);
  assert.equal(r.find((f) => f.id === 'customfield_2').kind, 'number');
});

test('neededFields: priority is dropped only when one is chosen', () => {
  const ids = (r) => r.map((f) => f.id);
  assert.ok(ids(neededFields(REQ, {}, [])).includes('priority'));
  assert.ok(!ids(neededFields(REQ, {}, ['priority'])).includes('priority'));
});

test('neededFields: mapping values and filledIds are respected', () => {
  const r = neededFields(REQ, { goal: 'customfield_1', rules: 'customfield_3' }, ['customfield_2']);
  assert.deepEqual(r.map((f) => f.id), ['priority']);
});

const TARGETS = [{ id: 'customfield_1', kind: 'list', allowed: [{ value: 'A' }, { value: 'B' }] }, { id: 'customfield_4', kind: 'other' }];
const REQUIRED = [{ id: 'customfield_2', kind: 'number' }, { id: 'customfield_3', kind: 'text' }];

test('validateExtra: known ids with fitting values pass', () => {
  assert.deepEqual(validateExtra({ customfield_1: 'A', customfield_4: 'anything', customfield_2: 3, customfield_3: 'x' }, REQUIRED, TARGETS), { ok: true });
  assert.deepEqual(validateExtra({}, REQUIRED, TARGETS), { ok: true });
});

test('validateExtra: an id not in the read fields is stale', () => {
  assert.deepEqual(validateExtra({ customfield_9: 'x', customfield_3: 'y' }, REQUIRED, TARGETS), { ok: false, stale: true, ids: ['customfield_9'] });
});

test('validateExtra: a list value outside allowed is stale (allowed compared by value)', () => {
  assert.deepEqual(validateExtra({ customfield_1: 'Z' }, REQUIRED, TARGETS), { ok: false, stale: true, ids: ['customfield_1'] });
});

test('validateExtra: a number that is not a finite number is stale', () => {
  for (const bad of ['3', NaN, Infinity, null]) {
    assert.deepEqual(validateExtra({ customfield_2: bad }, REQUIRED, TARGETS), { ok: false, stale: true, ids: ['customfield_2'] });
  }
});

test('validateExtra: every stale id is reported', () => {
  const r = validateExtra({ customfield_1: 'Z', customfield_2: 'x', nope: 1 }, REQUIRED, TARGETS);
  assert.deepEqual(r, { ok: false, stale: true, ids: ['customfield_1', 'customfield_2', 'nope'] });
});
