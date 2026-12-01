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
  assert.deepEqual({ ...W.NEW_WORDS }, { agreed: 'Story criteria agreed', approval: 'Story criteria approval', one: 'criterion', many: 'criteria',
    name: 'Story criteria', start: 'Start shaping', tip: 'Story criteria: what must be true for this story to be done.' });
  assert.ok(Object.isFrozen(W.NEW_WORDS));
  assert.equal(W.REQ_MANY_SRC, '(?:requirements|criteria)');
});

test('R-arch-6: the closed list holds exactly gap-changed, proto-skip-no-screens and stop-would-change, each frozen and anchored', async () => {
  const { STORED_PATTERNS } = await load();
  assert.deepEqual(STORED_PATTERNS.map((p) => p.id).sort(), ['gap-changed', 'proto-skip-no-screens', 'stop-would-change']);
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

// ── Slice 15 (R-qa-4): the Effort pick reason as it is drawn: no count, and the security trigger in the new words ──────
/** The module, with the export checked by name first. */
async function shown() {
  const W = await load();
  assert.equal(typeof W.pickReasonShown, 'function', 'stored-words.mjs exports pickReasonShown');
  return W.pickReasonShown;
}

test('R-qa-4 pickReasonShown: the old security fragment reads "security or compliance rules", alone, in a list and every time', async () => {
  const pickReasonShown = await shown();
  for (const [old, want] of [
    ['Worca picks Thorough: it touches security or compliance requirements',
      'Worca picks Thorough: it touches security or compliance rules'],
    ['Worca picks Thorough: it touches payments and security or compliance requirements',
      'Worca picks Thorough: it touches payments and security or compliance rules'],
    ['Worca picks Thorough: it touches security or compliance requirements and a data migration, and its size is not known',
      'Worca picks Thorough: it touches security or compliance rules and a data migration, and its size is not known'],
    ['security or compliance requirements; security or compliance requirements',
      'security or compliance rules; security or compliance rules'],
  ]) {
    assert.equal(pickReasonShown(old), want, old);
    assert.equal(pickReasonShown(old), want, `${old}: the same on a second call`);
    assert.equal(pickReasonShown(want), want, `${want}: the new words stay as they are`);
  }
});

test('pickReasonShown also cuts the count, as stripPickCount does', async () => {
  const pickReasonShown = await shown();
  for (const [reason, want] of [
    ['Worca picks Balanced: it touches nothing sensitive, about 4 requirements', 'Worca picks Balanced: it touches nothing sensitive'],
    ['Worca picks Lean: about 4 requirements in one part (the server), no screen', 'Worca picks Lean: in one part (the server), no screen'],
    ['Worca picks Lean: about 1 criterion, nothing sensitive, no screen', 'Worca picks Lean: nothing sensitive, no screen'],
  ]) assert.equal(pickReasonShown(reason), want, reason);
});

test('R-arch-7 pickReasonShown: a text with no old fragment and no count comes back unchanged; anything else reads ""', async () => {
  const pickReasonShown = await shown();
  for (const text of ['Worca picks Thorough: it touches payments', 'Worca picks Thorough: it touches security or compliance rules',
    'the security requirements', 'compliance requirements', 'a requirement would have to change', '']) {
    assert.equal(pickReasonShown(text), text, JSON.stringify(text));
  }
  for (const v of [undefined, null, 0, 3, true, {}, ['security or compliance requirements']]) assert.equal(pickReasonShown(v), '', String(v));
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

// ── Slice 12 (H1-H6, H9, D1): the one source of the words, by a boolean ────────────────────────────────────────────────
const TIP = 'Story criteria: what must be true for this story to be done.';

test('D1: NEW_WORDS also holds the name, the Start button and the H6 tooltip', async () => {
  const { NEW_WORDS } = await load();
  assert.equal(NEW_WORDS.name, 'Story criteria');
  assert.equal(NEW_WORDS.start, 'Start shaping');
  assert.equal(NEW_WORDS.tip, TIP);
  assert.ok(Object.isFrozen(NEW_WORDS));
});

test('D1: criteriaWords(true) gives the new words, criteriaWords(false) today\'s words exactly; both frozen', async () => {
  const W = await load();
  assert.equal(typeof W.criteriaWords, 'function', 'stored-words.mjs exports criteriaWords');
  assert.deepEqual({ ...W.criteriaWords(true) },
    { name: 'Story criteria', lower: 'story criteria', one: 'criterion', many: 'criteria', start: 'Start shaping', tip: TIP });
  assert.deepEqual({ ...W.criteriaWords(false) },
    { name: 'Requirements', lower: 'requirements', one: 'requirement', many: 'requirements', start: 'Start requirements', tip: '' });
  assert.ok(Object.isFrozen(W.criteriaWords(true)));
  assert.ok(Object.isFrozen(W.criteriaWords(false)));
  assert.equal(W.criteriaWords(true).tip, W.NEW_WORDS.tip, 'the tip is read from NEW_WORDS');
  assert.equal(W.criteriaWords(true).start, W.NEW_WORDS.start, 'the Start label is read from NEW_WORDS');
  assert.deepEqual({ ...W.criteriaWords() }, { ...W.criteriaWords(false) }, 'no argument reads off');
});

test('D1: criteriaCount: "1 criterion" / "{n} criteria" on, today\'s "1 requirement" / "{n} requirements" off', async () => {
  const W = await load();
  assert.equal(typeof W.criteriaCount, 'function', 'stored-words.mjs exports criteriaCount');
  assert.deepEqual([0, 1, 2, 29].map((n) => W.criteriaCount(n, true)), ['0 criteria', '1 criterion', '2 criteria', '29 criteria']);
  assert.deepEqual([0, 1, 2, 29].map((n) => W.criteriaCount(n, false)), ['0 requirements', '1 requirement', '2 requirements', '29 requirements']);
});

test('D1: criteriaCount reads a non-integer count as 0, in both wordings', async () => {
  const W = await load();
  for (const v of [undefined, null, 2.5, Number.NaN, '3', Infinity]) {
    assert.equal(W.criteriaCount(v, true), '0 criteria', String(v));
    assert.equal(W.criteriaCount(v, false), '0 requirements', String(v));
  }
});

test('D1: never "criterions": no count from 0 to 100 and no word set holds it', async () => {
  const W = await load();
  for (let n = 0; n <= 100; n += 1) assert.doesNotMatch(`${W.criteriaCount(n, true)} ${W.criteriaCount(n, false)}`, /criterions|requirementss/i, String(n));
  assert.doesNotMatch(JSON.stringify([W.criteriaWords(true), W.criteriaWords(false), W.NEW_WORDS]), /criterions/i);
});

// ── Slice 17 (R-arch-4, D1, D2): the Prototype step's stored no-screens skip line ──────────────────────────────────────
test('R-qa-7: the old Prototype skip line comes out in the criteria words, and every other sentence unchanged', async () => {
  const { rewordStored } = await load();
  const { SKIP_LINES, skipLine } = await import('../src/shared/shape/prototype.mjs');
  const OLD = 'Prototype skipped · no screen requirements';
  const NEW = 'Prototype skipped · no criteria with a screen';
  // D2: the two literals are the writer's own, so they cannot drift.
  assert.equal(SKIP_LINES['no-screens'], OLD);
  assert.equal(skipLine('no-screens', { criteria: true }), NEW);
  for (const [old, want] of [[OLD, NEW], [`${OLD}.`, `${NEW}.`]]) {
    assert.equal(rewordStored(old), want, old);
    assert.equal(rewordStored(old), want, `${old}: the same on a second call`);
    assert.equal(rewordStored(want), want, `${want}: the new words stay as they are`);
  }
  // Anchored to the whole sentence: the bare ` · ` segment, a longer text and the other skip lines stay.
  for (const text of ['no screen requirements', 'no screen requirements.', `${OLD} today`, `Ann wrote ${OLD}`, `Run 3 · ${OLD}`,
    SKIP_LINES.lean, SKIP_LINES['design-off'], SKIP_LINES.person, `${SKIP_LINES.lean}.`]) {
    assert.equal(rewordStored(text), text, JSON.stringify(text));
  }
});
