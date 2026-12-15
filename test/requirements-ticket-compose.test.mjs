// test/requirements-ticket-compose.test.mjs — the pseudo section targets '@comment' / '@skip', the update comment, and a
// ticket without the fixed label. Pure: no store, no tracker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptySpec } from '../src/core/requirements/spec.mjs';
import { specSections, composeFields, renderUpdateComment, renderExportComment, buildTicket } from '../src/core/requirements/ticket.mjs';

const SPEC = { ...emptySpec(), goal: { text: 'Customers cancel an order.', measure: '' }, actors: ['Customer'], flow: ['Open the order.'],
  rules: ['Refund the way it was paid.'], edgeCases: ['Parcel picked up meanwhile.'] };
const TARGETS = [{ id: 'description', name: 'Description', kind: 'text' }];
const FOOTER = 'From Worca FEAT-9 · exported 26 Oct 2026';
const sections = () => specSections(SPEC);
const compose = (mapping, extra = {}) => composeFields({ sections: sections(), mapping, targets: TARGETS, footer: FOOTER, pseudo: ['@comment', '@skip'], ...extra });

test('composeFields: @skip sections are left out, @comment sections are collected in spec order, the footer stays last', () => {
  const r = compose({ goal: '@comment', edge_cases: '@skip', main_flow: '@comment' });
  const text = r.fields[0].text;
  assert.equal(r.commentSections, '## Goal\n\nCustomers cancel an order.\n\n## Main flow\n\n1. Open the order.');
  assert.ok(!text.includes('## Edge cases') && !text.includes('Parcel picked up'));
  assert.ok(!text.includes('## Goal') && !text.includes('## Main flow'));
  assert.ok(text.includes('## Actors') && text.includes('## Business rules'));
  assert.ok(text.endsWith(`\n\n${FOOTER}\n`));
});

test('composeFields: no @comment section gives commentSections null', () => {
  assert.equal(compose({ edge_cases: '@skip' }).commentSections, null);
  assert.equal(compose({}).commentSections, null);
});

test('composeFields: a pseudo id that is not listed in pseudo is a stale plan (409)', () => {
  for (const id of ['@comment', '@skip']) {
    assert.throws(() => compose({ goal: id }, { pseudo: [] }), (e) => e.code === 'CONFLICT' && e.data.stale === true);
  }
  assert.throws(() => compose({ goal: '@comment' }, { pseudo: ['@skip'] }), (e) => e.code === 'CONFLICT');
  assert.doesNotThrow(() => compose({ goal: '@skip' }, { pseudo: ['@skip'] }));
});

const F = { id: 'FEAT-9' };
const CHANGES = [{ kind: 'criterion', change: 'added', id: 'R-1', after: 'Cancel' }];

test('renderUpdateComment: null with nothing, the From line with only sections, the combined text with changes', () => {
  assert.equal(renderUpdateComment(F, {}), null);
  assert.equal(renderUpdateComment(F, { commentSections: null, changes: [], since: '1 Oct' }), null);
  assert.equal(renderUpdateComment(F, { commentSections: '## Goal\n\nx' }), '## Goal\n\nx\n\nFrom Worca FEAT-9');
  const opts = { since: '1 Oct 2026', after: 'import', reason: 'Estimates tomorrow.' };
  assert.equal(renderUpdateComment(F, { commentSections: '## Goal\n\nx', changes: CHANGES, ...opts }),
    `## Goal\n\nx\n\n${renderExportComment(F, CHANGES, opts)}`);
  assert.equal(renderUpdateComment(F, { changes: CHANGES, since: '1 Oct 2026' }), renderExportComment(F, CHANGES, { since: '1 Oct 2026' }));
});

const TICKET = { project: 'P', issueType: 'Task', exportedOn: '26 Oct 2026' };

test('buildTicket: the fixed label by default, none with fixedLabel:false, and the title is overridable', () => {
  const f = { id: 'FEAT-9', title: 'Cancel orders', spec: SPEC };
  assert.deepEqual(buildTicket(f, { ...TICKET, labels: ['a'] }).labels, ['a', 'worca-FEAT-9']);
  assert.deepEqual(buildTicket(f, { ...TICKET, labels: ['a'], fixedLabel: false }).labels, []);
  assert.equal(buildTicket(f, TICKET).title, 'Cancel orders');
  assert.equal(buildTicket(f, { ...TICKET, title: 'Other' }).title, 'Other');
});
