// test/shape-pr-text-flag-off-golden.test.mjs — Shaper small runs J8 (D16): with the flag off for a marked feature,
// and for its unmarked twin with the flag on, every pull request and issue text is byte-identical to the checkpoint
// d03cac3eb, taken before the note answer words changed. Both features hold one accepted note, one on Later and one on
// Fix with its run added, so a word that leaks out of the flag shows here.
//
// Captured per case: the one pull request's body, a slice pull request's preamble and body refresh, the finisher's hold
// text, the issue body of the feature's first run, and the feature log's records. `format` pins the "Follow-ups:" block
// itself, which neither case's real path writes.
//
// The fixture was generated ONCE, on the untouched checkpoint, before any word change:
//   UPDATE_SHAPER_PR_TEXT_GOLDEN=1 node tools/test.mjs test/shape-pr-text-flag-off-golden.test.mjs
// Do NOT regenerate it on a later tree: it is the proof that flag-off and unmarked text never moved.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { refreshedSliceBody, acceptanceRefusal } from '../src/core/shape/features.mjs';
import { seedFeature, textsOf, holdText, withFlag, stableOf, TEXTS, OLD_BODY } from './helpers/shape-pr-text.mjs';

const FIXTURE = new URL('./fixtures/shaper/pr-text-flag-off-golden.json', import.meta.url);
const CAPTURED_AT = 'd03cac3eb';
const UPDATE = process.env.UPDATE_SHAPER_PR_TEXT_GOLDEN === '1';
if (UPDATE && process.env.CI) throw new Error('the flag-off PR text golden is never regenerated on CI');
const golden = UPDATE
  ? { capturedAt: CAPTURED_AT, note: 'captured at d03cac3eb, do not regenerate', cases: {} }
  : JSON.parse(readFileSync(FIXTURE, 'utf8'));

useTempHome(after, 'worca-pr-text-golden-');
useSharedApp({ before, beforeEach, after });
after(() => { if (UPDATE) writeFileSync(FIXTURE, `${JSON.stringify(golden, null, 2)}\n`); });

const check = (name, value) => {
  if (UPDATE) { golden.cases[name] = value; return; }
  assert.ok(name in golden.cases, `${name} is in the golden`);
  assert.deepEqual(value, golden.cases[name], name);
};

const noteLines = (texts) => texts['log records'].map((r) => r.text).filter((t) => /^Note \d+ →/.test(t));
const OLD_NOTE_LINES = ['Note 2 → Follow-up · decided by you', 'Note 3 → Fix run 13 added · decided by you'];

test('golden: flag-off marked feature: PR body, slice refresh, preamble, hold text, issue body and log note lines equal the golden', async () => {
  const fx = await seedFeature({ marked: true });
  try {
    // The marked feature's finisher stops before the hold with the flag off (its own recorded reason); past that check
    // it reaches the hold through the real refusal.
    const skipped = await withFlag(false, () => holdText(fx.id, false, {}));
    check('marked, flag off: finisher outcome', stableOf(fx)(skipped));
    const texts = await textsOf(fx, false, { smallRunsOfFeature: () => false, acceptanceRefusal });
    assert.match(texts['hold text'].logs[0]?.[1] || '', /waits for you to acknowledge/, 'the fixture reaches the hold');
    assert.deepEqual(noteLines(texts), OLD_NOTE_LINES, 'the old words');
    check('marked, flag off', texts);
  } finally { rmSync(fx.project, { recursive: true, force: true }); }
});

test('golden: unmarked twin with the flag on: the same texts equal the golden', async () => {
  const fx = await seedFeature({ marked: false });
  try {
    const texts = await textsOf(fx, true, {
      acceptanceRefusal: () => ({ error: 'notes wait', code: 'FINDINGS_UNACKNOWLEDGED', missing: [], notes: ['note-2', 'note-3'] }),
    });
    assert.match(texts['hold text'].logs[0]?.[1] || '', /waits for you to acknowledge/, 'the fixture reaches the hold');
    assert.deepEqual(noteLines(texts), OLD_NOTE_LINES, 'the old words');
    check('unmarked, flag on', texts);
  } finally { rmSync(fx.project, { recursive: true, force: true }); }
});

test('golden: the "Follow-ups:" block of a slice body refresh is the checkpoint\'s, byte for byte', () => {
  check('format: a refreshed slice body with follow-ups', refreshedSliceBody(OLD_BODY, 'Part of Charts: slice 1 of 2\nEffort: x\n\n- Slice 2, Slice 2: not opened yet', [TEXTS[1], TEXTS[2]]));
  if (!UPDATE) assert.equal(golden.capturedAt, CAPTURED_AT);
});
