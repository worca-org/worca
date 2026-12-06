// test/ui-chat-widgets-css.test.mjs — the part of a chat's widgets (plan 02 C6, 02-2a2; the chip and the sheet, 02-3):
// where it sits in parts.json, tokens only, the column's width and top, the card's look and its rise, the sheet over
// the page and the chip above the message box.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { cssRules } from './helpers/css-rules.mjs';
import { SIDEBAR_PIECES, SHADOW_PIECES, cutPiece } from '../tools/extension-css.mjs';
import { WIDGETS_COLUMN_W } from '../ui/public/chat/widgets-layout.mjs';

const BANNER = '/* ---------- Chat: widgets ---------- */';
const part = readFileSync('ui/public/chat/chat-widgets.css', 'utf8');
const style = readStyleCss();
const RULES = cssRules(part);
const body = (sel, media = '') => {
  const r = RULES.find((x) => x.sel === sel && x.media === media);
  assert.ok(r, `${sel} ${media}`);
  return r.body;
};

test('css: the part is listed before card-nesting.css and after composer-bar.css, opens with its banner, is outside both extension slices', () => {
  const list = JSON.parse(readFileSync('ui/public/parts.json', 'utf8')).css;
  const at = list.indexOf('chat/chat-widgets.css');
  assert.ok(at > list.indexOf('chat/composer-bar.css'), 'after composer-bar.css');
  assert.ok(at < list.indexOf('chat/card-nesting.css'), 'before card-nesting.css');
  assert.equal(list.at(-1), 'chat/card-nesting.css', 'card-nesting.css stays last');
  assert.ok(at > list.indexOf('design/design.css'), 'not between chat-moments.css and design/design.css');
  assert.ok(part.startsWith(`${BANNER}\n`), 'opens with its banner');
  assert.ok(part.endsWith('}\n'), 'ends with a newline');
  assert.ok(style.includes(part.trim()), 'assembled into style.css');
  for (const p of [...SIDEBAR_PIECES, ...SHADOW_PIECES]) {
    assert.equal(cutPiece(style, p).text.includes('.chat-widget'), false, `not in the extension's ${p.name} piece`);
  }
});

test('css: tokens only, no left edge, no !important', () => {
  const bare = part.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|(?<![\w-])(?:white|black)(?![\w-])|!important/i);
  assert.doesNotMatch(bare, /border-left/);
  for (const r of RULES) {
    for (const m of r.body.matchAll(/(?:^|;)\s*(color|background|border(?:-[a-z]+)?|outline)\s*:\s*([^;]+)/g)) {
      assert.match(m[2], /var\(--|^(?:none|0|inherit)\b|^\d+px (?:solid) var\(--/, `${r.sel} ${m[1]}:${m[2]}`);
    }
  }
});

test('css: the column is 336px, the same as WIDGETS_COLUMN_W; its insets are the canvas\'s: the head\'s 52px plus 4, 12px, 10px between groups', () => {
  const col = body('.chat-widgets');
  assert.match(col, new RegExp(`(?:^|;)flex:0 0 ${WIDGETS_COLUMN_W}px;`));
  assert.match(col, new RegExp(`(?:^|;)width:${WIDGETS_COLUMN_W}px;`));
  assert.match(col, /(?:^|;)display:none;/, 'hidden unless the page says column');
  assert.match(body('.chat-page[data-widgets="column"] .chat-widgets'), /^display:flex;?$/);
  const head = style.match(/\.chat-head\{[^}]*\}/)[0];
  const h = Number(head.match(/height:(\d+)px/)[1]);
  assert.equal(h, 52);
  assert.match(col, new RegExp(`(?:^|;)padding:${h + 4}px 12px 12px 0;`));
  assert.match(col, /(?:^|;)gap:10px;/);
  assert.match(col, /(?:^|;)overflow-y:auto;/);
  assert.match(col, /(?:^|;)background:var\(--panel\);/);
});

test('css: the card', () => {
  const card = body('.chat-widget');
  assert.match(card, /(?:^|;)background:var\(--panel\);/);
  assert.match(card, /(?:^|;)border:1px solid var\(--line-2\);/);
  assert.match(card, /(?:^|;)border-radius:var\(--r-lg\);/, 'chat flow C11: every card in the column takes the 12px corner');
  assert.match(card, /(?:^|;)margin:0 10px;/, 'a loose card is as wide as one inside a run group\'s outline');
  assert.match(card, /(?:^|;)padding:12px 16px 8px;/);
  assert.equal(RULES.some((r) => /box-shadow/.test(r.body) && !r.sel.includes('[data-widgets-sheet="open"]')), false,
    'no shadow (the sheet\'s own float is its only one)');
  const title = body('.chat-widget-title');
  assert.match(title, /(?:^|;)font-size:var\(--fs-body\);/);
  assert.match(title, /(?:^|;)font-weight:600;/);
  assert.match(title, /(?:^|;)margin:0;/);
  assert.match(body('.chat-widget-sub'), /(?:^|;)font-size:var\(--fs-meta\);/);
  assert.match(body('.chat-widget-row'), /(?:^|;)grid-template-columns:16px minmax\(0,1fr\) auto;/);
  assert.match(body('.chat-widget-row'), /(?:^|;)min-height:32px;/);
  assert.match(body('button.chat-widget-row'), /margin-inline:-8px;/);
  assert.match(body('.chat-widget-hide'), /(?:^|;)opacity:0;/, 'the × shows on hover and focus');
  assert.match(body('.chat-widget:hover .chat-widget-hide,.chat-widget-hide:focus-visible'), /^opacity:1;?$/);
  assert.match(body('.chat-widget-hide', '@media (pointer:coarse)'), /^opacity:1;?$/, '…and always on a touch screen');
  assert.match(body('button.chat-widget-row', '@media (pointer:coarse)'), /min-height:40px;/);
  assert.match(body('.chat-widget-fold:focus-visible'), /outline:2px solid var\(--ink\);/);
});

