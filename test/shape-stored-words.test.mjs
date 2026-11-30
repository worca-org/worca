// test/shape-stored-words.test.mjs — Shaper slice 11 (H7): the words module (src/shared/shape/stored-words.mjs): the new
// words, the reader fragment, the closed list of the app's stored sentences re-worded at draw time (each anchored to the
// whole sentence), the Effort reason's count cut and the "agreed" check. Both the old and the new words are read.
// The module is imported inside each test, so each behaviour fails on its own until it exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const load = () => import('../src/shared/shape/stored-words.mjs');

test('the new words are fixed and frozen, and the reader fragment takes both plurals', async () => {
  const W = await load();
  assert.deepEqual({ ...W.NEW_WORDS }, { agreed: 'Story criteria agreed', approval: 'Story criteria approval', one: 'criterion', many: 'criteria' });
  assert.ok(Object.isFrozen(W.NEW_WORDS));
  assert.equal(W.REQ_MANY_SRC, '(?:requirements|criteria)');
});

test('the closed list holds exactly stop-would-change and gap-changed, each frozen and anchored to the whole sentence', async () => {
  const { STORED_PATTERNS } = await load();
  assert.deepEqual(STORED_PATTERNS.map((p) => p.id).sort(), ['gap-changed', 'stop-would-change']);
  assert.ok(Object.isFrozen(STORED_PATTERNS));
  for (const p of STORED_PATTERNS) {
    assert.ok(Object.isFrozen(p), p.id);
    assert.equal(typeof p.to, 'function', p.id);
    assert.ok(p.re instanceof RegExp, p.id);
    assert.ok(p.re.source.startsWith('^') && p.re.source.endsWith('$'), `${p.id}: ${p.re.source}`);
  }
});

test('stop-would-change: the old sentence comes out with criterion, with or without the run lead and the full stop', async () => {
  const { rewordStored } = await load();
  for (const [old, want] of [
    ['a requirement would have to change', 'a criterion would have to change'],
    ['a requirement would have to change.', 'a criterion would have to change.'],
    ['A requirement would have to change', 'A criterion would have to change'],
    ['an agreed requirement would have to change', 'an agreed criterion would have to change'],
    ['An agreed requirement would have to change.', 'An agreed criterion would have to change.'],
    ['Run 3 · a requirement would have to change', 'Run 3 · a criterion would have to change'],
    ['Run 12 · an agreed requirement would have to change.', 'Run 12 · an agreed criterion would have to change.'],
  ]) {
    assert.equal(rewordStored(old), want, old);
    assert.equal(rewordStored(old), want, `${old}: the same on a second call`);
    assert.equal(rewordStored(want), want, `${want}: the new words stay as they are`);
  }
});

test('gap-changed: one changed requirement is a criterion, any other count criteria', async () => {
  const { rewordStored } = await load();
  for (const [old, want] of [
    ['1 changed requirement', '1 changed criterion'],
    ['2 changed requirements', '2 changed criteria'],
    ['0 changed requirements', '0 changed criteria'],
    ['11 changed requirements', '11 changed criteria'],
  ]) {
    assert.equal(rewordStored(old), want, old);
    assert.equal(rewordStored(want), want, `${want}: the new words stay as they are`);
  }
});

test('a closed-list phrase that is only part of a longer text comes back unchanged, the live stop text included', async () => {
  const { rewordStored } = await load();
  for (const text of [
    'the requirement would have to change because the timeout is fixed',
    'a requirement would have to change because of run 2',
    'Ann wrote that a requirement would have to change',
    'Run 3: a requirement would have to change',
    'a requirement would have to change\nsaid Ann',
    'Ann said 1 changed requirement',
    '1 changed requirement is enough',
    '1 changed requirement · decided by you',
    'keep the requirement as agreed',
    '1 requirement is unclear',
    'A reviewer wants an agreed requirement changed: Retries.',
    'Run 3 · R-ux-4 would have to change',
    'Requirements agreed',
    '1 fix run',
    '',
  ]) assert.equal(rewordStored(text), text, JSON.stringify(text));
});

test('rewordStored never throws: anything that is not a string reads as ""', async () => {
  const { rewordStored } = await load();
  for (const v of [undefined, null, 0, 7, true, {}, ['1 changed requirement']]) assert.equal(rewordStored(v), '', String(v));
});

test('stripPickCount cuts the count from the Effort reason, in the old and the new words', async () => {
  const { stripPickCount } = await load();
  const ends = [['requirements', 'Worca picks Balanced: it touches nothing sensitive'], ['criteria', 'Worca picks Balanced: it touches nothing sensitive'],
    ['criterion', 'Worca picks Balanced: it touches nothing sensitive']];
  for (const [word, want] of ends) {
    assert.equal(stripPickCount(`Worca picks Balanced: it touches nothing sensitive, about 16 ${word}`), want, word);
    assert.equal(stripPickCount(`Worca picks Lean: about 3 ${word} in one part (the server), no screen`),
      'Worca picks Lean: in one part (the server), no screen', word);
    assert.equal(stripPickCount(`Worca picks Lean: about 1 ${word}, nothing sensitive, no screen`),
      'Worca picks Lean: nothing sensitive, no screen', word);
  }
});

test('stripPickCount leaves a reason with no count as it is, and reads anything else as ""', async () => {
  const { stripPickCount } = await load();
  for (const reason of ['Worca picks Thorough: it touches payments', 'Worca picks Lean: about 3 screens in one part', '']) {
    assert.equal(stripPickCount(reason), reason, reason);
  }
  for (const v of [undefined, null, 3, {}]) assert.equal(stripPickCount(v), '', String(v));
});

test('isRequirementsAgreed: true only for the exact old or new "agreed" line', async () => {
  const { isRequirementsAgreed, NEW_WORDS } = await load();
  assert.equal(isRequirementsAgreed('Requirements agreed'), true);
  assert.equal(isRequirementsAgreed('Story criteria agreed'), true);
  assert.equal(isRequirementsAgreed(NEW_WORDS.agreed), true);
  for (const v of ['requirements agreed', 'Requirements agreed.', 'Requirements agreed · by Away mode', 'Criteria agreed',
    'Story criteria approved', 'The requirements were agreed', '', undefined, null, 1, {}]) {
    assert.equal(isRequirementsAgreed(v), false, String(v));
  }
});

test('R-arch-6: the module has no import line, and holds its own old "agreed" literal', async () => {
  await load();
  const src = readFileSync(new URL('../src/shared/shape/stored-words.mjs', import.meta.url), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /^\s*import\b|^\s*export\b[^;\n]*\bfrom\s+['"]|\bimport\s*\(/m);
  assert.ok(src.includes("'Requirements agreed'"), 'the old line is compared against its own literal');
});
