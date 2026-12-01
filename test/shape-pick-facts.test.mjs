// test/shape-pick-facts.test.mjs — Shaper slice 16 (R-po-3): the facts of the criteria picks record
// (src/shared/shape/pick-facts.mjs). pickFacts builds slice 13's facts; fitPickFacts shortens them by a fixed ladder
// until the whole record fits the audit log's cap, so every pick keeps its Decisions row.
// The module is imported inside each test, so each behaviour fails on its own until it exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DECISIONS_MAX, normalizeDecisions, validateDecisionPicks } from '../src/shared/review/decisions.mjs';
import { logMeta } from '../src/shared/shape/feature-log.mjs';
import { MOCK_REQUIREMENTS_DECISIONS } from '../src/core/engines/mock.mjs';

const load = () => import('../src/shared/shape/pick-facts.mjs');

const CAP = 4096;
const ROW_FIELDS = ['question', 'label', 'plainQuestion', 'plainLabel'];
const record = (facts) => logMeta({ kind: 'decision', by: 'you', source: 'requirement-picks', facts });
const sizeOf = (facts) => JSON.stringify(record(facts)).length;
const fitsRecord = (facts) => sizeOf(facts) <= CAP;
const freeze = (x) => { if (x && typeof x === 'object') { Object.values(x).forEach(freeze); Object.freeze(x); } return x; };

/** Decisions the real validator keeps whole: no entry dropped, every id d-1…d-n. */
function validated(list) {
  const { decisions, errors } = normalizeDecisions({ decisions: list });
  assert.deepEqual(errors, [], 'the validator accepts every entry');
  assert.equal(decisions.length, list.length);
  return decisions;
}
/** n decisions at the validator's longest: 4 options each, text and decision plain 300, labels and option plain 200,
 *  values 60. `fill(c)` makes a text of one repeated character. */
function longest(n, { text = 't', label = 'l', value = 'v' } = {}) {
  // Distinct values that all stay at, or just under, 60 characters; the recommended (picked) one is the full 60.
  const valueOf = (i) => (value === '"' ? '"'.repeat(60 - i) : `${i}`.padEnd(60, value));
  return validated(Array.from({ length: n }, () => ({
    text: text.repeat(300), plain: text.repeat(300), recommended: valueOf(0),
    options: [0, 1, 2, 3].map((i) => ({ value: valueOf(i), label: label.repeat(200), plain: label.repeat(200) })),
  })));
}
/** n decisions whose four row fields are 200 characters each, with short values; options carry no plain words, so the
 *  record's size comes from the row fields and `others`. */
function plainWorded(n) {
  return validated(Array.from({ length: n }, (_, i) => ({
    text: 'q'.repeat(200), plain: 'p'.repeat(200), recommended: 'a',
    options: [{ value: 'a', label: 'l'.repeat(200), plain: 'm'.repeat(200) },
      ...['b', 'c', 'd'].map((v) => ({ value: v, label: `${v}${i}`.padEnd(200, 'o'), plain: `${v}${i}`.padEnd(200, 'r') }))],
  })));
}
const picksOf = (decisions) => validateDecisionPicks(undefined, decisions).picks;

test("R-po-3: pickFacts keeps slice 13's facts: the same keys in the same order, plain keys only where there are plain words", async () => {
  const { pickFacts } = await load();
  const decisions = validated(MOCK_REQUIREMENTS_DECISIONS.decisions);
  const { picks } = validateDecisionPicks({ 'd-1': 'include' }, decisions);
  const want = { count: 3, picks: [
    { id: 'd-1', choice: 'include', question: 'Email in export', label: 'Include them', others: ['Leave them out'],
      plainQuestion: 'Should exports include email addresses?' },
    { id: 'd-2', choice: 'members', question: 'Who may export: everyone with project:read?', label: 'Require project:read',
      others: ['Owner only'], plainQuestion: 'Who may export: everyone who can see the project?', plainLabel: 'Anyone who can see the project' },
    { id: 'd-3', choice: 'read', question: 'Gate the export on project:read or project:write', label: 'project:read',
      others: ['project:write'], plainQuestion: 'What access does exporting need?', plainLabel: 'View access', plainOthers: ['Edit access'] },
  ] };
  assert.equal(JSON.stringify(pickFacts(decisions, picks)), JSON.stringify(want), "the same JSON as slice 13's writer");
});

