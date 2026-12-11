// test/ui-chat-run-cards-css.test.mjs — the part of the runs a chat follows (chat flow plan C11, C12; the square cards of
// the redesign, 2026-12-09): where it sits in parts.json, tokens only, grey scale with the one accent, the group with no
// outline and no head, the run's square card and its top row, the state in the large type, the status line in the cards'
// colours, the cells and their breath, the wait mark, the foot with its actions, the folded card and the avatars' family
// tints the live strip keeps (the status line's thirteen pairs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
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
/** A rule's body declares none of these properties (`border` is not `border-radius`, nor the `border-box` of a value). */
const lacks = (b, props, why) => assert.doesNotMatch(b, new RegExp(`(?:^|;)(?:${props.join('|')})(?:-(?!radius)[a-z-]+)?:`), why);
const noRule = (name, why) => assert.ok(!RULES.some((r) => r.sel.includes(name)), why || `no ${name} rule`);
/** The rules of the run group and its card: not the avatar's tints (the live strip's), the live strip or the head's label. */
const CARD_RULES = RULES.filter((r) => !/^\.chat-(?:run-ava|live-|head-live)/.test(r.sel));
/** A name on two lines at most (chat widgets fixes C12): clamped, broken anywhere, never held to one line. */
const CLAMP = ['display:-webkit-box', '-webkit-box-orient:vertical', '-webkit-line-clamp:2', 'line-clamp:2', 'overflow:hidden',
  'overflow-wrap:anywhere', 'min-width:0'];
const twoLines = (sel) => {
  for (const d of CLAMP) has(body(sel), d);
  assert.doesNotMatch(body(sel), /white-space:nowrap|text-overflow/, `${sel} is not held to one line`);
};

// Chat widgets fixes C13 (the look): a run's cards are one stack. The line is shaped as the Runs list draws a run under
// its chat (runs/running-redesign.css): an elbow on every docked card and a run-on while a shown docked card follows.
const ELBOW = '.chat-run-group > .chat-widget::before';
const ELBOW_FOLDED = '.chat-run-group > .chat-widget[data-folded]::before';
const RUN_ON = '.chat-run-group > .chat-widget:has(~ .chat-widget:not([hidden]))::after';
const RUN_ON_FOLDED = '.chat-run-group > .chat-widget[data-folded]:has(~ .chat-widget:not([hidden]))::after';
const STACK_SELS = [ELBOW, ELBOW_FOLDED, RUN_ON, RUN_ON_FOLDED];
// Under a coarse pointer a head with its × is 36px high and the name comes 6px down (chat-widgets.css): the line follows.
const COARSE = '@media (pointer:coarse)';
const HAS_X = ':has(> .chat-widget-head > .chat-widget-hide)';
const COARSE_SELS = [`.chat-run-group > .chat-widget${HAS_X}::before`, `.chat-run-group > .chat-widget[data-folded]${HAS_X}::before`,
  `.chat-run-group > .chat-widget${HAS_X}:has(~ .chat-widget:not([hidden]))::after`,
  `.chat-run-group > .chat-widget[data-folded]${HAS_X}:has(~ .chat-widget:not([hidden]))::after`];
const px = (b, prop) => {
  const m = b.match(new RegExp(`(?:^|;)${prop}:(-?\\d+)px;`));
  assert.ok(m, `${prop} in ${b}`);
  return Number(m[1]);
};
const wbody = (sel, media = '') => {
  const r = cssRules(readFileSync('ui/public/chat/chat-widgets.css', 'utf8')).find((x) => x.sel === sel && x.media === media);
  assert.ok(r, `${sel} ${media}`);
  return r.body;
};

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

