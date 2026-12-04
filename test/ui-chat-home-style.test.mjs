// test/ui-chat-home-style.test.mjs — the Chat home CSS: one appended section, tokens only (no hex, no coloured left
// edges), the feature cards and tabs, the narrow container rule, the top-aligned home, the format chip's look.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readStyleCss } from '../src/core/read-style-css.mjs';

const css = readStyleCss();
const BANNER = '/* ===== Chat P6: home ===== */';
const block = () => { const i = css.indexOf(BANNER); return i < 0 ? '' : css.slice(i); };

test('the Chat home styles live in ONE appended P6 section', () => {
  assert.equal(css.split(BANNER).length - 1, 1);
  assert.ok(block().length > 2000, 'the section carries the home rules');
  for (const sel of ['.chat-home-title', '.chat-feat-tabs', '.chat-feat-card', '.chat-feat-panel', '.chat-intent', '.chat-design-format']) {
    assert.ok(block().includes(`${sel}{`) || block().includes(`${sel},`) || block().includes(`${sel} `), sel);
  }
  for (const gone of ['chat-home-promo', 'chat-home-act', 'chat-run-tile', 'chat-home-tab-n', 'chat-home-wf']) assert.ok(!css.includes(gone), gone);
});

test('tokens only: no hex colour, no colour function, no coloured left-edge line anywhere in the section', () => {
  const rules = block().replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(rules, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(rules, /\brgba?\(|\bhsla?\(|(?<![-\w])(?:white|black)(?![-\w])/i);
  assert.doesNotMatch(rules, /border-left/);
});

test('cards: one rule, tokens, no images or gradients', () => {
  const b = block().replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(b, /\.chat-feat-card\{[^}]*border:1px solid var\(--line\);border-radius:var\(--r-md\);background:var\(--field\);/);
  assert.match(b, /\.chat-feat-card\{[^}]*min-height:88px;/);
  assert.match(b, /\.chat-feat-card:hover\{border-color:var\(--ink-3\);background:var\(--hover\);\}/);
  assert.match(b, /\.chat-feat-panel\{display:grid;grid-template-columns:repeat\(5,minmax\(0,1fr\)\);gap:12px;\}/);
  assert.match(b, /\.chat-feat-card-l\{[^}]*white-space:nowrap;[^}]*text-overflow:ellipsis;/);
  const feat = readFileSync(new URL('../ui/public/chat/home-features.mjs', import.meta.url), 'utf8');
  assert.match(feat, /'chat-feat-tabs tabs'/, 'the shared underline strip');
  assert.match(feat, /'chat-feat-tab tab'/, 'the shared 32px underline tab: no tab skin of its own');
  assert.doesNotMatch(b, /\.chat-feat-tab\{/);
  for (const m of b.match(/\.chat-feat[\w-]*[^{]*\{[^}]*\}/g)) assert.doesNotMatch(m, /url\(|gradient|image/, m);
});

test('the narrow container rule: 2 columns, tabs scroll sideways without wrapping', () => {
  const b = block();
  assert.match(b, /\.chat-feat\{container:chat-feat \/ inline-size;/);
  const m = b.match(/@container chat-feat \(max-width:600px\)\{([\s\S]*?)\n\}/);
  assert.ok(m, 'the container rule');
  assert.match(m[1], /\.chat-feat-tabs\{[^}]*flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;/);
  assert.match(m[1], /\.chat-feat-panel\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\);gap:8px;\}/);
  assert.match(m[1], /\.chat-feat-card\{min-height:104px;\}/);
  assert.doesNotMatch(b, /@container chat-home /);
});

test('the home is top-aligned: no centring rule anywhere', () => {
  assert.doesNotMatch(css, /is-centred/);
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+\{[^{}]*\}/g) || [];
  const home = rules.filter((r) => r.slice(0, r.indexOf('{')).split(',').some((sel) => /\.chat-home(?![-\w])/.test(sel)));
  assert.ok(home.length > 3, 'the home rules are read');
  for (const r of home) assert.doesNotMatch(r.slice(r.indexOf('{')), /justify-content/, r);
});

test("the Design start's popover cap follows the home's", () => {
  const design = readFileSync(new URL('../ui/public/design/design.css', import.meta.url), 'utf8');
  const start = design.match(/\.dz-start-composer \.ask-composer > \.ask-pop\{([^}]*)\}/);
  const home = css.match(/\.chat-page\[data-view="home"\] \.ask-composer > \.ask-pop\{([^}]*)\}/);
  assert.ok(start && home, 'both rules');
  assert.match(start[1], /calc\(78vh - 260px\)/);
  const cap = (body) => body.match(/max-height:([^;]*);/)[1];
  assert.equal(cap(start[1]), cap(home[1]));
});

test('.chat-design-format shares the intent chip look (class beside .chat-intent, no second chip rule)', () => {
  assert.match(block(), /\.chat-design-format\{[^}]*\}/);
  assert.match(block(), /\.chat-intent\{display:inline-flex;/);
  assert.doesNotMatch(block().match(/\.chat-design-format\{[^}]*\}/)[0], /height|padding|display/);
});

test('measured in Chrome: the focus ring on the cards and tabs; the hero placeholder never wraps; no stacking context on the home', () => {
  const b = block();
  assert.match(b, /:is\(\.chat-feat-card,\.chat-feat-more,[^)]*\):focus-visible\{outline:2px solid var\(--ink\);outline-offset:2px;\}/);
  assert.match(b, /\.chat-hero-slot \.ask-input::placeholder\{white-space:nowrap;overflow:hidden;\}/);
  assert.match(b, /\n\.chat-home\{position:relative;\}\n/, 'no isolation / z-index on the home');
  assert.doesNotMatch(b.replace(/\/\*[\s\S]*?\*\//g, ''), /isolation:isolate/);
  assert.doesNotMatch(b, /\b298\b|\b76px\b/);
});

test('a flat white Chat page: .chat-page paints --panel, and no aurora is styled or built', () => {
  assert.match(css, /\.chat-page\{position:absolute;inset:0;[^}]*background:var\(--panel\);/);
  assert.doesNotMatch(css, /chat-aurora|chat-home-aurora|chatAurora/);
  const home = readFileSync(new URL('../ui/public/chat/home.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(home, /aurora/i);
});
