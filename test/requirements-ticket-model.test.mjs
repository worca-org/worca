// test/requirements-ticket-model.test.mjs — the pure model behind the Jira send form (ui/public/requirements-ticket-model.mjs):
// merging ticked Jira fields into the description, the section -> field mapping, the "Jira needs these" list, and the Send gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeFields, defaultMapping, neededFields, fieldInput, canSend, refusedInputs, connLabel,
  pseudoOf, sectionTargetOptions, changedValues, settableDefaults, ticketKeyHint,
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

const TARGETS = [{ id: 'description', name: 'Description' }, { id: 'customfield_9', name: 'Goal text', kind: 'text' }];

test('pseudoOf: comment and skip map to their pseudo ids', () => {
  assert.deepEqual(pseudoOf(['comment', 'skip']), ['@comment', '@skip']);
  assert.deepEqual(pseudoOf(['skip']), ['@skip']);
  assert.deepEqual(pseudoOf(undefined), []);
});

test('T10.1 sectionTargetOptions: Jira offers no pseudo options; GitHub update adds New comment, create does not', () => {
  assert.deepEqual(sectionTargetOptions(TARGETS, []), [
    { value: 'description', label: 'Description' }, { value: 'customfield_9', label: 'Goal text' },
  ]);
  const update = sectionTargetOptions([{ id: 'description', name: 'Description' }], ['comment', 'skip']);
  assert.deepEqual(update.map((o) => o.value), ['description', '@comment', '@skip']);
  assert.deepEqual(update.map((o) => o.label), ['Description', 'New comment', 'Not sent']);
  const create = sectionTargetOptions([{ id: 'description', name: 'Description' }], ['skip']);
  assert.deepEqual(create.map((o) => o.value), ['description', '@skip']);
});

test('sectionTargetOptions: Description comes first even when the targets omit it, and is not repeated', () => {
  assert.deepEqual(sectionTargetOptions([{ id: 'customfield_9', name: 'Goal text' }], []).map((o) => o.value), ['description', 'customfield_9']);
  assert.equal(sectionTargetOptions(TARGETS, []).filter((o) => o.value === 'description').length, 1);
});

const SETTABLE = [
  { id: 'gh-labels', name: 'Labels', kind: 'list', multi: true, allowed: [], current: ['bug', 'ui'] },
  { id: 'gh-milestone', name: 'Milestone', kind: 'list', allowed: [], current: '3' },
  { id: 'gh-type', name: 'Type', kind: 'list', allowed: [] },
];

test('T10.2 changedValues: a multi value in another order is unchanged; unchanged values are dropped', () => {
  assert.deepEqual(changedValues(SETTABLE, { 'gh-labels': ['ui', 'bug'], 'gh-milestone': '3', 'gh-type': '' }), {});
  assert.deepEqual(changedValues(SETTABLE, { 'gh-labels': ['ui'], 'gh-milestone': '4' }), { 'gh-labels': ['ui'], 'gh-milestone': '4' });
});

test('T10.4 changedValues: an emptied field with a current value clears; one with none is left out', () => {
  assert.deepEqual(changedValues(SETTABLE, { 'gh-milestone': '', 'gh-labels': [], 'gh-type': '' }), { 'gh-milestone': null, 'gh-labels': [] });
  assert.deepEqual(changedValues(SETTABLE, { 'gh-type': 'Bug' }), { 'gh-type': 'Bug' });
  assert.deepEqual(changedValues(undefined, {}), {});
});

test('T10.5 settableDefaults: update fills only fields without current from the remembered; create fills every field', () => {
  const remembered = { 'gh-labels': ['x'], 'gh-milestone': '9', 'gh-type': 'Bug' };
  assert.deepEqual(settableDefaults(SETTABLE, remembered, 'existing'), { 'gh-labels': ['bug', 'ui'], 'gh-milestone': '3', 'gh-type': 'Bug' });
  assert.deepEqual(settableDefaults(SETTABLE, remembered, 'new'), { 'gh-labels': ['x'], 'gh-milestone': '9', 'gh-type': 'Bug' });
  assert.deepEqual(settableDefaults(SETTABLE, undefined, 'new'), { 'gh-labels': [], 'gh-milestone': '', 'gh-type': '' });
});

const GH = { keyPattern: '^[^\\s/#]+/[^\\s/#]+#\\d+$', keyFlags: '', keyExample: 'Owner/Repo#12', upperCase: false };
const JIRA = { keyPattern: '^[A-Z][A-Z0-9_]*-\\d+$', keyFlags: 'i', keyExample: 'SHOP-124', upperCase: true };

test('T10.3 ticketKeyHint: both key formats, bare or pasted as a link', () => {
  assert.equal(ticketKeyHint(JIRA, ' shop-124 '), 'SHOP-124');
  assert.equal(ticketKeyHint(JIRA, 'https://acme.atlassian.net/browse/shop-124?x=1'), 'SHOP-124');
  assert.equal(ticketKeyHint(JIRA, 'https://acme.atlassian.net/board?selectedIssue=SHOP-5'), 'SHOP-5');
  assert.equal(ticketKeyHint(JIRA, 'login bug'), null);
  assert.equal(ticketKeyHint(JIRA, 'Octo/Shop#12'), null);
  assert.equal(ticketKeyHint(GH, 'Octo/Shop#12'), 'Octo/Shop#12');
  assert.equal(ticketKeyHint(GH, 'https://github.com/Octo/Shop/issues/12'), 'Octo/Shop#12');
  assert.equal(ticketKeyHint(GH, 'https://github.com/Octo/Shop/pull/7#issuecomment-1'), 'Octo/Shop#7');
  assert.equal(ticketKeyHint(GH, 'SHOP-124'), null);
  assert.equal(ticketKeyHint(GH, '#12'), null);
  assert.equal(ticketKeyHint(GH, ''), null);
  assert.equal(ticketKeyHint(undefined, 'SHOP-124'), 'SHOP-124');
});

test('T10.17 (M4.1) defaultMapping: a remembered pseudo id survives only when it is offered', () => {
  assert.deepEqual(defaultMapping(['goal'], { goal: '@comment' }, [], ['@comment', '@skip']), { goal: '@comment' });
  assert.deepEqual(defaultMapping(['goal'], { goal: '@comment' }, []), { goal: 'description' });
  assert.deepEqual(defaultMapping(['goal'], { goal: '@comment' }, [], ['@skip']), { goal: 'description' });
});

test('T10.18 (m8) refusedInputs: a refused id that has a picker gets no input and keeps its message', () => {
  const read = { required: [], targets: [], settable: [{ id: 'gh-labels', name: 'Labels', kind: 'list', multi: true, allowed: [] }] };
  const out = refusedInputs([{ id: 'gh-labels', name: 'Labels', message: 'Label "x" does not exist' }, { id: 'other', name: 'O', message: 'm' }], read);
  assert.deepEqual(out[0], { id: 'gh-labels', name: 'Labels', message: 'Label "x" does not exist', input: null });
  assert.deepEqual(out[1].input, { type: 'text' });
});
