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

/** A Ship stop without `fixAdded` and `followUps`: slice 16 pins `fixToAdd` on the stop; the added count is read from
 *  shipCounts, and the J5 tests below pin `followUps`. */
const stopped = ({ fixAdded, followUps, ...s }) => s;

test('shipStop: the Ship step as a stop-shaped input, with the one create option', async () => {
  const { shipStop } = await load();
  assert.deepEqual(stopped(shipStop({ marks: 2, notes: 1, prs: 3 })), { reason: 'ship', marks: 2, notes: 1, fixToAdd: 0, prs: 3, options: [{ value: 'create' }] });
  assert.equal(shipStop({ fixToAdd: 2, prs: 3 }).fixToAdd, 2);
});

test('shipStop: a bad count is 0 and fewer than one PR is one', async () => {
  const { shipStop } = await load();
  for (const bad of [-1, 1.5, '2', null, undefined, Number.NaN]) {
    const s = shipStop({ marks: bad, notes: bad, prs: 3 });
    assert.deepEqual([s.marks, s.notes], [0, 0], String(bad));
  }
  for (const prs of [0, -2, undefined]) assert.equal(shipStop({ prs }).prs, 1, String(prs));
  assert.deepEqual(stopped(shipStop()), { reason: 'ship', marks: 0, notes: 0, fixToAdd: 0, prs: 1, options: [{ value: 'create' }] });
  for (const bad of [-1, 1.5, '2', null, Number.NaN]) assert.equal(shipStop({ fixToAdd: bad }).fixToAdd, 0, `fixToAdd ${bad}`);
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

// ---- Run 12 (the Ship card on one row grid): the counts, the count line and the section counts, pure ----
const need = async (name) => {
  const mod = await load();
  assert.equal(typeof mod[name], 'function', `ship-stops.mjs exports ${name}`);
  return mod[name];
};
const mark = (state) => ({ id: `R-${state}`, state });

test('shipCounts: marks count the waiting and needs-reason rows and skip the confirmed ones; notes are the open findings', async () => {
  const shipCounts = await need('shipCounts');
  const sr = { confirmed: [mark('waiting'), mark('needs-reason'), mark('confirmed'), mark('waiting')],
    findings: { items: [], checkAt: '2026-11-27T10:00:00.000Z', open: 2 }, newPrs: 3, order: [{}, {}] };
  assert.deepEqual(shipCounts(sr), { marks: 3, notes: 2, fixToAdd: 0, fixAdded: 0, prs: 3 });
});

test('shipCounts: newPrs is read before the order; without it the order\'s length counts; nothing to count is 0', async () => {
  const shipCounts = await need('shipCounts');
  assert.equal(shipCounts({ confirmed: [], newPrs: 4, order: [{}, {}] }).prs, 4);
  assert.equal(shipCounts({ confirmed: [], newPrs: 0, order: [{}, {}] }).prs, 0, 'an integer newPrs wins, 0 included');
  assert.equal(shipCounts({ confirmed: [], order: [{}, {}] }).prs, 2);
  const zero = { marks: 0, notes: 0, fixToAdd: 0, fixAdded: 0, prs: 0 };
  assert.deepEqual(shipCounts({}), zero);
  for (const none of [null, undefined]) assert.deepEqual(shipCounts(none), zero, String(none));
});

test('shipCounts equals the counts next-step\'s Ship stop is made of: the status head and the card never disagree', async () => {
  const [shipCounts, { shipStop }, { pickNextStop }] = await Promise.all([need('shipCounts'), load(), import('../src/shared/shape/next-step.mjs')]);
  for (const sr of [
    { confirmed: [mark('waiting'), mark('needs-reason'), mark('confirmed')], findings: { open: 1, items: [] }, newPrs: 3, order: [{}] },
    { confirmed: [mark('confirmed')], order: [{}, {}] },
    { confirmed: [], findings: { open: 2, items: [] }, order: [] },
  ]) assert.deepEqual(pickNextStop({ ship: { ready: true, smallRuns: sr } }).stop, shipStop(shipCounts(sr)));
});

test('next-step counts nothing of its own: it calls shipCounts (R-arch-7)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/shared/shape/next-step.mjs', import.meta.url), 'utf8');
  // assert.ok, not assert.match: a miss names what is missing instead of printing the whole module.
  assert.ok(/import \{[^}]*\bshipCounts\b[^}]*\} from '\.\/ship-stops\.mjs';/.test(src), 'next-step.mjs imports shipCounts');
  assert.ok(/shipCounts\(/.test(src), 'next-step.mjs calls shipCounts');
  assert.equal(/OPEN_MARKS|needs-reason|findings\?\.open|newPrs/.test(src), false, 'the counting moved to ship-stops.mjs');
});