test('css: tokens only; one drop shadow, the card\'s (--shadow-widget; the other shadow is a 3px ring of the card around the line\'s knob), no left edge, no !important', () => {
  const bare = part.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|(?<![\w-])(?:white|black|currentColor)(?![\w-])|!important/i);
  // No coloured left edge: the one left line is C13's 1px --line-2 stack line, drawn by the docked cards' pseudo-elements.
  const lefts = RULES.filter((r) => /(?:^|;)border-left/.test(r.body));
  assert.deepEqual(lefts.map((r) => r.sel), [ELBOW, RUN_ON], 'the elbow and the run-on draw the one left line');
  for (const r of lefts) {
    assert.match(r.body, /(?:^|;)border-left:1px solid var\(--line-2\);/, r.sel);
  }
  for (const r of RULES) {
    for (const m of r.body.matchAll(/(?:^|;)\s*(color|background(?:-color)?|border(?:-(?!radius)[a-z]+)?|outline)\s*:\s*([^;]+)/g)) {
      assert.match(m[2], /var\(--|^(?:none|0|inherit)\b|^\d+px solid var\(--/, `${r.sel} ${m[1]}:${m[2]}`);
    }
  }
  // One drop shadow, the cards' own token on the card's bare rule (the owner's call, 2026-12-10). Any other shadow is
  // `none`, or a ring with no offset and no blur in a token. The one ring is the card's own colour around the status
  // line's knob and its running dot (the run page draws the same ring, 2.5px, in run-line.css).
  const shadows = RULES.flatMap((r) => [...r.body.matchAll(/(?:^|;)box-shadow:([^;]+)/g)].map((m) => [r.sel, m[1]]));
  for (const [sel, v] of shadows) assert.match(v, /^(?:none|var\(--shadow-widget\)|0 0 0 \d+(?:\.\d+)?px var\(--[\w-]+\))$/, `${sel} box-shadow:${v}`);
  assert.deepEqual(shadows.filter(([, v]) => v !== 'none'),
    [['.chat-run-card', 'var(--shadow-widget)'], ['.chat-run-line .rl-knob,.chat-run-line .rl-dot.is-run', '0 0 0 3px var(--panel)']]);
  assert.doesNotMatch(bare, /drop-shadow|text-shadow/);
  // Nothing is see-through: the bubble in a card drops the tone's outline by its width, not by a transparent colour.
  assert.deepEqual(RULES.filter((r) => /transparent/.test(r.body)).map((r) => r.sel), []);
  assert.match(RULES.find((r) => r.sel === '.chat-run-line .rl-pill.is-cur').body, /outline-width:0;/);
  // Every token the part names is defined in the assembled sheet (a misspelt one would draw nothing).
  const defined = (t) => new RegExp(`(?:^|[;{\\s])${t}\\s*:`).test(style);
  const used = [...new Set([...bare.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]))];
  assert.deepEqual(used.filter((t) => !defined(t)), []);
  // The group's dotted outline left (owner, 2026-12-07): no dotted line and no outline token in the part, no 20px corner.
  assert.doesNotMatch(bare, /dotted|--group-line|--r-xl/);
  assert.doesNotMatch(style.match(/:root\{[^}]*\}/)[0], /--r-xl:/);
});

test('css: grey scale and one accent: the group and its card name no status colour (no green, amber, red, blue or violet); the accent is the --cwg- family of :root', () => {
  const GREYS = ['--panel', '--ink', '--ink-2', '--line-2', '--on-ink'];
  const SIZES = /^--(?:fs|r|h)-/;
  for (const r of CARD_RULES) {
    for (const m of r.body.matchAll(/var\((--[\w-]+)/g)) {
      if (SIZES.test(m[1])) continue;
      // The card's shadow is no hue: ink and black at a low alpha (--shadow-widget, on the card's bare rule only).
      if (m[1] === '--shadow-widget' && r.sel === '.chat-run-card') continue;
      assert.ok(GREYS.includes(m[1]) || m[1].startsWith('--cwg-'), `${r.sel} names ${m[1]}`);
    }
  }
  const root = style.match(/:root\{[^}]*\}/)[0];
  for (const t of ['--cwg-accent', '--cwg-on-accent', '--cwg-accent-ink', '--cwg-accent-text', '--cwg-accent-bg', '--cwg-fill', '--cwg-mid', '--cwg-ink-3']) {
    assert.match(root, new RegExp(`${t}:light-dark\\(`), `${t} is a token of :root, for both modes`);
  }
  assert.match(root, /--r-widget:36px;/, 'the one large corner');
});

test('css: the group has no outline, corner, fill or head of its own (the head\'s rules left: the run\'s card names the run and folds it); 9px in at the sides, 20px between its cards (the room a card\'s shadow takes)', () => {
  const g = body('.chat-run-group');
  for (const d of ['padding:0 9px', 'gap:20px', 'display:flex', 'flex-direction:column']) has(g, d);
  // As far apart as the column's own cards are.
  assert.match(style.match(/\.chat-widgets\{[^}]*\}/)[0], /[;{]gap:20px;/);
  lacks(g, ['border', 'outline', 'background', 'box-shadow'], 'no line, no corner, no fill: space alone sets a run apart');
  // The head, its title (two lines at most, once) and its fold button are gone; so is the project line before them.
  for (const gone of ['chat-run-group-head', 'chat-run-group-names', 'chat-run-group-title', 'chat-run-group-fold', 'chat-run-group-project']) noRule(gone);
  assert.deepEqual(RULES.filter((r) => r.sel.includes('.chat-run-group')).map((r) => [r.sel, r.media]), [
    ['.chat-run-group', ''], ['.chat-run-group > .chat-widget', ''], ...STACK_SELS.map((s) => [s, '']), ...COARSE_SELS.map((s) => [s, COARSE]),
  ], 'the group, its docked widgets and the line that joins them: nothing else');
  // A docked widget stands 20px in from the run's card (268px wide): the group's 9px padding is still its right inset.
  assert.match(body('.chat-run-group > .chat-widget'), /^margin:0 0 0 20px;position:relative;?$/);
});