test('R-po-3: pickFacts takes the recommended option for a decision without a pick, and cuts each text to 200 as today', async () => {
  const { pickFacts } = await load();
  const [d] = validated([{ text: 'q'.repeat(300), options: [{ value: 'a', label: 'The first' }, { value: 'b', label: 'The second' }],
    recommended: 'b' }]);
  assert.deepEqual(pickFacts([d], undefined), { count: 1, picks: [
    { id: 'd-1', choice: 'b', question: 'q'.repeat(200), label: 'The second', others: ['The first'] },
  ] });
});

test('R-qa-9: facts that fit are returned unchanged, with the same JSON, and the input is not touched', async () => {
  const { pickFacts, fitPickFacts } = await load();
  const decisions = validated(MOCK_REQUIREMENTS_DECISIONS.decisions);
  const facts = freeze(pickFacts(decisions, picksOf(decisions)));
  const before = JSON.stringify(facts);
  const out = fitPickFacts(facts, () => true);
  assert.deepEqual(out, facts);
  assert.equal(JSON.stringify(out), before);
  assert.equal(JSON.stringify(facts), before, 'the input is not mutated');
});

for (const [name, chars] of [['8 picks at their longest', {}], ['8 quote-heavy picks', { text: '"', label: '"', value: '"' }]]) {
  test(`R-qa-7: ${name} keep all 8 rows and the whole record is at most 4096 characters`, async () => {
    const { pickFacts, fitPickFacts } = await load();
    assert.equal(DECISIONS_MAX, 8);
    const decisions = longest(DECISIONS_MAX, chars);
    const picks = picksOf(decisions);
    const full = freeze(pickFacts(decisions, picks));
    assert.ok(sizeOf(full) > CAP, `the untrimmed record is over the cap: ${sizeOf(full)}`);
    const out = fitPickFacts(full, fitsRecord);
    assert.ok(sizeOf(out) <= CAP, String(sizeOf(out)));
    assert.equal(out.count, 8);
    assert.deepEqual(out.picks.map((p) => p.id), decisions.map((d) => d.id), 'every pick, in decision order');
    for (const p of out.picks) {
      assert.equal(p.choice, picks[p.id], `${p.id}: the choice is never cut`);
      assert.equal(p.choice.length, 60);
      for (const k of ROW_FIELDS) assert.ok(typeof p[k] === 'string' && p[k].length > 0, `${p.id}: ${k}`);
    }
  });
}

test('R-po-3: the other answers are shortened first: facts that fit with them at 60 keep the question and answer whole', async () => {
  const { pickFacts, fitPickFacts } = await load();
  const decisions = plainWorded(2);
  const full = freeze(pickFacts(decisions, picksOf(decisions)));
  assert.ok(sizeOf(full) > CAP, `untrimmed: ${sizeOf(full)}`);
  const out = fitPickFacts(full, fitsRecord);
  assert.ok(sizeOf(out) <= CAP, String(sizeOf(out)));
  for (const [i, p] of out.picks.entries()) {
    for (const k of ROW_FIELDS) assert.equal(p[k], full.picks[i][k], `${p.id}: ${k} at its full 200`);
    for (const k of ['others', 'plainOthers']) {
      assert.equal(p[k].length, 3, `${p.id}: every other answer is kept`);
      for (const [j, s] of p[k].entries()) assert.equal(s, `${full.picks[i][k][j].slice(0, 59)}…`, `${p.id}: ${k}[${j}] cut to 60`);
    }
  }
});

test('R-po-3: detail goes first: facts that fit without the other answers keep each question and answer at the full 200', async () => {
  const { pickFacts, fitPickFacts } = await load();
  const decisions = plainWorded(4);
  const full = freeze(pickFacts(decisions, picksOf(decisions)));
  const out = fitPickFacts(full, fitsRecord);
  assert.ok(sizeOf(out) <= CAP, String(sizeOf(out)));
  assert.equal(out.picks.length, 4);
  for (const [i, p] of out.picks.entries()) {
    assert.ok(!('others' in p) && !('plainOthers' in p), `${p.id}: no other answers`);
    assert.equal(p.choice, 'a');
    for (const k of ROW_FIELDS) assert.equal(p[k], full.picks[i][k], `${p.id}: ${k}`);
  }
});