test('the Ship card holds no counting of its own either (R-arch-7)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../ui/public/shape/ship-card.mjs', import.meta.url), 'utf8');
  for (const name of ['shipCounts', 'shipCountLine', 'shipSectionCount']) assert.ok(src.includes(`${name}(`), `ship-card.mjs calls ${name}`);
});

test('R-ux-3: shipCountLine joins the non-zero parts in order, "2 to mark · 1 fix run to add · 1 follow-up"', async () => {
  const shipCountLine = await need('shipCountLine');
  assert.equal(shipCountLine({ marks: 2, fixToAdd: 1, followUps: 1 }), '2 to mark · 1 fix run to add · 1 follow-up');
  assert.equal(shipCountLine({ marks: 2, notes: 1 }), '2 to mark · 1 note to answer');
  assert.equal(shipCountLine({ followUps: 2, fixAdded: 2, fixToAdd: 2, notes: 2, marks: 1 }),
    '1 to mark · 2 notes to answer · 2 fix runs to add · 2 fix runs added · 2 follow-ups', 'the order is fixed');
});

test('shipCountLine: each part in the singular and the plural', async () => {
  const shipCountLine = await need('shipCountLine');
  for (const [parts, line] of [
    [{ marks: 1 }, '1 to mark'], [{ marks: 3 }, '3 to mark'],
    [{ notes: 1 }, '1 note to answer'], [{ notes: 6 }, '6 notes to answer'],
    [{ fixToAdd: 1 }, '1 fix run to add'], [{ fixToAdd: 2 }, '2 fix runs to add'],
    [{ fixAdded: 1 }, '1 fix run added'], [{ fixAdded: 2 }, '2 fix runs added'],
    [{ followUps: 1 }, '1 follow-up'], [{ followUps: 2 }, '2 follow-ups'],
  ]) assert.equal(shipCountLine(parts), line, JSON.stringify(parts));
});

test('shipCountLine: with nothing left it reads "Everything is marked and answered"', async () => {
  const shipCountLine = await need('shipCountLine');
  const done = 'Everything is marked and answered';
  assert.equal(shipCountLine({ marks: 0, notes: 0, fixToAdd: 0, fixAdded: 0, followUps: 0 }), done);
  assert.equal(shipCountLine({}), done);
  assert.equal(shipCountLine(), done);
});

test('shipSectionCount: "{left} left" while open, "all {total} marked" or "answered" when done, the plain total for the checked rows', async () => {
  const shipSectionCount = await need('shipSectionCount');
  assert.deepEqual([shipSectionCount('mark', 3, 4), shipSectionCount('mark', 0, 4)], ['3 left', 'all 4 marked']);
  assert.deepEqual([shipSectionCount('note', 1, 2), shipSectionCount('note', 0, 2)], ['1 left', 'all 2 answered']);
  assert.equal(shipSectionCount('checked', 0, 14), '14');
});

