// test/requirements-ticket-model.test.mjs — the pure model behind the Jira send form (ui/public/requirements-ticket-model.mjs):
// merging ticked Jira fields into the description, the section -> field mapping, the "Jira needs these" list, and the Send gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeFields, defaultMapping, neededFields, fieldInput, canSend, refusedInputs, connLabel,
} from '../ui/public/requirements-ticket-model.mjs';

const FIELDS = [
  { id: 'customfield_1', name: 'Acceptance', text: 'Must pass' },
  { id: 'customfield_2', name: 'Notes', text: 'See the doc' },
  { id: 'customfield_3', name: 'Risk', text: 'Low' },
];

test('mergeFields: a description of "" gets no leading blank lines', () => {
  assert.equal(mergeFields('', FIELDS, ['customfield_1']), '## Acceptance\n\nMust pass');
});

test('mergeFields: ticked fields append after the description in preview-list order, not tick order', () => {
  assert.equal(
    mergeFields('Body', FIELDS, ['customfield_3', 'customfield_1']),
    'Body\n\n## Acceptance\n\nMust pass\n\n## Risk\n\nLow',
  );
});

test('mergeFields: unticked fields are absent and nothing ticked returns the description unchanged', () => {
  const out = mergeFields('Body', FIELDS, ['customfield_2']);
  assert.ok(out.includes('## Notes') && !out.includes('Acceptance') && !out.includes('Risk'));
  assert.equal(mergeFields('Body', FIELDS, []), 'Body');
  assert.equal(mergeFields('', FIELDS, []), '');
});

test('defaultMapping: sections with no remembered entry go to Description', () => {
  const targets = [{ id: 'description' }, { id: 'customfield_9' }];
  assert.deepEqual(defaultMapping(['goal', 'risks'], undefined, targets), { goal: 'description', risks: 'description' });
  assert.deepEqual(defaultMapping([{ key: 'goal' }], { goal: 'customfield_9' }, targets), { goal: 'customfield_9' });
});

test('defaultMapping: a remembered id that is no longer a target is dropped back to Description', () => {
  const targets = [{ id: 'description' }, { id: 'customfield_9' }];
  assert.deepEqual(
    defaultMapping(['goal', 'risks'], { goal: 'customfield_9', risks: 'customfield_gone' }, targets),
    { goal: 'customfield_9', risks: 'description' },
  );
});

const REQUIRED = [
  { id: 'project', name: 'Project', kind: 'other' },
  { id: 'issuetype', name: 'Issue Type', kind: 'other' },
  { id: 'summary', name: 'Summary', kind: 'text' },
  { id: 'description', name: 'Description', kind: 'text' },
  { id: 'labels', name: 'Labels', kind: 'list' },
  { id: 'priority', name: 'Priority', kind: 'list', allowed: ['High'] },
  { id: 'customfield_5', name: 'Team', kind: 'list', allowed: ['A', 'B'] },
  { id: 'customfield_6', name: 'Estimate', kind: 'number' },
  { id: 'customfield_7', name: 'Goal', kind: 'text' },
];

test('neededFields: drops what Worca always supplies; priority stays unless one is chosen', () => {
  assert.deepEqual(neededFields(REQUIRED, {}, []).map((f) => f.id), ['priority', 'customfield_5', 'customfield_6', 'customfield_7']);
  assert.deepEqual(neededFields(REQUIRED, {}, [], { priority: 'High' }).map((f) => f.id), ['customfield_5', 'customfield_6', 'customfield_7']);
});

test('neededFields: drops ids the mapping fills and ids already filled', () => {
  const out = neededFields(REQUIRED, { goal: 'customfield_7' }, ['customfield_5']);
  assert.deepEqual(out.map((f) => f.id), ['priority', 'customfield_6']);
});

