// test/shape-follow-ups.test.mjs — Shaper small runs, slice 17 (R-po-6, R-sec-2): src/shared/shape/follow-ups.mjs, the
// pure follow-ups of a feature: which Verifier notes are on Later, how their text goes into a pull request body as inert
// plain text, the block, its size limit and the "not listed" warning.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Imported per test, so each behaviour fails on its own while the module is missing.
const load = () => import('../src/shared/shape/follow-ups.mjs');

const AT = '2026-11-27T14:02:00.000Z';
const LATER = { answer: 'later', by: 'ann', at: AT };
const FIX = { answer: 'fix', by: 'ann', at: AT };
const ACK = { by: 'ann', at: AT };
/** A stored Verifier check whose notes are `texts` (ids note-1…), answered by `noteAnswers` and `acks`. */
const check = (texts, { noteAnswers, acks } = {}) => ({ round: 1, state: 'clean',
  result: { held: [], gaps: [], findings: texts.map((text, i) => ({ id: `note-${i + 1}`, text })) },
  ...(noteAnswers ? { noteAnswers } : {}), ...(acks ? { acks } : {}) });
const HOSTILE = '<img src=x onerror=alert(1)>';
const HOSTILE_ESCAPED = '\\<img src\\=x onerror\\=alert\\(1\\)\\>';
/** Every ASCII punctuation character with a backslash before it. */
const escaped = (s) => s.replace(/[!-/:-@[-`{-~]/g, '\\$&');
const JOINER = '\u2060';
const ITEM_MORE = /^- and (\d+) more on the feature's Ship card$/;

// ── followUpsOf (D1) ────────────────────────────────────────────────────────────
test('followUpsOf is empty for no record, no checks and malformed findings, and never throws', async () => {
  const { followUpsOf } = await load();
  for (const verify of [null, undefined, {}, { checks: null }, { checks: 'x' }, { checks: [null, 1, {}, { result: null }] },
    { checks: [{ result: { findings: 'x' }, noteAnswers: { 'note-1': LATER } }] },
    { checks: [{ result: { findings: [null, 5, { id: 'note-1' }, { id: 'note-2', text: '' }, { id: 'note-3', text: 7 }] },
      noteAnswers: { 'note-1': LATER, 'note-2': LATER, 'note-3': LATER } }] }]) {
    assert.deepEqual(followUpsOf(verify), [], JSON.stringify(verify) ?? 'undefined');
  }
});

test('R-po-6: followUpsOf gives one note on Later its text', async () => {
  const { followUpsOf } = await load();
  assert.deepEqual(followUpsOf({ checks: [check(['the import test takes 40 s'], { noteAnswers: { 'note-1': LATER } })] }),
    ['the import test takes 40 s']);
});

test('R-qa-7: a text on Later in check 1 and again in check 2 is one follow-up', async () => {
  const { followUpsOf } = await load();
  const one = check(['no retry'], { noteAnswers: { 'note-1': LATER } });
  assert.deepEqual(followUpsOf({ checks: [one, { ...one, round: 2 }] }), ['no retry']);
});

test('R-qa-7: followUpsOf keeps check order, then note order', async () => {
  const { followUpsOf } = await load();
  const verify = { checks: [
    check(['b', 'a'], { noteAnswers: { 'note-2': LATER, 'note-1': LATER } }),
    check(['c', 'a', 'd'], { noteAnswers: { 'note-3': LATER, 'note-1': LATER, 'note-2': LATER } }),
  ] };
  assert.deepEqual(followUpsOf(verify), ['b', 'a', 'c', 'd']);
});

test('followUpsOf leaves out Accept, Fix now and unanswered notes', async () => {
  const { followUpsOf } = await load();
  const verify = { checks: [check(['accepted', 'fixed', 'open', 'later'],
    { acks: { 'note-1': ACK }, noteAnswers: { 'note-2': FIX, 'note-4': LATER } })] };
  assert.deepEqual(followUpsOf(verify), ['later']);
});

test('followUpsOf reads only own answers: an inherited key or a __proto__ id gives no follow-up', async () => {
  const { followUpsOf } = await load();
  const inherited = { checks: [{ result: { findings: [{ id: 'note-1', text: 'x' }, { id: '__proto__', text: 'y' }] },
    noteAnswers: Object.create({ 'note-1': LATER, answer: 'later' }) }] };
  assert.deepEqual(followUpsOf(inherited), []);
});

// ── prPlainText (D18) ───────────────────────────────────────────────────────────
test('R-sec-2: a note containing <img onerror=…> goes into the body as escaped literal text', async () => {
  const { prPlainText } = await load();
  assert.equal(prPlainText(HOSTILE), HOSTILE_ESCAPED);
});

test('prPlainText escapes every ASCII punctuation character once: math, rules, ordered lists and backslashes', async () => {
  const { prPlainText } = await load();
  assert.equal(prPlainText('$x$'), '\\$x\\$');
  assert.equal(prPlainText('--- ').trim(), '\\-\\-\\-');
  assert.equal(prPlainText('1. x'), '1\\. x');
  assert.equal(prPlainText('\\<'), '\\\\\\<');
  const all = '!"#$%&\'()*+,-./:;<=>?[\\]^_`{|}~';
  assert.equal(prPlainText(all), [...all].map((c) => (c === '@' ? '\\@\u2060' : `\\${c}`)).join(''));
  assert.equal(prPlainText('a & b'), 'a \\& b', 'no HTML entity');
});

test('R-sec-2: prPlainText makes a closing reference inert, so merging closes no issue', async () => {
  const { prPlainText } = await load();
  const out = prPlainText('Fixes GH-12');
  assert.equal(out, 'Fixes issue 12');
  assert.ok(!out.includes('GH-12'));
  assert.equal(prPlainText('Fixes #12'), 'Fixes issue 12');
});

test('R-sec-2: a closing keyword before an issue or pull URL is made inert in the body, not in commit messages', async () => {
  const { prPlainText } = await load();
  for (const tail of ['issues/3', 'pull/4']) {
    assert.equal(prPlainText(`Fixes https://github.com/acme/app/${tail}`), escaped(`Fixes issue at https://github.com/acme/app/${tail}`), tail);
  }
  // A URL with no closing keyword before it only gets its punctuation escaped.
  assert.equal(prPlainText('see https://github.com/acme/app/issues/3'), escaped('see https://github.com/acme/app/issues/3'));
  const { inertClosingRefs } = await import('../src/shared/closing-refs.mjs');
  assert.equal(inertClosingRefs('Fixes https://github.com/acme/app/issues/3'), 'Fixes https://github.com/acme/app/issues/3');
});

test('R-sec-2: an @org/team mention gets a word joiner after the escaped @, so it mentions no one', async () => {
  const { prPlainText } = await load();
  assert.equal(prPlainText('ask @org/team'), `ask \\@${JOINER}org\\/team`);
});

test('prPlainText collapses whitespace and line breaks to one space', async () => {
  const { prPlainText } = await load();
  assert.equal(prPlainText('a\n\nb\tc   d\r\ne'), 'a b c d e');
});

// ── followUpsBlock (D20) ────────────────────────────────────────────────────────
test('followUpsBlock is empty for no follow-up or a non-array', async () => {
  const { followUpsBlock } = await load();
  for (const input of [[], null, undefined, 'a', { length: 1 }]) assert.equal(followUpsBlock(input), '', JSON.stringify(input) ?? 'undefined');
});

test('R-po-6: followUpsBlock is the "Follow-ups:" list, one line per follow-up', async () => {
  const { followUpsBlock, FOLLOW_UPS_HEAD } = await load();
  assert.equal(FOLLOW_UPS_HEAD, 'Follow-ups:');
  assert.equal(followUpsBlock(['a', 'b']), 'Follow-ups:\n- a\n- b');
});

test('R-sec-2: followUpsBlock writes each item as plain text, a multi-line note on its one line', async () => {
  const { followUpsBlock } = await load();
  assert.equal(followUpsBlock([HOSTILE, 'one\n- two']), `Follow-ups:\n- ${HOSTILE_ESCAPED}\n- one \\- two`);
});

test('R-qa-9: 100 long follow-ups stay within FOLLOW_UPS_MAX_CHARS and end with how many more are on the Ship card', async () => {
  const { followUpsBlock, FOLLOW_UPS_MAX_CHARS } = await load();
  assert.equal(FOLLOW_UPS_MAX_CHARS, 8000);
  const items = Array.from({ length: 100 }, (_, i) => `${String(i).padStart(3, '0')}${'x'.repeat(297)}`);
  const block = followUpsBlock(items);
  assert.ok(block.length <= FOLLOW_UPS_MAX_CHARS, `${block.length} characters`);
  const lines = block.split('\n');
  assert.equal(lines[0], 'Follow-ups:');
  const more = ITEM_MORE.exec(lines.at(-1));
  assert.ok(more, lines.at(-1));
  const listed = lines.slice(1, -1);
  assert.ok(listed.length > 0);
  assert.deepEqual(listed, items.slice(0, listed.length).map((t) => `- ${t}`), 'the first ones, whole');
  assert.equal(listed.length + Number(more[1]), 100);
});

test('followUpsBlock takes its own size limit', async () => {
  const { followUpsBlock } = await load();
  const block = followUpsBlock(Array.from({ length: 10 }, () => 'y'.repeat(40)), { maxChars: 200 });
  assert.ok(block.length <= 200, `${block.length} characters`);
  assert.match(block.split('\n').at(-1), ITEM_MORE);
});

// ── J8: the pull request's side of the answer words (D5, R-arch-10) ─────────────
test('J8: the Follow-ups list names each note by its text with no answer word; "follow-up" is the singular of its heading', async () => {
  const { followUpsOf, followUpsBlock, FOLLOW_UPS_HEAD } = await load();
  const A = await import('../src/shared/shape/note-answers.mjs');
  assert.equal(typeof A.noteResultWord, 'function', 'note-answers.mjs exports noteResultWord');
  const verify = { checks: [check(['kept as it is', 'no retry', 'built now'],
    { acks: { 'note-1': ACK }, noteAnswers: { 'note-2': LATER, 'note-3': FIX } })] };
  const block = followUpsBlock(followUpsOf(verify));
  assert.equal(block, 'Follow-ups:\n- no retry', 'byte for byte as before: the heading and the note, nothing else');
  assert.equal(FOLLOW_UPS_HEAD, 'Follow-ups:', 'the heading is unchanged');
  assert.equal(A.NOTE_ANSWERS.later.done, 'follow-up');
  assert.equal(`${A.noteResultWord({ ack: null, answer: 'later' })}s:`, FOLLOW_UPS_HEAD.toLowerCase(), 'the card\'s word is the heading\'s singular');
  for (const word of [...Object.values(A.NOTE_ANSWERS).map((a) => a.label), A.FIX_RUN_ADDED, A.NOTE_ANSWERS.accept.done, A.NOTE_ANSWERS.fix.done]) {
    assert.ok(word && !block.includes(word), `no answer word in the body: ${word}`);
  }
});

// ── the warning (D7) and the withheld line (D4) ────────────────────────────────
test('followUpsNotListed names where, and each follow-up in plain text', async () => {
  const { followUpsNotListed, FOLLOW_UPS_NOT_LISTED } = await load();
  const warning = followUpsNotListed('slice 3', ['a', 'b']);
  assert.equal(warning, 'slice 3: follow-ups not listed in its pull request: a; b');
  assert.ok(FOLLOW_UPS_NOT_LISTED.length > 0 && warning.includes(FOLLOW_UPS_NOT_LISTED));
  assert.ok(followUpsNotListed('the one pull request', [HOSTILE]).endsWith(`: ${HOSTILE}`), 'unescaped, so a person can copy it');
});

test('the withheld line says a follow-up may hold a secret and where to read it', async () => {
  const { WITHHELD_FOLLOW_UP } = await load();
  assert.equal(WITHHELD_FOLLOW_UP, "A follow-up is withheld here: it may hold a secret. It is on the feature's Ship card.");
});

test('R-arch-10: REST_PR_FORGES lives in src/core/forge.mjs: Azure, Bitbucket, Bitbucket Server and the Gitea family, whose PR bodies Ship cannot edit', async () => {
  const { REST_PR_FORGES } = await import('../src/core/forge.mjs');
  assert.ok(REST_PR_FORGES instanceof Set, 'forge.mjs exports REST_PR_FORGES');
  assert.deepEqual([...REST_PR_FORGES].sort(), ['azure', 'bitbucket', 'bitbucket-server', 'codeberg', 'forgejo', 'gitea']);
});
