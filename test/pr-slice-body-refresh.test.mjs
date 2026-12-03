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

// ── Slice 17 (R-po-6, D8): the last PR's refresh writes the "Follow-ups:" list right after the slice list ─────────────
const NOTE = 'Translate the emails';
const heads = (body) => count(body, /^Follow-ups:$/gm);

test('R-arch-9: a refresh with follow-ups inserts the list after the slice list, before the tail', () => {
  const out = FEATURES.refreshedSliceBody(bodyWith('Satisfies: R-po-1\nEffort: Thorough'), FRESH, [NOTE, 'Add rate limiting']);
  assert.ok(out.startsWith(`${FRESH}\n\nFollow-ups:\n- ${NOTE}\n- Add rate limiting\n\n`), out);
  assert.ok(out.endsWith('\nWhat changed.'), out);
  assert.equal(heads(out), 1);
  assert.equal(count(out, /^- Slice /gm), 2);
});

test('R-arch-9: a list already at the head of the tail is replaced, not repeated', () => {
  const old = bodyWith('Satisfies: R-po-1\nEffort: Thorough', 'Follow-ups:\n- Old one\n- Old two\n\nWhat changed.');
  const out = FEATURES.refreshedSliceBody(old, FRESH, ['New one']);
  assert.equal(heads(out), 1, out);
  assert.ok(out.startsWith(`${FRESH}\n\nFollow-ups:\n- New one\n`), out);
  assert.doesNotMatch(out, /Old (one|two)/);
  assert.ok(out.endsWith('\nWhat changed.'), out);
});

test('R-arch-9: a person\'s own "Follow-ups:" paragraph later in the tail is kept line for line', () => {
  const mine = 'What changed.\n\nFollow-ups:\n- mine\n- also mine';
  const out = FEATURES.refreshedSliceBody(bodyWith('Satisfies: R-po-1\nEffort: Thorough', mine), FRESH, [NOTE]);
  assert.ok(out.startsWith(`${FRESH}\n\nFollow-ups:\n- ${NOTE}\n\n`), out);
  assert.ok(out.endsWith(`\n${mine}`), out);
  assert.equal(heads(out), 2);
});

test('R-arch-9: the same refresh twice gives the same body, with one list', () => {
  const followUps = ['Slice 2 is slow', NOTE];     // a follow-up that reads like a slice line is no slice line
  const once = FEATURES.refreshedSliceBody(bodyWith('Satisfies: R-po-1\nEffort: Thorough'), FRESH, followUps);
  const twice = FEATURES.refreshedSliceBody(once, FRESH, followUps);
  assert.equal(heads(once), 1, once);
  assert.equal(twice, once);
});

test('R-sec-2: a hostile follow-up reaches a refreshed body only as escaped plain text', () => {
  const out = FEATURES.refreshedSliceBody(bodyWith('Satisfies: R-po-1'), FRESH, ['<img src=x onerror=alert(1)>']);
  assert.ok(out.includes('\n- \\<img src\\=x onerror\\=alert\\(1\\)\\>\n'), out);
  assert.doesNotMatch(out, /(?<!\\)<img/, 'no unescaped <img');
});

test('R-arch-9: without follow-ups (no argument, null, an empty list, a non-list) the refresh is as before', () => {
  const body = bodyWith('Satisfies: R-po-1\nEffort: Thorough', 'Follow-ups:\n- mine\n\nWhat changed.');
  const today = `${FRESH}\n\nFollow-ups:\n- mine\n\nWhat changed.`;
  assert.equal(FEATURES.refreshedSliceBody(body, FRESH), today);
  for (const followUps of [null, [], 'x', undefined]) {
    assert.equal(FEATURES.refreshedSliceBody(body, FRESH, followUps), today, String(followUps));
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