test('css: a new card rises as a chat row does; reduced motion stops the rise', () => {
  assert.match(body('.chat-widget[data-enter]'), /^animation:wr-rise \.2s cubic-bezier\(\.2,\.7,\.3,1\) both;?$/);
  assert.match(style, /@keyframes wr-rise\{/, 'the chat rows\' keyframes');
  assert.match(body('.chat-widget[data-enter]', '@media (prefers-reduced-motion:reduce)'), /^animation:none;?$/);
});

test('css: the sheet floats with --shadow-sheet and a scrim', () => {
  const SHEET = '.chat-page[data-widgets-sheet="open"] .chat-widgets';
  const sheet = body(SHEET);
  assert.match(sheet, /(?:^|;)display:flex;/, 'the same aside, shown');
  assert.match(sheet, /(?:^|;)position:absolute;/);
  assert.match(sheet, /(?:^|;)top:0;/);
  assert.match(sheet, /(?:^|;)right:0;/, 'from the right');
  assert.match(sheet, /(?:^|;)bottom:0;/);
  assert.match(sheet, /(?:^|;)z-index:6;/, 'over the scrim, as the Chats overlay');
  // Its float sits on the aside while it is a dialog: ui-design-language's "no resting shadow" bans box-shadow on every
  // .chat-widget* rule, and its A2 row lets a floating token only on a floating selector (a dialog).
  assert.match(body('.chat-page[data-widgets-sheet="open"] > [data-chat-widgets][role="dialog"]'), /^box-shadow:var\(--shadow-sheet\);?$/);
  assert.doesNotMatch(sheet, /box-shadow/);
  assert.match(sheet, /(?:^|;)padding:16px;/, 'over the head: no 64px top');
  assert.match(body('.chat-widgets-scrim'), /^display:none;?$/, 'no scrim unless the sheet is open');
  const scrim = body('.chat-page[data-widgets-sheet="open"] .chat-widgets-scrim:not([hidden])');
  assert.match(scrim, /(?:^|;)display:block;/);
  assert.match(scrim, /(?:^|;)position:absolute;/);
  assert.match(scrim, /(?:^|;)inset:0;/);
  assert.match(scrim, /(?:^|;)z-index:5;/);
  assert.match(scrim, /(?:^|;)background:var\(--scrim-soft\);/);
  // The sheet rule outranks the column's display:none and comes after the column's own rule.
  const at = (sel) => RULES.findIndex((r) => r.sel === sel && r.media === '');
  assert.ok(at(SHEET) > at('.chat-page[data-widgets="column"] .chat-widgets'));
});

test('css: the chip is capped at the text column', () => {
  const chip = body('.chat-widgets-chip');
  assert.match(chip, /(?:^|;)width:100%;/);
  assert.match(chip, /(?:^|;)max-width:var\(--ask-col-max\);/, 'the composer box\'s and the queue\'s cap');
  assert.match(chip, /(?:^|;)margin:0 auto 6px;/, 'centred above the queue, as the queue sits above the box');
  assert.match(chip, /(?:^|;)display:flex;/);
  const open = body('.chat-widgets-chip-open');
  assert.match(open, /(?:^|;)min-width:0;/);
  assert.match(open, /(?:^|;)min-height:32px;/);
  assert.match(open, /(?:^|;)border:1px solid var\(--line-2\);/);
  assert.match(open, /(?:^|;)border-radius:var\(--r-md\);/);
  assert.match(open, /(?:^|;)background:var\(--panel\);/);
  assert.match(body('.chat-widgets-chip-open:focus-visible'), /outline:2px solid var\(--ink\);/);
  const title = body('.chat-widgets-chip-title');
  assert.match(title, /(?:^|;)min-width:0;/);
  assert.match(title, /(?:^|;)text-overflow:ellipsis;/);
  assert.match(title, /(?:^|;)white-space:nowrap;/);
  assert.match(body('.chat-widgets-chip-more'), /(?:^|;)font-size:var\(--fs-meta\);/);
  assert.match(body('.chat-widgets-chip-mark:empty'), /^display:none;?$/);
  assert.match(body('.chat-widgets-head'), /^display:contents;?$/, 'an empty head slot adds no gap to the head\'s row');
  // The strip rides the dock's pointer rule: a direct child of the composer.
  assert.match(style, /\.chat-dock > \.ask-composer > \*\{pointer-events:auto;\}/);
});
