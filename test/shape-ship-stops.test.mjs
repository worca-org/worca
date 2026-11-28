// test/shape-ship-stops.test.mjs — run 10 (D7, R-ux-6): the Ship rows of the shared stop description (marks open, notes
// open, ready), in the description only: the Ship card draws them in a later run. The modules are imported inside each
// test, so each behaviour fails on its own until it exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const load = () => import('../src/shared/shape/ship-stops.mjs');
const words = () => import('../src/shared/shape/stop-description.mjs');
const WORDINGS = [['technical', false], ['plain', true]];

/** The Ship row for `counts`, through the shared registry, in both wordings (which must read the same). */
async function row(counts) {
  const [{ shipStop }, { describeStop }] = await Promise.all([load(), words()]);
  const [technical, plain] = WORDINGS.map(([, p]) => describeStop(shipStop(counts), { plain: p }));
  assert.deepEqual(plain, technical, 'a Ship row carries no run number or id: one wording');
  return technical;
}

test('shipStop: the Ship step as a stop-shaped input, with the one create option', async () => {
  const { shipStop } = await load();
  assert.deepEqual(shipStop({ marks: 2, notes: 1, prs: 3 }), { reason: 'ship', marks: 2, notes: 1, prs: 3, options: [{ value: 'create' }] });
});

test('shipStop: a bad count is 0 and fewer than one PR is one', async () => {
  const { shipStop } = await load();
  for (const bad of [-1, 1.5, '2', null, undefined, Number.NaN]) {
    const s = shipStop({ marks: bad, notes: bad, prs: 3 });
    assert.deepEqual([s.marks, s.notes], [0, 0], String(bad));
  }
  for (const prs of [0, -2, undefined]) assert.equal(shipStop({ prs }).prs, 1, String(prs));
  assert.deepEqual(shipStop(), { reason: 'ship', marks: 0, notes: 0, prs: 1, options: [{ value: 'create' }] });
});

test('R-ux-6, D7 Ship with 2 marks and 1 note open: the title, the off Create PRs and its reason, no Then', async () => {
  assert.deepEqual(await row({ marks: 2, notes: 1, prs: 3 }), {
    key: 'ship',
    title: 'Your turn: mark 2 requirements',
    body: null,
    main: { label: 'Create 3 PRs', value: 'create' },
    then: null,
    other: null,
    offReason: 'Blocked: 2 to mark, 1 note to answer',
    summary: { label: 'Mark 2 requirements', value: 'mark' },
  });
});

test('D7 Ship with marks only: one mark reads in the singular, and the reason names the marks alone', async () => {
  const one = await row({ marks: 1, notes: 0, prs: 1 });
  assert.equal(one.title, 'Your turn: mark 1 requirement');
  assert.deepEqual(one.main, { label: 'Create PR', value: 'create' });
  assert.equal(one.offReason, 'Blocked: 1 to mark');
  assert.equal(one.then, null);
  assert.deepEqual(one.summary, { label: 'Mark 1 requirement', value: 'mark' });
  assert.equal((await row({ marks: 2, notes: 3, prs: 2 })).offReason, 'Blocked: 2 to mark, 3 notes to answer');
});

test('D7 Ship with notes open and nothing to mark: answer them, with the off Create PRs', async () => {
  const two = await row({ marks: 0, notes: 2, prs: 3 });
  assert.equal(two.title, 'Your turn: answer 2 notes');
  assert.deepEqual(two.main, { label: 'Create 3 PRs', value: 'create' });
  assert.equal(two.offReason, 'Blocked: 2 notes to answer');
  assert.equal(two.then, null);
  assert.equal(two.other, null);
  assert.deepEqual(two.summary, { label: 'Answer 2 notes', value: 'answer' });
  const one = await row({ marks: 0, notes: 1, prs: 1 });
  assert.deepEqual([one.title, one.offReason, one.summary.label], ['Your turn: answer 1 note', 'Blocked: 1 note to answer', 'Answer 1 note']);
});

test('D7 Ship ready, several PRs: Create PRs is on and the Then says what happens', async () => {
  assert.deepEqual(await row({ marks: 0, notes: 0, prs: 3 }), {
    key: 'ship',
    title: 'Your turn: create 3 PRs',
    body: null,
    main: { label: 'Create 3 PRs', value: 'create' },
    then: 'the branches are pushed and 3 stacked PRs open. No agents run.',
    other: null,
    offReason: null,
    summary: { label: 'Create 3 PRs', value: 'create' },
  });
});

test('D7 Ship ready, one PR: "Create PR" and one branch', async () => {
  const d = await row({ marks: 0, notes: 0, prs: 1 });
  assert.equal(d.title, 'Your turn: create the PR');
  assert.deepEqual(d.main, { label: 'Create PR', value: 'create' });
  assert.equal(d.then, 'the branch is pushed and one PR opens. No agents run.');
  assert.equal(d.offReason, null);
  assert.deepEqual(d.summary, { label: 'Create PR', value: 'create' });
});

test('SHIP_DESCRIBERS is the registry entry `ship`, and it matches only a ship stop', async () => {
  const [{ SHIP_DESCRIBERS, shipStop }, { STOP_DESCRIBERS }] = await Promise.all([load(), words()]);
  assert.deepEqual(SHIP_DESCRIBERS.map(([key]) => key), ['ship']);
  const [, entry] = SHIP_DESCRIBERS[0];
  assert.equal(STOP_DESCRIBERS.get('ship'), entry);
  assert.equal(entry.match(shipStop()), true);
  for (const other of [{ reason: 'stopped', run: 5 }, { reason: 'check', node: 'n_verify', form: 'gaps', gaps: [] }]) {
    assert.equal(!!entry.match(other), false, other.reason);
  }
});