test('fieldInput: one descriptor per kind; unknown kinds fall back to text', () => {
  assert.deepEqual(fieldInput('list', ['A', 'B'], true), { type: 'select', options: ['A', 'B'], multi: true });
  assert.deepEqual(fieldInput('list', ['A']), { type: 'select', options: ['A'], multi: false });
  assert.deepEqual(fieldInput('text'), { type: 'textarea' });
  assert.deepEqual(fieldInput('number'), { type: 'number' });
  assert.deepEqual(fieldInput('date'), { type: 'date' });
  assert.deepEqual(fieldInput('datetime'), { type: 'date' });
  assert.deepEqual(fieldInput('other'), { type: 'link' });
  assert.deepEqual(fieldInput('weird'), { type: 'text' });
  assert.deepEqual(fieldInput(undefined), { type: 'text' });
});

test('canSend: every list/text/number/date field needs a value', () => {
  const needed = [{ id: 'a', kind: 'list' }, { id: 'b', kind: 'text' }, { id: 'c', kind: 'number' }, { id: 'd', kind: 'date' }];
  assert.equal(canSend({ needed, values: { a: 'x', b: 'y', c: '3', d: '2026-01-01' } }), true);
  assert.equal(canSend({ needed, values: { a: 'x', b: 'y', c: '3' } }), false);
  assert.equal(canSend({ needed, values: { a: 'x', b: '  ', c: '3', d: '2026-01-01' } }), false);
  assert.equal(canSend({ needed, values: { a: [], b: 'y', c: '3', d: '2026-01-01' } }), false);
  assert.equal(canSend({ needed: [], values: {} }), true);
});

test('canSend: a number of 0 counts as a value', () => {
  assert.equal(canSend({ needed: [{ id: 'c', kind: 'number' }], values: { c: 0 } }), true);
});

test('canSend (I4): an other or unknown kind never blocks Send', () => {
  const needed = [{ id: 'o', kind: 'other' }, { id: 'u', kind: 'mystery' }, { id: 'n' }];
  assert.equal(canSend({ needed, values: {} }), true);
});

test('refusedInputs: each refused field gets its descriptor and Jira\'s message', () => {
  const read = { required: [{ id: 'customfield_5', name: 'Team', kind: 'list', allowed: ['A', 'B'] }], targets: [] };
  const out = refusedInputs([
    { id: 'customfield_5', name: 'Team', message: 'Team is required' },
    { id: 'customfield_8', name: 'Due', message: 'Bad date', kind: 'date' },
    { id: 'customfield_9', name: 'Pick', message: 'Not allowed', kind: 'list', allowed: ['X'] },
  ], read);
  assert.deepEqual(out, [
    { id: 'customfield_5', name: 'Team', message: 'Team is required', input: { type: 'select', options: ['A', 'B'], multi: false } },
    { id: 'customfield_8', name: 'Due', message: 'Bad date', input: { type: 'date' } },
    { id: 'customfield_9', name: 'Pick', message: 'Not allowed', input: { type: 'select', options: ['X'], multi: false } },
  ]);
});

test('refusedInputs: a refusal with no kind anywhere is a text box; no read is fine', () => {
  assert.deepEqual(refusedInputs([{ id: 'z', name: 'Z', message: 'm' }], null), [{ id: 'z', name: 'Z', message: 'm', input: { type: 'text' } }]);
  assert.deepEqual(refusedInputs(undefined, null), []);
});

test('connLabel: source and profile with several sources, the profile alone otherwise', () => {
  assert.equal(connLabel('Jira', 'Acme', true), 'Jira · Acme');
  assert.equal(connLabel('Jira', 'Acme', false), 'Acme');
  assert.equal(connLabel('Jira', '', false), 'Jira');
  assert.equal(connLabel('Jira', '', true), 'Jira');
});

test('refusedInputs: a field a section is mapped to, a refusal with no id and a chosen priority get no input', () => {
  const out = refusedInputs([
    { id: 'customfield_7', name: 'Goal text', message: 'Too long' },
    { id: null, name: 'Something', message: 'Refused' },
    { id: 'priority', name: 'Priority', message: 'No' },
    { id: 'customfield_8', name: 'Other', message: 'Bad' },
  ], null, { mapped: { goal: 'customfield_7' }, priority: true });
  assert.deepEqual(out.map((x) => [x.id, x.input]), [['customfield_7', null], [null, null], ['priority', null], ['customfield_8', { type: 'text' }]]);
  assert.match(out[0].message, /Too long.*Map its sections to another field/);
});