test('css: C13 a run\'s cards are one stack: the elbow joins each docked card to the card above, in the middle of the 20px inset, from under the card above\'s corner to the middle of the head\'s first line', () => {
  const e = body(ELBOW);
  for (const d of ["content:''", 'position:absolute', 'box-sizing:border-box', 'border-left:1px solid var(--line-2)',
    'border-bottom:1px solid var(--line-2)', 'border-bottom-left-radius:var(--r-sm)', 'pointer-events:none']) has(e, d);
  // Longhands only (test/ui-design-language.test.mjs B2: no `border:` in a rule under .chat-widget), no fill, no shadow.
  lacks(e, ['background', 'box-shadow', 'outline'], 'a line, no box');
  assert.doesNotMatch(e, /(?:^|;)border:/);
  // Offsets are the padding box's (the pseudo-element's containing block), 1px inside the card's line.
  const LINE = 1;
  const inset = Number(body('.chat-run-group > .chat-widget').match(/margin:0 0 0 (\d+)px/)[1]);
  const left = px(e, 'left');
  const width = px(e, 'width');
  // Its line's left pixel sits half the inset left of the card's outer edge: x = -10 in the card's border box.
  assert.equal(left + LINE, -inset / 2, 'in the middle of the 20px inset');
  assert.equal(left + width, -LINE, 'it runs right to the card\'s edge (its 1px line)');
  // It starts where the card above's 36px corner (--r-widget) meets the line, about 11px above that card's bottom:
  // a line from the gap's top would leave a break under the curve.
  const R = Number(style.match(/--r-widget:(\d+)px;/)[1]);
  const gap = Number(body('.chat-run-group').match(/(?:^|;)gap:(\d+)px;/)[1]);
  const dx = R - (inset / 2 + 0.5);
  const under = R - Math.sqrt(R * R - dx * dx);   // the curve's height above the card's bottom, at the line's x
  const top = px(e, 'top');
  assert.ok(Math.abs(-(top + LINE) - (gap + under)) <= 1, `starts ${-(top + LINE)}px over the card, the curve meets x at ${gap + under}px`);
  assert.equal(-(top + LINE), 31, 'about 31px above the docked card\'s top');
  // It turns at the middle of the head's first line: the card's padding, the name's margin, half its line (C12's offsets).
  const turn = (b) => px(b, 'top') + px(b, 'height');
  const head = (open) => {
    const pad = Number((open ? wbody('.chat-widget') : wbody('.chat-widget[data-folded]')).match(/(?:^|;)padding:(\d+)px/)[1]);
    const nm = open ? wbody('.chat-widget-name') : wbody('.chat-widget[data-folded] :is(.chat-widget-name,.chat-widget-sub)');
    const lh = open ? wbody('.chat-widget-title') : wbody('.chat-widget[data-folded] .chat-widget-fold');
    return pad + px(nm, 'margin-top') + px(lh, 'line-height') / 2;
  };
  assert.equal(head(true), 35, 'an open card\'s first line: 35px under its top');
  assert.equal(head(false), 27, 'a folded card\'s: 27px');
  assert.equal(turn(e), head(true), 'the elbow\'s bottom line ends on the open head\'s first line');
  assert.match(body(ELBOW_FOLDED), /^height:\d+px;?$/, 'folded: only its height changes');
  assert.equal(px(e, 'top') + px(body(ELBOW_FOLDED), 'height'), head(false));
});