// ---- Slice 16 (R-qa-2, R-arch-5): the D7 row "Ship: a fix run chosen" ----
const fixRow = (a, over = {}) => ({
  key: 'ship',
  title: `Your turn: add ${a === 1 ? '1 fix run' : `${a} fix runs`}`,
  body: null,
  main: { label: `Add ${a === 1 ? '1 fix run' : `${a} fix runs`}, then check again`, value: 'fix-runs' },
  then: a === 1 ? '1 fix run starts and the Verifier checks again.' : `${a} fix runs start and the Verifier checks again.`,
  other: null,
  offReason: null,
  summary: { label: `Add ${a === 1 ? '1 fix run' : `${a} fix runs`}, then check again`, value: 'fix-runs' },
  ...over,
});

test('D7 "Ship: a fix run chosen", 1 run: the title, the main that adds it, its Then, no other, the same in both wordings', async () => {
  assert.deepEqual(await row({ marks: 0, notes: 0, fixToAdd: 1, prs: 3 }), fixRow(1));
});

test('D7 "Ship: a fix run chosen", 2 runs: the plural title, main and Then, the same in both wordings', async () => {
  assert.deepEqual(await row({ marks: 0, notes: 0, fixToAdd: 2, prs: 1 }), fixRow(2));
});

test('D7 Ship with a mark open and a fix run to add: the main reads the fix label, off with "Blocked: 1 to mark", no Then', async () => {
  assert.deepEqual(await row({ marks: 1, notes: 0, fixToAdd: 1, prs: 3 }), fixRow(1, {
    title: 'Your turn: mark 1 requirement', then: null, offReason: 'Blocked: 1 to mark',
    summary: { label: 'Mark 1 requirement', value: 'mark' },
  }));
});

test('D7 Ship with a note open and fix runs to add: the main reads the fix label, off with the note as its reason', async () => {
  assert.deepEqual(await row({ marks: 0, notes: 1, fixToAdd: 2, prs: 3 }), fixRow(2, {
    title: 'Your turn: answer 1 note', then: null, offReason: 'Blocked: 1 note to answer',
    summary: { label: 'Answer 1 note', value: 'answer' },
  }));
});

test('shipCounts: a Fix now note with no run counts as a fix run to add, not as a note to answer; one with a run as added', async () => {
  const shipCounts = await need('shipCounts');
  const item = (n, answer, over = {}) => ({ id: `note-${n}`, ack: null, answer, ...over });
  const items = [item(1, null), item(2, 'fix'), item(3, 'fix', { run: 7 }), item(4, 'later')];
  // open = 2: the unanswered note and the Fix now note without a run, as the ledger counts them.
  assert.deepEqual(shipCounts({ confirmed: [], findings: { items, open: 2 }, newPrs: 3 }), { marks: 0, notes: 1, fixToAdd: 1, fixAdded: 1, prs: 3 });
  assert.deepEqual(shipCounts({ confirmed: [], findings: { items: [item(1, 'fix', { run: 7 })], open: 0 }, newPrs: 1 }),
    { marks: 0, notes: 0, fixToAdd: 0, fixAdded: 1, prs: 1 });
});

// ── J5 (D10): the Then line names what the current picks will do ─────────────────────────────────────────────────
test('J5, D10: shipStop carries the follow-ups; a bad count is 0', async () => {
  const { shipStop } = await load();
  assert.equal(shipStop({ followUps: 2, prs: 3 }).followUps, 2);
  for (const bad of [-1, 1.5, '2', null, undefined, Number.NaN]) assert.equal(shipStop({ followUps: bad }).followUps, 0, String(bad));
});

test('J5, D10: Then names 2 fix runs and 1 follow-up, in both wordings; the title and main are unchanged', async () => {
  assert.deepEqual(await row({ marks: 0, notes: 0, fixToAdd: 2, followUps: 1, prs: 3 }),
    fixRow(2, { then: '2 fix runs start and the Verifier checks again; 1 note goes into the pull request.' }));
});

