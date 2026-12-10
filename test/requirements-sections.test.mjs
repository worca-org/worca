// test/requirements-sections.test.mjs — the spec's sections as a ticket offers them and how they compose into the ticket's
// fields (plans/…-import-export-to-jira D8, D9). Pure: no store, no tracker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptySpec } from '../src/core/requirements/spec.mjs';
import { specSections, composeFields } from '../src/core/requirements/ticket.mjs';

const SPEC = { ...emptySpec(), goal: { text: 'Customers cancel an order.', measure: 'fewer calls' }, actors: ['Customer', 'Support agent'],
  flow: ['Open the order.', 'Choose Cancel.'], rules: ['Refund the way it was paid.'], edgeCases: ['Parcel picked up meanwhile.'], outOfScope: ['Returns.'],
  criteria: [{ id: 'R-po-1', text: 'Cancel while unpaid' }, { id: 'R-po-2', text: 'Refund in 3 days', source: 'refunds.pdf' }],
  assumptions: [{ id: 'A-1', text: 'Full refund', status: 'confirmed' }, { id: 'A-2', text: 'Open one', status: 'open' }], openQuestions: ['Q?'] };
const FILES = ['a.pdf', 'b.md'];
const KEYS = ['goal', 'actors', 'main_flow', 'business_rules', 'edge_cases', 'out_of_scope', 'acceptance_criteria', 'assumptions', 'files'];
const LEAD = 'Exported before Ready: Estimates tomorrow.';
const FOOTER = 'From Worca FEAT-9 · exported 26 Oct 2026';
const TARGETS = [{ id: 'description', name: 'Description', kind: 'text' }, { id: 'customfield_1', name: 'Acceptance Criteria', kind: 'text' },
  { id: 'customfield_2', name: 'Notes', kind: 'text' }, { id: 'customfield_3', name: 'Summary line', kind: 'line' }];
const sections = () => specSections(SPEC, { mentionedFiles: FILES });
const compose = (mapping, extra = {}) => composeFields({ sections: sections(), mapping, targets: TARGETS, lead: LEAD, footer: FOOTER, ...extra });
const byId = (r, id) => r.fields.find((f) => f.id === id);

// The description with no mapping, byte for byte (the golden in requirements-export.test.mjs).
const GOLDEN_DESCRIPTION = 'Exported before Ready: Estimates tomorrow.\n\n## Goal\n\nCustomers cancel an order.\n\nMeasure: fewer calls\n\n## Actors\n\n'
  + 'Customer · Support agent\n\n## Main flow\n\n1. Open the order.\n2. Choose Cancel.\n\n## Business rules\n\n- Refund the way it was paid.\n\n'
  + '## Edge cases\n\n- Parcel picked up meanwhile.\n\n## Out of scope\n\n- Returns.\n\n## Acceptance criteria\n\n- R-po-1 Cancel while unpaid\n'
  + '- R-po-2 Refund in 3 days (from refunds.pdf)\n\n## Confirmed assumptions\n\n- A-1 Full refund\n\n## Files the spec mentions\n\n- a.pdf\n- b.md\n\n'
  + 'From Worca FEAT-9 · exported 26 Oct 2026\n';

test('specSections: the non-empty sections in the ticket order, with their headings', () => {
  const s = sections();
  assert.deepEqual(s.map((x) => x.key), KEYS);
  assert.deepEqual(s.map((x) => x.heading), ['Goal', 'Actors', 'Main flow', 'Business rules', 'Edge cases', 'Out of scope', 'Acceptance criteria',
    'Confirmed assumptions', 'Files the spec mentions']);
  assert.equal(s[0].text, 'Customers cancel an order.\n\nMeasure: fewer calls');
  assert.equal(s[1].text, 'Customer · Support agent');
  assert.equal(s[2].text, '1. Open the order.\n2. Choose Cancel.');
  assert.equal(s[6].text, '- R-po-1 Cancel while unpaid\n- R-po-2 Refund in 3 days (from refunds.pdf)');
  assert.equal(s[7].text, '- A-1 Full refund');
});

