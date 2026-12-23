// test/css-rules.test.mjs — the shared stylesheet walker (test/helpers/css-rules.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cssRules, ruleBody, styleRules, zIndexOf } from './helpers/css-rules.mjs';

test('cssRules walks @media, skips @keyframes and comments, and keeps real line numbers', () => {
  const r = cssRules('/* a{b} */\n.a{color:red;}\n@media (max-height:640px){\n.b{x:1;}\n}\n@keyframes k{from{opacity:0}to{opacity:1}}\n');
  assert.deepEqual(r.map((x) => [x.sel, x.body, x.line, x.media]),
    [['.a', 'color:red;', 2, ''], ['.b', 'x:1;', 4, '@media (max-height:640px)']]);
});

test('styleRules gives the rules of the whole assembled sheet, not of one part', () => {
  const rules = styleRules();
  assert.equal(rules[0].sel, '[hidden]:not([hidden="until-found"])', 'the first part comes first');
  assert.match(rules[0].body, /display:\s*none\s*!important/);
  assert.ok(rules.some((r) => r.sel === '.btn'), 'a rule of a later part');
  assert.ok(rules.some((r) => r.media.startsWith('@media')), 'a rule inside @media');
});

test('ruleBody gives the body of the first rule that ends in exactly this selector text', () => {
  const css = '.a{x:1;}.b,.c{y:1;\n  y:2;}\n.wrap .d {z:1;}\n.d{z:2;}\n.e:not(.f) > *{w:1;}\n';
  for (const [name, sel, body] of [
    ['the first rule of the text', '.a', 'x:1;'],
    ['a whole list as it is written', '.b,.c', 'y:1;\n  y:2;'],
    ['the last selector of a list', '.c', 'y:1;\n  y:2;'],
    ['not a selector that only starts a list', '.b', null],
    ['the first match may end a longer selector', '.d', 'z:1;'],
    ['characters a pattern would read as its own', '.e:not(.f) > *', 'w:1;'],
    ['no such rule', '.none', null],
    ['not the end of a class name', 'rap .d', null],
  ]) assert.equal(ruleBody(css, sel), body, name);
  assert.equal(ruleBody(css, '.c', { collapse: true }), 'y:1; y:2;', 'collapse: every run of blanks is one space');
  assert.equal(ruleBody(css, '.none', { collapse: true }), null);
});

test('zIndexOf gives the number a z-index value comes to: a literal, a layer token, a step above one', () => {
  const layers = { '--z-low': 10, '--z-high': 9999 };
  for (const [value, n] of [
    ['50', 50], ['-1', -1], [' 45 !important', 45],
    ['var(--z-low)', 10], ['var( --z-high )', 9999], ['var(--z-low) !important', 10],
    ['calc(var(--z-low) + 9)', 19], ['calc(var(--z-high) + 1) !important', 10000], ['calc(var(--z-low) - 1)', 9],
    ['position:fixed;z-index:calc(var(--z-low) + 2);top:0;', 12], ['z-index:3;\n  z-index:var(--z-low)', 10],
  ]) assert.equal(zIndexOf(value, layers), n, value);
  // A value it cannot read throws: a comparison with NaN or null would pass or fail for the wrong reason.
  for (const value of ['auto', '', 'var(--z-gone)', 'calc(var(--z-gone) + 1)', '10px', 'position:fixed;top:0;', 'top:0;z-index:auto;', undefined]) {
    assert.throws(() => zIndexOf(value, layers), /z-index/, String(value));
  }
});

test('zIndexOf takes the layers from the assembled sheet when it is given none', () => {
  assert.equal(zIndexOf('var(--z-modal)'), 50);
  assert.equal(zIndexOf('calc(var(--z-tip) + 1)'), 71);
});