test('css: C13 the run-on: a docked card with a shown docked card after it carries the line down its left side to its bottom edge, so the next elbow meets it; a hidden card draws none and is not counted', () => {
  const e = body(ELBOW);
  const r = body(RUN_ON);
  for (const d of ["content:''", 'position:absolute', 'border-left:1px solid var(--line-2)', 'pointer-events:none']) has(r, d);
  assert.doesNotMatch(r, /(?:^|;)border:|border-bottom|background|box-shadow/);
  assert.equal(px(r, 'left'), px(e, 'left'), 'the same x as the elbow');
  assert.equal(px(r, 'bottom'), -1, 'down to the card\'s outer bottom edge');
  // From the elbow's turn: one line, no gap.
  assert.equal(px(r, 'top'), px(e, 'top') + px(e, 'height') - 1);
  assert.equal(px(body(RUN_ON_FOLDED), 'top'), px(e, 'top') + px(body(ELBOW_FOLDED), 'height') - 1);
  assert.match(body(RUN_ON_FOLDED), /^top:\d+px;?$/);
  // "After" counts only shown docked cards: a hidden one is display:none (the [hidden] rule) and is skipped.
  assert.ok(RUN_ON.includes(':has(~ .chat-widget:not([hidden]))'));
  // The gap the next elbow climbs: its start (31px over its card) passes the 20px gap, so it meets this card's run-on.
  assert.ok(-(px(e, 'top') + 1) > Number(body('.chat-run-group').match(/(?:^|;)gap:(\d+)px;/)[1]));
});

test('css: C13 under a coarse pointer a head with its × puts the name 6px down: the elbow and the run-on follow it', () => {
  const down = Number(wbody('.chat-widget-head:has(> .chat-widget-hide) > .chat-widget-title', COARSE).match(/^margin-top:(\d+)px;?$/)[1]);
  assert.equal(down, 6);
  const [open, folded, runOn, runOnFolded] = COARSE_SELS.map((s) => body(s, COARSE));
  assert.equal(px(open, 'height'), px(body(ELBOW), 'height') + down);
  assert.equal(px(folded, 'height'), px(body(ELBOW_FOLDED), 'height') + down);
  assert.equal(px(runOn, 'top'), px(body(RUN_ON), 'top') + down);
  assert.equal(px(runOnFolded, 'top'), px(body(RUN_ON_FOLDED), 'top') + down);
  for (const b of [open, folded]) assert.match(b, /^height:\d+px;?$/);
  for (const b of [runOn, runOnFolded]) assert.match(b, /^top:\d+px;?$/);
});

test('css: the run\'s card is a square widget card: --panel with a 1px --line-2 line (the column is --panel too), the cards\' soft shadow (--shadow-widget), the one large corner (--r-widget) on its bare rule, Small high at least (--h-widget-s), 24px 26px in with its line', () => {
  const c = body('.chat-run-card');
  for (const d of ['background:var(--panel)', 'border:1px solid var(--line-2)', 'border-radius:var(--r-widget)', 'min-height:var(--h-widget-s)', 'padding:23px 25px',
    'box-sizing:border-box', 'display:flex', 'flex-direction:column', 'color:var(--ink)', 'box-shadow:var(--shadow-widget)']) has(c, d);
  lacks(c, ['outline'], 'the line is a border');
  assert.doesNotMatch(c, /(?:^|;)gap:/, 'each part sets its own space above it');
  // Nothing else gives a card a corner, a line or another fill: a state changes its Open button, never the card.
  for (const r of RULES.filter((x) => /^\.chat-run-card(?:\[[^\]]*\]|:is\([^)]*\))*$/.test(x.sel) && x.sel !== '.chat-run-card')) {
    lacks(r.body, ['border', 'outline', 'box-shadow', 'background', 'border-radius'], r.sel);
  }
  // The old head and its one-line words are gone.
  for (const gone of ['chat-run-head', 'chat-run-words']) noRule(gone);
});