test('specSections: empty sections are not offered; the own ticket key drops its own source', () => {
  assert.deepEqual(specSections(emptySpec()), []);
  assert.deepEqual(specSections({ ...emptySpec(), actors: ['Customer'] }, { mentionedFiles: [] }).map((x) => x.key), ['actors']);
  const own = specSections({ ...emptySpec(), criteria: [{ id: 'R-po-1', text: 'Cancel.', source: 'SHOP-1' }] }, { ownKey: 'SHOP-1' });
  assert.equal(own[0].text, '- R-po-1 Cancel.');
});

test('composeFields with no mapping: one description field, the golden text', () => {
  const r = compose({});
  assert.deepEqual(r.fields, [{ id: 'description', name: 'Description', kind: 'text', text: GOLDEN_DESCRIPTION }]);
});

test('composeFields: sections mapped to one field merge in spec order under their headings; the rest stay in the description', () => {
  const r = compose({ edge_cases: 'customfield_2', main_flow: 'customfield_2', acceptance_criteria: 'customfield_1' });
  assert.equal(byId(r, 'customfield_2').text, '## Main flow\n\n1. Open the order.\n2. Choose Cancel.\n\n## Edge cases\n\n- Parcel picked up meanwhile.');
  assert.equal(byId(r, 'customfield_1').text, '## Acceptance criteria\n\n- R-po-1 Cancel while unpaid\n- R-po-2 Refund in 3 days (from refunds.pdf)');
  const d = byId(r, 'description').text;
  assert.match(d, /## Goal[\s\S]*## Actors[\s\S]*## Business rules[\s\S]*## Out of scope[\s\S]*## Confirmed assumptions/);
  assert.doesNotMatch(d, /## Main flow|## Edge cases|## Acceptance criteria/);
  assert.deepEqual(r.fields.map((f) => f.id), ['description', 'customfield_1', 'customfield_2'], 'description first, then the targets in their order');
});

test('composeFields: a line target gets its sections on one line joined with " · ", no headings', () => {
  const r = compose({ actors: 'customfield_3', out_of_scope: 'customfield_3' });
  assert.deepEqual(byId(r, 'customfield_3'), { id: 'customfield_3', name: 'Summary line', kind: 'line', text: 'Customer · Support agent · Returns.' });
  const multi = compose({ main_flow: 'customfield_3', goal: 'customfield_3', business_rules: 'customfield_3' });
  assert.equal(byId(multi, 'customfield_3').text,
    'Customers cancel an order. · Measure: fewer calls · Open the order. · Choose Cancel. · Refund the way it was paid.', 'lists and paragraphs are flattened, markers dropped');
});

test('composeFields: the lead and the footer stay in the description even when every section is mapped elsewhere', () => {
  const mapping = Object.fromEntries(KEYS.map((k) => [k, 'customfield_2']));
  const r = compose(mapping);
  assert.equal(byId(r, 'description').text, `${LEAD}\n\n${FOOTER}\n`);
  assert.match(byId(r, 'customfield_2').text, /^## Goal\n\n/);
  const bare = composeFields({ sections: sections(), mapping, targets: TARGETS, lead: null, footer: FOOTER });
  assert.equal(byId(bare, 'description').text, `${FOOTER}\n`);
});

test('composeFields: a section mapped to the description itself is the same as unmapped', () => {
  assert.deepEqual(compose({ goal: 'description' }).fields, compose({}).fields);
});

test('composeFields: a mapping to an id that is not a target is a stale conflict', () => {
  assert.throws(() => compose({ goal: 'customfield_99' }), (e) => e.code === 'CONFLICT' && e.data.stale === true);
  assert.throws(() => compose({ goal: 'summary' }), (e) => e.data.stale === true, 'the summary is never a target');
});
