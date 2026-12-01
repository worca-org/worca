// test/ui-shape-start-why.test.mjs — the one sentence under the first step's title (ui/public/shape/start-why.mjs, flag
// shaperSmallRuns): the size, about how many requirements, and the runs at the picked Effort; without a size or a count,
// the sentence that states no number. A pure module: no DOM, no app boot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { careRunCount } from '../src/shared/shape/slices.mjs';

// Loaded per test, so each test reports the missing module itself.
const why = () => import('../ui/public/shape/start-why.mjs');

const UNKNOWN = 'Worca writes the requirements down first, then builds.';
const sentence = (size, requirements, runs) =>
  `This is a ${size} task, about ${requirements} requirements. Worca writes them down first, then builds in ${runs}.`;

test('START_WHY_UNKNOWN is the sentence that states no number', async () => {
  const { START_WHY_UNKNOWN } = await why();
  assert.equal(START_WHY_UNKNOWN, UNKNOWN);
});

test('SIZING_AGAIN reads "Sizing again…", with one ellipsis character', async () => {
  const { SIZING_AGAIN } = await why();
  assert.equal(SIZING_AGAIN, 'Sizing again\u2026');
});

test('R-ux-2: a large task of 16 requirements reads about 8 runs at Thorough and about 6 at Lean and Balanced', async () => {
  const { startWhySentence } = await why();
  for (const [position, runs] of [['thorough', 8], ['lean', 6], ['balanced', 6]]) {
    assert.equal(startWhySentence({ size: 'large', requirements: 16, position }), sentence('large', 16, `about ${runs} runs`), position);
  }
});

test('R-ux-2: 18 requirements read about 9 runs at Thorough and about 6 at Lean', async () => {
  const { startWhySentence } = await why();
  assert.equal(startWhySentence({ size: 'large', requirements: 18, position: 'thorough' }), sentence('large', 18, 'about 9 runs'));
  assert.equal(startWhySentence({ size: 'large', requirements: 18, position: 'lean' }), sentence('large', 18, 'about 6 runs'));
});

test('R-ux-2: a small task reads the same sentence, one run in the singular', async () => {
  const { startWhySentence } = await why();
  assert.equal(startWhySentence({ size: 'small', requirements: 3, position: 'balanced' }), sentence('small', 3, 'about 1 run'));
  assert.equal(startWhySentence({ size: 'small', requirements: 3, position: 'thorough' }), sentence('small', 3, 'about 2 runs'));
  assert.equal(startWhySentence({ size: 'medium', requirements: 8, position: 'thorough' }), sentence('medium', 8, 'about 4 runs'));
});

test('the sentence counts runs with the one shared formula, an unknown position as Balanced', async () => {
  const { startWhySentence } = await why();
  for (let requirements = 1; requirements <= 20; requirements += 1) {
    for (const position of ['lean', 'balanced', 'thorough', 'max', undefined]) {
      const r = careRunCount(requirements, position);
      const got = startWhySentence({ size: 'large', requirements, position });
      assert.match(got, new RegExp(`then builds in about ${r} ${r === 1 ? 'run' : 'runs'}\\.$`), `${requirements} at ${position}`);
    }
  }
});

test('R-rel-1: with no known size or count it reads the sentence with no run count and no number', async () => {
  const { startWhySentence } = await why();
  for (const input of [
    { size: null, requirements: 16 }, { requirements: 16 }, { size: 'huge', requirements: 16 }, { size: '', requirements: 16 },
    { size: 'large' }, { size: 'large', requirements: null }, { size: 'large', requirements: 0 }, { size: 'large', requirements: -3 },
    { size: 'large', requirements: 2.5 }, { size: 'large', requirements: '16' }, { size: null, requirements: null },
  ]) {
    assert.equal(startWhySentence({ position: 'thorough', ...input }), UNKNOWN, JSON.stringify(input));
  }
});

test('the sentence never throws on missing input', async () => {
  const { startWhySentence } = await why();
  for (const input of [undefined, null, {}, 'large']) assert.equal(startWhySentence(input), UNKNOWN, JSON.stringify(input));
});

test('R-rel-1: no sentence states a cost or says "small runs"', async () => {
  const { startWhySentence, START_WHY_UNKNOWN } = await why();
  const all = [START_WHY_UNKNOWN];
  for (const size of ['small', 'medium', 'large', null]) {
    for (const position of ['lean', 'balanced', 'thorough']) all.push(startWhySentence({ size, requirements: 3, position }));
  }
  for (const text of all) assert.doesNotMatch(text, /\$|small runs/i);
});

// ── Slice 12 (H9, D3): the sentence names "story criteria" when its caller passes `criteria` (flag on, a marked feature) ──
/** The sentence with `criteria`, passed in the input and as a second options argument, so either signature reads it. */
const withCriteria = async (input) => (await why()).startWhySentence({ ...input, criteria: true }, { criteria: true });

test('H9: with criteria, a large task of 12 reads "about 12 story criteria" and the unknown sentence "the story criteria"; without, today\'s', async () => {
  const { startWhySentence } = await why();
  const r = careRunCount(12, 'thorough');
  assert.equal(await withCriteria({ size: 'large', requirements: 12, position: 'thorough' }),
    `This is a large task, about 12 story criteria. Worca writes them down first, then builds in about ${r} ${r === 1 ? 'run' : 'runs'}.`);
  for (const input of [{ size: null, requirements: 12 }, { size: 'large' }, { size: 'large', requirements: 0 }]) {
    assert.equal(await withCriteria(input), 'Worca writes the story criteria down first, then builds.', JSON.stringify(input));
  }
  assert.equal(startWhySentence({ size: 'large', requirements: 16, position: 'thorough', criteria: false }), sentence('large', 16, 'about 8 runs'));
  assert.equal(startWhySentence({ size: 'large', requirements: 16, position: 'thorough' }), sentence('large', 16, 'about 8 runs'));
  assert.equal(startWhySentence({ size: null }), UNKNOWN);
});

test('H9: with criteria, a count of 1 reads "about 1 story criterion", never "criterions"', async () => {
  const got = await withCriteria({ size: 'small', requirements: 1, position: 'balanced' });
  assert.match(got, /^This is a small task, about 1 story criterion\. /);
  assert.doesNotMatch(got, /criterions|requirement/);
  for (const n of [2, 3, 16]) assert.doesNotMatch(await withCriteria({ size: 'large', requirements: n, position: 'lean' }), /criterions|requirement/, String(n));
});
