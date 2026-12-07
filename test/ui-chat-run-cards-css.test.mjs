// test/ui-chat-run-cards-css.test.mjs — the part of the runs a chat follows (chat flow plan C11, C12): where it sits in
// parts.json, tokens only, the group with no outline, the run's card, its cells and their breath, the wait mark and the
// avatars' family tints (the status line's thirteen pairs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { cssRules } from './helpers/css-rules.mjs';
import { SIDEBAR_PIECES, SHADOW_PIECES, cutPiece } from '../tools/extension-css.mjs';

const part = readFileSync('ui/public/chat/chat-run-cards.css', 'utf8');
const style = readStyleCss();
const RULES = cssRules(part);
const body = (sel, media = '') => {
  const r = RULES.find((x) => x.sel === sel && x.media === media);
  assert.ok(r, `${sel} ${media}`);
  return r.body;
};
const has = (b, decl) => assert.match(b, new RegExp(`(?:^|;)${decl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')};`), decl);

test('css: right after chat-widgets.css (card-nesting.css stays last), a plain first comment, a final newline, outside the extension', () => {
  const list = JSON.parse(readFileSync('ui/public/parts.json', 'utf8')).css;
  assert.equal(list.indexOf('chat/chat-run-cards.css'), list.indexOf('chat/chat-widgets.css') + 1);
  assert.equal(list.at(-1), 'chat/card-nesting.css');
  assert.ok(part.startsWith('/* ') && !part.startsWith('/* ---'), 'a plain comment: no section heading of its own');
  assert.ok(part.endsWith('}\n'));
  assert.ok(style.includes(part.trim()), 'assembled into style.css');
  for (const p of [...SIDEBAR_PIECES, ...SHADOW_PIECES]) {
    const rules = cutPiece(style, p).text.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal(rules.includes('.chat-run-'), false, `not in the extension's ${p.name} piece`);
  }
});

test('css: tokens only; no shadow, no left edge, no !important', () => {
  const bare = part.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|(?<![\w-])(?:white|black|transparent|currentColor)(?![\w-])|!important|box-shadow|border-left/i);
  for (const r of RULES) {
    for (const m of r.body.matchAll(/(?:^|;)\s*(color|background|border(?:-(?!radius)[a-z]+)?|outline)\s*:\s*([^;]+)/g)) {
      assert.match(m[2], /var\(--|^(?:none|0|inherit)\b|^\d+px solid var\(--/, `${r.sel} ${m[1]}:${m[2]}`);
    }
  }
  // The group's dotted outline left (owner, 2026-12-07): no dotted line and no outline token in the part, no 20px corner.
  assert.doesNotMatch(bare, /dotted|--group-line|--r-xl/);
  assert.doesNotMatch(style.match(/:root\{[^}]*\}/)[0], /--r-xl:/);
});

test('css: the group has no outline, corner or fill; space sets the runs apart (10px in, 18px under, 8px between its cards); its head names the run', () => {
  const g = body('.chat-run-group');
  for (const d of ['padding:10px 10px 18px', 'gap:8px', 'flex-direction:column']) has(g, d);
  assert.doesNotMatch(g, /border|outline|background|box-shadow/, 'no line, no corner, no fill: space alone sets a run apart');
  has(body('.chat-run-group-head'), 'padding:2px 4px 0 16px');
  // No project line: a chat works in one project, so the head is the title and the fold.
  assert.ok(!RULES.some((r) => /\.chat-run-group-project\b/.test(r.sel)), 'no project line rule');
  // The title's first line (20px) sits on the 28px fold's centre line: 4px down from the head's top.
  has(body('.chat-run-group-names'), 'padding-top:4px');
  // The title takes two lines at most, then an ellipsis.
  const title = body('.chat-run-group-title');
  for (const d of ['font-size:15px', 'line-height:20px', 'font-weight:600', 'display:-webkit-box', '-webkit-box-orient:vertical',
    '-webkit-line-clamp:2', 'overflow:hidden', 'overflow-wrap:anywhere', 'margin:0']) has(title, d);
  assert.doesNotMatch(title, /white-space:nowrap/, 'not held to one line');
  has(body('.chat-run-group > .chat-widget'), 'margin:0');
});

