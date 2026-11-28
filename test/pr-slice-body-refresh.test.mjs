// test/pr-slice-body-refresh.test.mjs — the pure line work of a slice pull request body refresh
// (refreshedSliceBody, src/core/shape/features.mjs): the old preamble goes, the fresh one comes in, the tail stays. A body
// written with "Care:" and one written with "Effort:" both refresh to exactly one such line (R-arch-2, R-qa-8).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
// A namespace read, so each test names the missing export itself.
import * as FEATURES from '../src/core/shape/features.mjs';

useTempHome(after, 'worca-pr-slice-body-');

const LIST = '- Slice 2, Share: not opened yet\n- Slice 3, Search: not opened yet';
const FRESH_LIST = '- Slice 2, Share: https://github.com/me/repo/pull/2\n- Slice 3, Search: https://github.com/me/repo/pull/3';
const FRESH = `Part of Charts: slice 1 of 3\nSatisfies: R-po-1\nEffort: Thorough\n\n${FRESH_LIST}`;
const bodyWith = (preamble, tail = 'What changed.') => `Part of Charts: slice 1 of 3\n${preamble}\n\n${LIST}\n\n${tail}`;
const levelLines = (body) => String(body).match(/^(Care|Effort): .*$/gm) || [];
const count = (body, re) => (String(body).match(re) || []).length;

test('a body that still reads "Care: Thorough" refreshes to exactly one "Effort: Thorough" line', () => {
  const out = FEATURES.refreshedSliceBody(bodyWith('Satisfies: R-po-1\nCare: Thorough'), FRESH);
  assert.deepEqual(levelLines(out), ['Effort: Thorough']);
  assert.equal(out, `${FRESH}\n\nWhat changed.`);
});

test('a body that already reads "Effort: Thorough" refreshes to exactly one such line', () => {
  const out = FEATURES.refreshedSliceBody(bodyWith('Satisfies: R-po-1\nEffort: Thorough'), FRESH);
  assert.deepEqual(levelLines(out), ['Effort: Thorough']);
  assert.equal(count(out, /^Satisfies: /gm), 1);
  assert.equal(out, `${FRESH}\n\nWhat changed.`);
});

test('the Not met and Dropped lines of the old preamble go with it', () => {
  const old = bodyWith('Satisfies: R-po-1\nCare: Thorough\nNot met: R-comp-4 · Legal has not signed\nDropped: R-comp-5 · Out of scope');
  const out = FEATURES.refreshedSliceBody(old, FRESH);
  assert.equal(count(out, /^(Not met|Dropped): /gm), 0);
  assert.deepEqual(levelLines(out), ['Effort: Thorough']);
});

test('a "Follow-ups:" list in the tail is kept exactly once and in place', () => {
  const tail = 'Follow-ups:\n- Add rate limiting\n- Translate the emails\n\nWhat changed.';
  for (const word of ['Care', 'Effort']) {
    const out = FEATURES.refreshedSliceBody(bodyWith(`Satisfies: R-po-1\n${word}: Thorough`, tail), FRESH);
    assert.equal(count(out, /^Follow-ups:$/gm), 1, word);
    assert.equal(count(out, /^- Add rate limiting$/gm), 1, word);
    assert.equal(count(out, /^- Translate the emails$/gm), 1, word);
    assert.equal(count(out, /^- Slice /gm), 2, word);
    assert.equal(out, `${FRESH}\n\n${tail}`, word);
  }
});

test('a body that does not start with "Part of " is left alone', () => {
  assert.equal(FEATURES.refreshedSliceBody('## What changed\n\nCare: Thorough', FRESH), null);
  assert.equal(FEATURES.refreshedSliceBody('', FRESH), null);
});

test('an empty fresh preamble changes nothing', () => {
  assert.equal(FEATURES.refreshedSliceBody(bodyWith('Care: Thorough'), ''), null);
});

test('isSlicePreambleLine accepts both words, beside the lines it accepted before', () => {
  for (const line of ['Effort: Thorough', 'Care: Thorough', 'Satisfies: R-po-1', 'Not met: R-comp-4 · x', 'Dropped: R-comp-4 · x']) {
    assert.equal(FEATURES.isSlicePreambleLine(line), true, line);
  }
  for (const line of ['Follow-ups:', '- Add rate limiting', 'Efforts: none', 'The Effort: was high', '', undefined]) {
    assert.equal(FEATURES.isSlicePreambleLine(line), false, String(line));
  }
});
