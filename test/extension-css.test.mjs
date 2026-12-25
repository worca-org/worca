import { test } from 'node:test';
import assert from 'node:assert/strict';
// test/extension-css.test.mjs — needs nothing but style.css. Class coverage, shadow CSS and colour literals live in
// test/extension-css-coverage.test.mjs, which imports the sidebar sources.
import { SIDEBAR_PIECES, SHADOW_PIECES, cutPiece, tokenMap, sidebarCss } from '../tools/extension-css.mjs';
import { readStyleCss, readStyleParts } from '../src/core/read-style-css.mjs';

const parts = readStyleParts();
test('every declared piece exists (a renamed part or rule fails here, not in a browser)', () => {
  for (const p of [...SIDEBAR_PIECES, ...SHADOW_PIECES]) assert.match(cutPiece(parts, p).text, /\{[^}]+\}/, p.name);
});

const SMALL_SHEET = new Map([['a.css', '.a{x:1;}\n.b .a{x:2;}\n@media print{\n  .c{x:3;}\n}\n.d{x:4;}\n'], ['b.css', '.e{x:5;}\n'], ['c.css', '.f{x:6;}\n']]);
const cutSmall = (piece) => cutPiece(SMALL_SHEET, { name: 'x', ...piece });

test('a piece is a whole part, a run of parts, one rule, or the rules between two others', () => {
  assert.equal(cutSmall({ file: 'b.css' }).text, '.e{x:5;}\n');
  assert.equal(cutSmall({ file: 'b.css', through: 'c.css' }).text, '.e{x:5;}\n.f{x:6;}\n');
  assert.equal(cutSmall({ file: 'a.css', through: 'b.css', from: '.d{' }).text, '.d{x:4;}\n.e{x:5;}\n');
  assert.equal(cutSmall({ file: 'a.css', rule: '@media print{' }).text, '@media print{\n  .c{x:3;}\n}\n');
  assert.equal(cutSmall({ file: 'a.css', from: '.b .a{', to: '.d{' }).text, '.b .a{x:2;}\n@media print{\n  .c{x:3;}\n}\n');
  assert.equal(cutSmall({ file: 'a.css', rule: '.a{' }).text, '.a{x:1;}\n');
  assert.equal(cutSmall({ file: 'c.css' }).start, SMALL_SHEET.get('a.css').length + SMALL_SHEET.get('b.css').length);
});

test('a missing part, a missing rule, a missing end or parts in the wrong order stop the build', () => {
  assert.throws(() => cutSmall({ file: 'gone.css' }), /part not found \(x\): gone\.css/);
  assert.throws(() => cutSmall({ file: 'a.css', through: 'gone.css' }), /part not found \(x\): gone\.css/);
  assert.throws(() => cutSmall({ file: 'c.css', through: 'b.css' }), /part not found \(x\): b\.css/);
  assert.throws(() => cutSmall({ file: 'a.css', rule: '.c{' }), /a\.css: rule not found \(x\): \.c\{/);
  assert.throws(() => cutSmall({ file: 'a.css', from: '.e{' }), /a\.css: rule not found \(x\): \.e\{/);
  assert.throws(() => cutSmall({ file: 'a.css', from: '.d{', to: '.a{' }), /a\.css: rule not found \(x\): \.a\{/);
  assert.throws(() => cutPiece(new Map([['a.css', '.a{x:1;']]), { name: 'x', file: 'a.css', rule: '.a{' }), /unbalanced rule \(x\)/);
});
test('the sidebar gets every :root token byte-for-byte, in source order, plus the rules the Ask look depends on', () => {
  const css = sidebarCss(parts, '');
  assert.deepEqual(tokenMap(css), tokenMap(readStyleCss()));
  for (const sel of ['textarea{', '.extras-pills{', '.extra-pill{', '.extra-pill-name{', '--hd-syntax-keyword', '@keyframes wr-rise',
    '.ask-composer-box{', '.chat-page .ask-composer-box{', '.chat-convo{', '.ask-user-bubble{', '.ask-error-line{', '.ask-answer-plain{',
    '.ask-attachment-pill{', '.ask-send,.ask-stop{', '.ask-chip.ask-chip-quote', '.pp-bar', ':root[data-theme="dark"]']) {
    assert.ok(css.includes(sel), sel);
  }
  const at = (s) => css.indexOf(s);
  assert.ok(at('.ask-composer-box{') < at('.chat-page .ask-composer-box{'), 'Chat P1 overrides come after the Ask base rules');
  // #943: the model button's engine name is styled, and the 400px sidebar drops it (else the scope label shrinks to nothing).
  assert.ok(css.includes('.ask-model-btn-engine{font-weight:500;'), 'the engine name\'s look');
  assert.match(css, /@media \(max-width:480px\)\{\s*\.chat-page \.ask-model-btn-engine\{display:none;\}\s*\}/, 'the sidebar hides the engine name');
});