test('css: the run\'s card is a widget card: --panel, 1px --line-2, the 12px corner on its bare rule, 14px 16px, 12px apart', () => {
  const c = body('.chat-run-card');
  for (const d of ['background:var(--panel)', 'border:1px solid var(--line-2)', 'border-radius:var(--r-lg)', 'padding:14px 16px', 'gap:12px']) has(c, d);
  const words = body('.chat-run-words');
  for (const d of ['font-size:12px', 'line-height:16px', 'color:var(--ink-2)', 'white-space:nowrap']) has(words, d);
  has(body('.chat-run-word'), 'font-weight:600');
  has(body('.chat-run-word[data-tone="ask"]'), 'color:var(--amber-ink)');
  has(body('.chat-run-word[data-tone="done"]'), 'color:var(--green-ink)');
  has(body('.chat-run-word[data-tone="failed"]'), 'color:var(--red-ink)');
  const time = body('.chat-run-time');
  for (const d of ['font-size:11px', 'font-variant-numeric:tabular-nums']) has(time, d);
  has(body('.chat-run-head > .status-dot'), 'margin-top:4px');
});

test('css: in a card the run page\'s status line is one type step smaller: the bubble\'s name 12px, the names and the footer 11px', () => {
  assert.match(body('.chat-run-line .rl-nm'), /^font-size:12px;?$/);
  assert.match(body('.chat-run-line .rl-name,.chat-run-line .rl-foot'), /^font-size:11px;?$/);
  const rl = cssRules(readFileSync('ui/public/runs/run-line.css', 'utf8'));
  const size = (sel) => rl.find((r) => r.sel === sel && !r.media).body.match(/font-size:(\d+)px/)[1];
  assert.deepEqual([size('.rl-nm'), size('.rl-name'), size('.rl-foot')], ['13', '12', '12'], 'the run page keeps its own');
});

test('css: the cells are 8px with --r-xs; a work cell breathes and stands still under reduced motion', () => {
  const cell = body('.chat-cell');
  for (const d of ['height:8px', 'border-radius:var(--r-xs)']) has(cell, d);
  for (const [state, tok] of [['done', 'green'], ['work', 'blue'], ['wait', 'amber'], ['failed', 'red']]) {
    has(body(`.chat-cell[data-state="${state}"]`), `background:var(--${tok})`);
  }
  assert.match(body('.chat-cell[data-state="work"]'), /animation:chat-cell-breathe [^;]* infinite/);
  assert.match(part, /@keyframes chat-cell-breathe\{0%,100%\{opacity:1;\}50%\{opacity:\.5;\}\}/, 'its opacity only');
  assert.match(body('.chat-cell[data-state="work"]', '@media (prefers-reduced-motion:reduce)'), /^animation:none;?$/);
});

test('css: the wait mark is a 24px circle ("?" on amber, "!" on red, else --field); the avatar a 24px circle in the step\'s tint', () => {
  const dot = body('.chat-run-wait-dot');
  for (const d of ['width:24px', 'height:24px', 'border-radius:50%', 'background:var(--field)']) has(dot, d);
  has(body('.chat-run-wait-dot[data-kind="ask"]'), 'background:var(--amber-bg)');
  has(body('.chat-run-wait-dot[data-kind="failed"]'), 'background:var(--red-bg)');
  for (const d of ['font-size:11px', 'line-height:16px', 'font-weight:600']) has(body('.chat-run-wait-title'), d);
  const ava = body('.chat-run-ava');
  for (const d of ['width:24px', 'height:24px', 'border-radius:50%']) has(ava, d);
  has(body('.chat-run-agent.is-idle'), 'opacity:.5');
  // The status line's thirteen pairs, by family: the same tokens on .chat-run-ava as on .rl-ava.
  const rl = cssRules(readFileSync('ui/public/runs/run-line.css', 'utf8'));
  const tints = (rules, cls) => Object.fromEntries(rules.filter((r) => r.sel.startsWith(`${cls}.h-`) && !r.media)
    .map((r) => [r.sel.slice(cls.length + 3), r.body.replace(/;$/, '')]));
  const want = tints(rl, '.rl-ava');
  assert.equal(Object.keys(want).length, 13);
  assert.deepEqual(tints(RULES, '.chat-run-ava'), want);
});

test('css: the result and the more line are 11px --ink-2 lines; the result\'s row is its action alone, at the right', () => {
  for (const sel of ['.chat-run-result', '.chat-run-more']) {
    has(body(sel), 'font-size:11px');
    has(body(sel), 'color:var(--ink-2)');
  }
  has(body('.chat-run-file-more'), 'color:var(--ink-3)');
  // No words beside the action, and no line that names a folded group's widgets.
  has(body('.chat-run-result'), 'justify-content:flex-end');
  for (const gone of ['chat-run-result-text', 'chat-run-sum']) {
    assert.ok(!RULES.some((r) => r.sel.includes(gone)), `no ${gone} rule`);
  }
});
