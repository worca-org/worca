// test/css-rules.test.mjs — the shared stylesheet walker (test/helpers/css-rules.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cssRules, ruleBody, styleRules } from './helpers/css-rules.mjs';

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