test('css: three heights (C14): a sized run card takes its size\'s token as its floor; a folded card and one with no facts yet keep their row', () => {
  assert.doesNotMatch(part.replace(/\/\*[\s\S]*?\*\//g, ''), /min-height:340px/, 'no fixed 340px left');
  const SIZED = (s) => `.chat-run-card:not([data-folded]):not([data-empty])[data-size="${s}"]`;
  for (const s of ['m', 'l']) assert.match(body(SIZED(s)), new RegExp(`^min-height:var\\(--h-widget-${s}\\);?$`), s);
  assert.ok(!RULES.some((r) => r.sel.includes('[data-size="s"]')), 'Small is the bare rule\'s floor');
  const sized = RULES.filter((r) => r.sel.includes('[data-size='));
  assert.deepEqual(sized.map((r) => r.sel), [SIZED('m'), SIZED('l')]);
  const { window } = new JSDOM('<!doctype html><body></body>');
  const card = (attrs) => {
    const el = window.document.createElement('section');
    el.className = 'chat-run-card';
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };
  for (const s of ['m', 'l']) {
    assert.ok(card({ 'data-size': s }).matches(SIZED(s)), `an open card at ${s}`);
    for (const st of [{ 'data-folded': 'true' }, { 'data-empty': 'true' }]) {
      const el = card({ ...st, 'data-size': s });
      assert.deepEqual(sized.filter((r) => el.matches(r.sel)).map((r) => r.sel), [], `${Object.keys(st)[0]} keeps its row at ${s}`);
      assert.ok(el.matches('.chat-run-card:is([data-folded],[data-empty])'));
    }
  }
  has(body('.chat-run-card:is([data-folded],[data-empty])'), 'min-height:66px');
});

test('css: the card\'s top row: the run\'s name is a bare button the width of its heading, two lines at most, with a focus ring; the clock keeps its digits\' width; the row aligns to the name\'s first line, where centring put each part', () => {
  // C12: the row and the fold align to the top, so the clock, the arrow and the short word stay on a two-line name's
  // first line; a one-line row looks as it did centred in 24px: the 18px name and clock 3px down, the 14px arrow 5px,
  // the 22px mark 1px.
  for (const d of ['display:flex', 'align-items:flex-start', 'min-height:24px']) has(body('.chat-run-top'), d);
  for (const d of ['display:flex', 'align-items:flex-start', 'min-height:24px']) has(body('.chat-run-fold'), d);
  for (const sel of ['.chat-run-top', '.chat-run-fold']) assert.doesNotMatch(body(sel), /align-items:center/, sel);
  const title = body('.chat-run-title');
  for (const d of ['margin:0', 'flex:1 1 auto', 'min-width:0', 'font-size:var(--fs-body)']) has(title, d);
  const fold = body('.chat-run-fold');
  for (const d of ['width:100%', 'min-width:0', 'padding:0', 'border:0', 'background:none', 'font:inherit', 'text-align:left', 'cursor:pointer',
    'color:var(--ink-2)']) has(fold, d);
  const ring = body('.chat-run-fold:focus-visible');
  for (const d of ['outline:2px solid var(--ink)', 'outline-offset:2px']) has(ring, d);
  // Two lines at most: a long name is told apart from its neighbour's.
  twoLines('.chat-run-name');
  has(body('.chat-run-name'), 'margin-top:3px');
  const time = body('.chat-run-time');
  for (const d of ['font-size:var(--fs-body)', 'line-height:18px', 'font-variant-numeric:tabular-nums', 'color:var(--ink-2)', 'white-space:nowrap', 'flex:none',
    'margin-top:3px']) has(time, d);
  // The folded card's mark is a 22px box around the dot; its short word stands at the right, the accent while it asks.
  for (const d of ['width:22px', 'height:22px', 'flex:none', 'margin-top:1px']) has(body('.chat-run-mark'), d);
  for (const d of ['margin-left:auto', 'margin-top:3px', 'font-size:var(--fs-meta)', 'color:var(--ink-2)', 'white-space:nowrap']) has(body('.chat-run-short'), d);
  has(body('.chat-run-short[data-tone="ask"]'), 'color:var(--cwg-accent-text)');
  for (const d of ['color:var(--cwg-ink-3)', 'margin-top:5px']) has(body('.chat-run-chev'), d);
});

test('css: the state is the card\'s large type (--fs-hero, 600), a step down when it does not fit; the accent while it asks, ink when done or failed (no green, no red); the sub-line is two lines at most', () => {
  const word = body('.chat-run-word');
  for (const d of ['font-size:var(--fs-hero)', 'line-height:34px', 'font-weight:600', 'color:var(--ink)', 'overflow-wrap:anywhere']) has(word, d);
  for (const d of ['font-size:var(--fs-page)', 'line-height:28px']) has(body('.chat-run-word[data-fit="s"]'), d);
  has(body('.chat-run-word[data-tone="ask"]'), 'color:var(--cwg-accent-ink)');
  // `done` and `failed` name the state on the word and draw no colour of their own (they were --green-ink and --red-ink).
  assert.deepEqual(RULES.filter((r) => r.sel.includes('.chat-run-word[data-tone')).map((r) => r.sel), ['.chat-run-word[data-tone="ask"]']);
  const sub = body('.chat-run-sub');
  for (const d of ['font-size:var(--fs-body)', 'color:var(--ink-2)', 'display:-webkit-box', '-webkit-box-orient:vertical', '-webkit-line-clamp:2',
    'overflow:hidden', 'overflow-wrap:anywhere']) has(sub, d);
  assert.doesNotMatch(sub, /white-space:nowrap/, 'not held to one line');
  // Chat widgets fixes C5: the size of the change is one line of its own in the sub-line's look, its figures aligned.
  const change = body('.chat-run-change');
  for (const d of ['margin:2px 0 0', 'font-size:var(--fs-body)', 'line-height:18px', 'color:var(--ink-2)',
    'font-variant-numeric:tabular-nums', 'white-space:nowrap', 'overflow:hidden', 'text-overflow:ellipsis']) has(change, d);
});

test('css: in a card the run page\'s status line is smaller (the bubble\'s name, the names and the footer 11px) and wears the cards\' colours: the accent for now, grey when it stands still, ink when failed or finished', () => {
  has(body('.chat-run-line .rl-nm'), 'font-size:var(--fs-caption)');
  const names = body('.chat-run-line .rl-name,.chat-run-line .rl-foot');
  for (const d of ['font-size:var(--fs-caption)', 'color:var(--cwg-ink-3)']) has(names, d);
  const rl = cssRules(readFileSync('ui/public/runs/run-line.css', 'utf8'));
  const size = (sel) => rl.find((r) => r.sel === sel && !r.media).body.match(/font-size:(\d+)px/)[1];
  assert.deepEqual([size('.rl-nm'), size('.rl-name'), size('.rl-foot')], ['13', '12', '12'], 'the run page keeps its own');
  // The line's tone: the accent, grey for a paused or stopped run, ink for a failed one; a finished line's ink is ink.
  has(body('.chat-run-line .rl'), '--rl-tone:var(--cwg-accent)');
  has(body('.chat-run-line .rl:is([data-tone="paused"],[data-tone="stopped"])'), '--rl-tone:var(--cwg-mid)');
  has(body('.chat-run-line .rl[data-tone="failed"]'), '--rl-tone:var(--ink)');
  has(body('.chat-run-line .rl:is([data-tone="review"],[data-tone="merged"]) .rl-ink'), 'background:var(--ink)');
  // The bubble on the step at work is the accent pill with the step's name alone: no avatar, no task cells, no halo.
  const cur = body('.chat-run-line .rl:is([data-tone="running"],[data-tone="asking"]) .rl-pill.is-cur');
  for (const d of ['background:var(--cwg-accent)', 'color:var(--cwg-on-accent)']) has(cur, d);
  has(body('.chat-run-line .rl-pill.is-cur :is(.rl-ava,.rl-cells)'), 'display:none');
  const still = body('.chat-run-line .rl[data-tone] .rl-pill.is-cur:not(.in-l):not(.in-r)');
  for (const d of ['box-shadow:none', 'animation:none']) has(still, d);
  // The knob wears a ring of the card, so it reads on the line: the card is --panel, and so is the ring.
  has(body('.chat-run-line .rl-knob,.chat-run-line .rl-dot.is-run'), 'box-shadow:0 0 0 3px var(--panel)');
  // The footer says the next step alone; a finished line has none.
  has(body('.chat-run-line .rl-prev'), 'display:none');
  has(body('.chat-run-line .rl:is([data-tone="done"],[data-tone="review"],[data-tone="merged"]) .rl-foot'), 'display:none');
});

test('css: the cells are 8px with --r-xs, and 30px with --r-md in a run card; done is ink, at work the accent, waiting grey, failed an outline in ink (no green, blue, amber or red); a work cell breathes and stands still under reduced motion', () => {
  const cell = body('.chat-cell');
  for (const d of ['height:8px', 'border-radius:var(--r-xs)', 'box-sizing:border-box', 'background:var(--line-2)']) has(cell, d);
  for (const [state, tok] of [['done', 'ink'], ['work', 'cwg-accent'], ['wait', 'cwg-mid']]) {
    has(body(`.chat-cell[data-state="${state}"]`), `background:var(--${tok})`);
  }
  const failed = body('.chat-cell[data-state="failed"]');
  for (const d of ['background:none', 'border:2px solid var(--ink)']) has(failed, d);
  assert.match(body('.chat-cell[data-state="work"]'), /animation:chat-cell-breathe [^;]* infinite/);
  assert.match(part, /@keyframes chat-cell-breathe\{0%,100%\{opacity:1;\}50%\{opacity:\.4;\}\}/, 'its opacity only');
  // The agent's dot breathes with the same keyframes, and both stand still under reduced motion.
  assert.match(body('.chat-cell[data-state="work"],.chat-run-agent-dot', '@media (prefers-reduced-motion:reduce)'), /^animation:none;?$/);
  // The checks of a pull request, in a run card: tall cells, 4px apart, and under them what the run waits on.
  has(body('.chat-cells'), 'gap:3px');
  has(body('.chat-run-strip > .chat-cells'), 'gap:4px');
  const tall = body('.chat-run-strip > .chat-cells > .chat-cell');
  for (const d of ['height:30px', 'border-radius:var(--r-md)']) has(tall, d);
  const note = body('.chat-run-strip-note');
  for (const d of ['font-size:var(--fs-caption)', 'color:var(--cwg-ink-3)']) has(note, d);
  has(body('.chat-run-strip-note:empty'), 'display:none');
});

test('css: the wait mark is a 22px circle in a grey ring ("?" on the accent, "!" on ink: no amber, no red) and its block holds no button; the live strip\'s avatar is a 24px circle in the step\'s tint', () => {
  const dot = body('.chat-run-wait-dot');
  for (const d of ['width:22px', 'height:22px', 'box-sizing:border-box', 'border-radius:var(--r-pill)', 'border:2px solid var(--line-2)',
    'color:var(--ink-2)']) has(dot, d);
  lacks(dot, ['background'], 'a ring, not a disc: the clock and the pause icon stand in it');
  const ask = body('.chat-run-wait-dot[data-kind="ask"]');
  for (const d of ['border:0', 'background:var(--cwg-accent)', 'color:var(--cwg-on-accent)']) has(ask, d);
  const failed = body('.chat-run-wait-dot[data-kind="failed"]');
  for (const d of ['border:0', 'background:var(--ink)', 'color:var(--on-ink)']) has(failed, d);
  // The title and the line take two lines each at most.
  const title = body('.chat-run-wait-title');
  for (const d of ['font-size:var(--fs-body)', 'line-height:20px', 'font-weight:600', 'color:var(--ink)', '-webkit-line-clamp:2', 'overflow:hidden']) has(title, d);
  for (const d of ['font-size:var(--fs-meta)', 'color:var(--ink-2)', '-webkit-line-clamp:2']) has(body('.chat-run-wait-text'), d);
  noRule('chat-run-wait-act', 'the wait\'s button left: the card\'s action is at its foot');
  // The avatar left the card's agent rows and stays for the live strip (chat/live-strip.mjs).
  const ava = body('.chat-run-ava');
  for (const d of ['width:24px', 'height:24px', 'border-radius:50%']) has(ava, d);
  for (const d of ['width:28px', 'height:28px']) has(body('.chat-live-row > .chat-run-ava'), d);
  // The status line's thirteen pairs, by family: the same tokens on .chat-run-ava as on .rl-ava.
  const rl = cssRules(readFileSync('ui/public/runs/run-line.css', 'utf8'));
  const tints = (rules, cls) => Object.fromEntries(rules.filter((r) => r.sel.startsWith(`${cls}.h-`) && !r.media)
    .map((r) => [r.sel.slice(cls.length + 3), r.body.replace(/;$/, '')]));
  const want = tints(rl, '.rl-ava');
  assert.equal(Object.keys(want).length, 13);
  assert.deepEqual(tints(RULES, '.chat-run-ava'), want);
});

test('css: the foot holds at the card\'s lower edge: an agent is a breathing accent dot, its name in ink and what it does on one line (idle: dimmed, a still grey dot); the more line is a quiet caption; the file is a 40px pill', () => {
  const foot = body('.chat-run-foot');
  for (const d of ['margin-top:auto', 'display:flex', 'flex-direction:column', 'min-width:0']) has(foot, d);
  const agent = body('.chat-run-agent');
  for (const d of ['display:flex', 'align-items:center', 'font-size:var(--fs-meta)', 'color:var(--ink-2)']) has(agent, d);
  const pip = body('.chat-run-agent-dot');
  for (const d of ['width:8px', 'height:8px', 'border-radius:50%', 'background:var(--cwg-accent)']) has(pip, d);
  assert.match(pip, /animation:chat-cell-breathe [^;]* infinite/);
  has(body('.chat-run-agent.is-idle'), 'opacity:.6');
  const idle = body('.chat-run-agent.is-idle > .chat-run-agent-dot');
  for (const d of ['background:var(--cwg-mid)', 'animation:none']) has(idle, d);
  for (const d of ['overflow:hidden', 'text-overflow:ellipsis', 'white-space:nowrap']) has(body('.chat-run-agent-words'), d);
  for (const d of ['font-weight:600', 'color:var(--ink)']) has(body('.chat-run-agent-name'), d);
  // An agent's two-row words and its own clock are gone.
  for (const gone of ['chat-run-agent-top', 'chat-run-agent-time']) noRule(gone);
  const more = body('.chat-run-more');
  for (const d of ['font-size:var(--fs-caption)', 'color:var(--cwg-ink-3)']) has(more, d);
  const file = body('.chat-run-file');
  // C12: the file's name takes two lines at most, so the pill grows from its 40px: 10px above and under each line.
  for (const d of ['min-height:40px', 'padding:10px 12px 10px 14px', 'line-height:20px', 'border-radius:var(--r-pill)', 'background:var(--cwg-fill)', 'color:var(--ink)',
    'display:flex', 'min-width:0']) has(file, d);
  assert.doesNotMatch(file, /(?:^|;)height:/, 'no fixed height');
  twoLines('.chat-run-file-name');
  has(body('.chat-run-file-more'), 'color:var(--cwg-ink-3)');
  has(body('.chat-run-file-go'), 'color:var(--cwg-ink-3)');
});

test('css: the actions are 48px pills at the card\'s foot (the result\'s row is gone): Open the raised grey, ink on a failed run; the main action the accent; Answer the accent\'s tint with its arrow in an ink disc', () => {
  const row = body('.chat-run-acts');
  for (const d of ['display:flex', 'gap:6px', 'min-width:0']) has(row, d);
  const act = body('.chat-run-acts > .chat-run-act');
  for (const d of ['flex:1 1 0', 'height:48px', 'border:0', 'border-radius:var(--r-pill)', 'background:var(--cwg-fill)', 'color:var(--ink)',
    'font-size:var(--fs-section)', 'font-weight:600']) has(act, d);
  const main = body('.chat-run-acts > .chat-run-act-main');
  for (const d of ['background:var(--cwg-accent)', 'color:var(--cwg-on-accent)']) has(main, d);
  const answer = body('.chat-run-acts[data-act="answer"] > .chat-run-act-main');
  for (const d of ['background:var(--cwg-accent-bg)', 'color:var(--cwg-accent-text)', 'justify-content:space-between', 'height:52px']) has(answer, d);
  const go = body('.chat-run-act-go');
  for (const d of ['width:42px', 'height:42px', 'border-radius:var(--r-pill)', 'background:var(--ink)', 'color:var(--on-ink)']) has(go, d);
  const failedOpen = body('.chat-run-card[data-state="failed"] .chat-run-act-open');
  for (const d of ['background:var(--ink)', 'color:var(--on-ink)']) has(failedOpen, d);
  // A hover keeps the pill's own fill or steps one grey: no new colour.
  has(body('.chat-run-acts > .chat-run-act:hover:not(:disabled)'), 'background-color:var(--line-2)');
  has(body('.chat-run-acts > .chat-run-act-main:hover:not(:disabled)'), 'background-color:var(--cwg-accent)');
  // No row of the result, no words beside the action, and no line that names a folded group's widgets.
  for (const gone of ['chat-run-result', 'chat-run-sum']) noRule(gone);
});

test('css: folded, and while the run\'s facts have not come, the card is one 64px row with the same corner; the whole row is the fold button and the name takes the room, two lines at most', () => {
  const small = body('.chat-run-card:is([data-folded],[data-empty])');
  // 64px inside the card's 1px line, as at the checkpoint (the fold was 64px there): 66px border-box.
  for (const d of ['min-height:66px', 'justify-content:center', 'padding:0 15px']) has(small, d);
  // C12: the fold keeps the head's 24px floor and the card centres it, so a one-line row stands where it did and a
  // two-line name keeps the arrow on its first line.
  const fold = body('.chat-run-card:is([data-folded],[data-empty]) .chat-run-fold');
  for (const d of ['line-height:20px', 'font-weight:600', 'color:var(--ink)']) has(fold, d);
  assert.doesNotMatch(fold, /min-height/, 'the fold is the head\'s 24px, not the card\'s 64px');
  // The 20px line sits 2px down in the 24px fold, as centring put it.
  for (const d of ['flex:1 1 auto', 'margin-top:2px']) has(body('.chat-run-card:is([data-folded],[data-empty]) .chat-run-name'), d);
  has(body('.chat-run-card:is([data-folded],[data-empty]) :is(.chat-run-short,.chat-run-hides)'), 'margin-top:2px');
  // C13: the `+N` of a fold that hides cards is in the quiet ink, never the folded row's 600 ink.
  for (const d of ['flex:none', 'font-size:var(--fs-meta)', 'font-weight:500', 'color:var(--cwg-ink-3)', 'white-space:nowrap']) {
    has(body('.chat-run-hides'), d);
  }
  // What a folded card hides is hidden by the painter (the `hidden` attribute), not by a rule here.
  assert.ok(!CARD_RULES.some((r) => /\[data-(?:folded|empty)\]/.test(r.sel) && /display:none/.test(r.body)));
});