test('J5, D10: 1 fix run and 2 follow-ups read the singular and the plural', async () => {
  assert.deepEqual(await row({ marks: 0, notes: 0, fixToAdd: 1, followUps: 2, prs: 1 }),
    fixRow(1, { then: '1 fix run starts and the Verifier checks again; 2 notes go into the pull request.' }));
});

test('J5, D10: Create Then adds the follow-up count only when it is more than 0, for one PR and for several', async () => {
  const one = 'the branch is pushed and one PR opens. No agents run.';
  const three = 'the branches are pushed and 3 stacked PRs open. No agents run.';
  for (const [counts, then] of [
    [{ prs: 1, followUps: 0 }, one], [{ prs: 3 }, three],
    [{ prs: 1, followUps: 1 }, `${one} 1 follow-up is listed in it.`],
    [{ prs: 1, followUps: 2 }, `${one} 2 follow-ups are listed in it.`],
    [{ prs: 3, followUps: 2 }, `${three} 2 follow-ups are listed in it.`],
  ]) assert.equal((await row(counts)).then, then, JSON.stringify(counts));
});

test('J5, D10: no Then while the main is off, whatever the picks', async () => {
  for (const counts of [{ marks: 1, fixToAdd: 2, followUps: 1 }, { notes: 1, fixToAdd: 1, followUps: 2 }, { notes: 2, followUps: 1 }, { marks: 1, followUps: 1 }]) {
    const r = await row(counts);
    assert.equal(r.then, null, JSON.stringify(counts));
    assert.ok(r.offReason, JSON.stringify(counts));
  }
});

// ── Slice 12 (H9): the Ship mark row in the criteria words, through describeStop(stop, { criteria }) ───────────────────
/** The Ship row for `counts` with `criteria`, in both wordings (which must read the same). */
async function rowWith(counts, criteria) {
  const [{ shipStop }, { describeStop }] = await Promise.all([load(), words()]);
  const [technical, plain] = WORDINGS.map(([, p]) => describeStop(shipStop(counts), { plain: p, criteria }));
  assert.deepEqual(plain, technical, 'one wording');
  return technical;
}

test('slice 12: with criteria the Ship row reads "Your turn: mark 3 criteria" and "Mark 3 criteria"; without it today\'s', async () => {
  assert.deepEqual(await rowWith({ marks: 3, notes: 1, prs: 3 }, true), {
    key: 'ship',
    title: 'Your turn: mark 3 criteria',
    body: null,
    main: { label: 'Create 3 PRs', value: 'create' },
    then: null,
    other: null,
    offReason: 'Blocked: 3 to mark, 1 note to answer',
    summary: { label: 'Mark 3 criteria', value: 'mark' },
  });
  const off = await rowWith({ marks: 3, notes: 1, prs: 3 }, false);
  assert.deepEqual([off.title, off.summary.label], ['Your turn: mark 3 requirements', 'Mark 3 requirements']);
});

test('slice 12: with criteria one mark reads "mark 1 criterion"; a fix run to add keeps its main', async () => {
  const one = await rowWith({ marks: 1, prs: 1 }, true);
  assert.deepEqual([one.title, one.summary, one.offReason], ['Your turn: mark 1 criterion', { label: 'Mark 1 criterion', value: 'mark' }, 'Blocked: 1 to mark']);
  const fix = await rowWith({ marks: 1, fixToAdd: 1 }, true);
  assert.deepEqual([fix.title, fix.main], ['Your turn: mark 1 criterion', { label: 'Add 1 fix run, then check again', value: 'fix-runs' }]);
});

test('slice 12: criteria leaves the notes, fix-run and ready rows as they are', async () => {
  for (const counts of [{ notes: 2 }, { fixToAdd: 2, followUps: 1 }, { prs: 2 }, { prs: 1, followUps: 2 }]) {
    assert.deepEqual(await rowWith(counts, true), await row(counts), JSON.stringify(counts));
  }
  assert.equal((await rowWith({ marks: 2 }, true)).title, 'Your turn: mark 2 criteria');
});
