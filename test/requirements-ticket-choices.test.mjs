// test/requirements-ticket-choices.test.mjs — the export helpers a repository-scoped tracker (GitHub) needs: remembered values pruned
// against what was just read, one place that builds the choice key, and the field index and extra check that know `settable`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pruneValues, choiceProject, choiceKeyFor } from '../src/core/requirements/ticket-choices.mjs';
import { fieldIndex, validateExtra, readExportFields } from '../src/core/requirements/ticket-fields.mjs';

const opt = (...v) => v.map((value) => ({ value, label: value }));
const settable = [
  { id: 'gh-labels', name: 'Labels', kind: 'list', multi: true, allowed: opt('bug', 'docs') },
  { id: 'gh-milestone', name: 'Milestone', kind: 'list', allowed: opt('1', '2') },
  { id: 'gh-assignees', name: 'Assignees', kind: 'list', multi: true, allowed: opt('ann'), allowedCut: true },
];

test('pruneValues: a multi keeps only allowed elements, a single outside allowed goes, an emptied entry goes', () => {
  const r = pruneValues({ 'gh-labels': ['bug', 'gone'], 'gh-milestone': '9' }, settable);
  assert.deepEqual(r, { values: { 'gh-labels': ['bug'] }, dropped: true });
  assert.deepEqual(pruneValues({ 'gh-labels': ['gone'] }, settable), { values: {}, dropped: true });
});

test('pruneValues: allowedCut ids and ids not in settable are kept as they are; nothing changed is not dropped', () => {
  const values = { 'gh-assignees': ['zed'], other: 'x', 'gh-milestone': '2' };
  assert.deepEqual(pruneValues(values, settable), { values, dropped: false });
});

test('choiceProject lower-cases only for repository-scoped rules', () => {
  assert.equal(choiceProject({ repoScoped: true }, 'Octo/Shop'), 'octo/shop');
  assert.equal(choiceProject({ repoScoped: false }, 'ABC'), 'ABC');
});

test('choiceKeyFor: a new ticket of a repository-scoped tracker has no issue type; an existing one is unchanged', () => {
  const at = { scope: { scopeType: 'feature', scopeKey: '7' }, conn: { plugin: 'github', sourceId: 'gh', profile: null }, project: 'Octo/Shop', issueType: 'Bug' };
  const gh = { repoScoped: true };
  assert.deepEqual(choiceKeyFor('new', at, gh), { scopeType: 'feature', scopeKey: '7', plugin: 'github', sourceId: 'gh', profile: null,
    trackerProject: 'octo/shop', issueType: '' });
  assert.equal(choiceKeyFor('existing', at, gh).issueType, undefined);
  assert.equal(choiceKeyFor('new', at, { repoScoped: false }).issueType, 'Bug');
  assert.equal(choiceKeyFor('new', at, { repoScoped: false }).trackerProject, 'Octo/Shop');
});

test('fieldIndex merges fields, targets, required and settable by id', () => {
  const idx = fieldIndex({ fields: [{ id: 'f' }], targets: [{ id: 't' }], required: [{ id: 'r' }], settable });
  assert.deepEqual([...idx.keys()].sort(), ['f', 'gh-assignees', 'gh-labels', 'gh-milestone', 'r', 't']);
  const labels = idx.get('gh-labels');
  assert.equal(labels.kind, 'list');
  assert.equal(labels.multi, true);
  assert.deepEqual(labels.allowed, opt('bug', 'docs'));
});

test('validateExtra: a settable value is checked, and one equal to a current value is valid', () => {
  const field = { id: 'gh-milestone', kind: 'list', allowed: opt('1'), current: ['3'] };
  assert.deepEqual(validateExtra({ 'gh-milestone': '3' }, [], [], [field]), { ok: true });
  assert.deepEqual(validateExtra({ 'gh-milestone': '4' }, [], [], [field]), { ok: false, stale: true, ids: ['gh-milestone'] });
  assert.deepEqual(validateExtra({ 'gh-milestone': '3' }, [], [], [{ ...field, current: '3' }]), { ok: true });
});

test('readExportFields: passes a 60 s timeout, returns settable (malformed dropped) and key', async () => {
  const seen = [];
  const d = { callSource: async (o) => { seen.push(o); return { targets: [], required: [], names: {}, key: 'o/r#1',
    settable: [settable[0], null, { name: 'no id' }, 'x'] }; } };
  const r = await readExportFields(d, { plugin: 'github', sourceId: 'gh' }, { key: 'o/r#1' });
  assert.equal(seen[0].timeoutMs, 60_000);
  assert.deepEqual(r.settable, [settable[0]]);
  assert.equal(r.key, 'o/r#1');
  await readExportFields({ ...d, fieldsTimeoutMs: 5 }, { plugin: 'github', sourceId: 'gh' }, { key: 'o/r#1' });
  assert.equal(seen[1].timeoutMs, 5);
  const none = await readExportFields({ callSource: async () => ({}) }, { plugin: 'jira', sourceId: 'j' }, { key: 'A-1' });
  assert.deepEqual(none.settable, []);
  assert.equal('key' in none, false);
});