test('R-po-3: then the question and answer are cut to 120, 80, 48 and 24, the longest that fits', async () => {
  const { PICK_RUNGS, pickFacts, fitPickFacts } = await load();
  assert.ok(Array.isArray(PICK_RUNGS) && Object.isFrozen(PICK_RUNGS), 'a frozen list of the rungs');
  assert.equal(PICK_RUNGS.length, 7, 'as built, others at 60, others dropped, 120, 80, 48, 24');
  const decisions = plainWorded(8);
  const full = freeze(pickFacts(decisions, picksOf(decisions)));
  for (const max of [120, 80, 48, 24]) {
    const out = fitPickFacts(full, (f) => f.picks.every((p) => ROW_FIELDS.every((k) => String(p[k] ?? '').length <= max)));
    assert.equal(out.count, 8);
    for (const [i, p] of out.picks.entries()) {
      assert.ok(!('others' in p) && !('plainOthers' in p), `${max}, ${p.id}: the other answers stay out`);
      assert.deepEqual([p.id, p.choice], [full.picks[i].id, full.picks[i].choice], `${max}`);
      for (const k of ROW_FIELDS) assert.equal(p[k], `${full.picks[i][k].slice(0, max - 1)}…`, `${max}, ${p.id}: ${k}`);
    }
  }
});

test('R-po-3: a cut text ends with "…" within its limit, a shorter one is unchanged, and an emoji is never split', async () => {
  const { fitPickFacts } = await load();
  // With the cut to 120, the emoji's first half would be the 119th unit, the last one before "…".
  const straddling = `${'a'.repeat(118)}😀${'b'.repeat(80)}`;
  const facts = freeze({ count: 1, picks: [{ id: 'd-1', choice: 'a', question: straddling, label: 'Short label', others: ['Other'],
    plainQuestion: 'x'.repeat(120), plainLabel: 'y'.repeat(121) }] });
  const [p] = fitPickFacts(facts, (f) => f.picks.every((x) => x.question.length <= 120)).picks;
  assert.equal(p.question, `${'a'.repeat(118)}…`);
  assert.doesNotMatch(p.question, /\p{Surrogate}/u, 'no lone surrogate');
  assert.equal(p.label, 'Short label');
  assert.equal(p.plainQuestion, 'x'.repeat(120), 'exactly at the limit: unchanged');
  assert.equal(p.plainLabel, `${'y'.repeat(119)}…`, 'one over: cut to the limit, "…" included');
});

test('R-po-3: when nothing fits, the last rung is returned: every pick with its row fields at 24', async () => {
  const { pickFacts, fitPickFacts } = await load();
  const decisions = plainWorded(8);
  const full = freeze(pickFacts(decisions, picksOf(decisions)));
  const out = fitPickFacts(full, () => false);
  assert.equal(out.count, 8);
  assert.deepEqual(out.picks.map((p) => [p.id, p.choice]), full.picks.map((p) => [p.id, p.choice]));
  for (const [i, p] of out.picks.entries()) {
    assert.ok(!('others' in p) && !('plainOthers' in p), p.id);
    for (const k of ROW_FIELDS) assert.equal(p[k], `${full.picks[i][k].slice(0, 23)}…`, `${p.id}: ${k}`);
  }
});

test('R-po-3: facts without a list of picks come back unchanged', async () => {
  const { fitPickFacts } = await load();
  for (const facts of [{ count: 2 }, { count: 1, picks: 'd-1' }]) {
    assert.deepEqual(fitPickFacts(freeze({ ...facts }), () => false), facts);
  }
});

test('R-arch-8: the module imports only shared modules', async () => {
  await load();
  const src = readFileSync(new URL('../src/shared/shape/pick-facts.mjs', import.meta.url), 'utf8');
  const from = [...src.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(?\s*['"]([^'"]+)['"]/g)].map((x) => x[1] || x[2]);
  for (const spec of from) assert.match(spec, /^(\.\/|\.\.\/(?!\.\.\/))(?!.*\b(ui|core)\/)/, spec);
});

test('R-arch-7: the orchestrator calls pickFacts, fitPickFacts and metaFits, and holds no copy of the cap or the facts', () => {
  const src = readFileSync(new URL('../src/core/orchestrator.mjs', import.meta.url), 'utf8');
  for (const call of [/\bpickFacts\(/, /\bfitPickFacts\(/, /\bmetaFits\(/]) assert.match(src, call);
  assert.doesNotMatch(src, /\b4096\b/, 'artifacts.mjs owns the cap');
  assert.doesNotMatch(src, /\bplainOthers\b/, 'the facts are built in src/shared/shape/pick-facts.mjs');
});
