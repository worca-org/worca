// test/index-html.test.mjs — the shell carries the flags from the first paint (D5): <html data-flags>
// lists what is on, #flag-gates hides what is off, and omitting flags is today's output byte for byte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkRows } from './helpers/rows.mjs';
import { renderIndexHtml, INDEX_THEME_ANCHOR, FLAG_GATES_ANCHOR } from '../src/core/index-html.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';
import { FLAGS } from '../src/shared/flags/registry.mjs';

const KEYS = FLAGS.map((f) => f.key);
const KEY = FLAGS.find((f) => f.stage === 'experimental' && !f.default).key;
const every = (on) => Object.fromEntries(KEYS.map((k) => [k, on]));
const shell = readIndexHtml();
const mini = `<!DOCTYPE html>\n${INDEX_THEME_ANCHOR}<head>${FLAG_GATES_ANCHOR}</head><body>x</body></html>`;

test('renderIndexHtml with flags', async () => {
  await checkRows([
    { name: 'the real shell has both anchors, the gates after the stylesheet', run: () => {
      assert.ok(shell.includes(INDEX_THEME_ANCHOR));
      assert.ok(shell.indexOf(FLAG_GATES_ANCHOR) > shell.indexOf('href="/style.css"'));
    } },
    { name: 'on: data-flags lists it, no gate rule for it', run: () => {
      const out = renderIndexHtml(mini, 'dark', 'simple', every(true));
      assert.ok(out.includes(`<html lang="en" data-theme="dark" data-level="simple" data-flags="${KEYS.join(' ')}">`), out);
      assert.match(out, /<style id="flag-gates"><\/style>/);
    } },
    { name: 'off: empty data-flags and one rule per off flag', run: () => {
      const out = renderIndexHtml(mini, 'light', undefined, every(false));
      assert.match(out, /<html lang="en" data-theme="light" data-flags="">/);
      const rules = KEYS.map((k) => `[data-flag~="${k}"]{display:none!important}`).join('\n');
      assert.ok(out.includes(`<style id="flag-gates">${rules}</style>`), out);
    } },
    { name: 'flags omitted ⇒ byte-for-byte what it rendered before', run: () => {
      assert.equal(renderIndexHtml(mini, 'system'), mini);
      assert.equal(renderIndexHtml(mini, 'dark', 'expert'), mini.replace(INDEX_THEME_ANCHOR, '<html lang="en" data-theme="dark" data-level="expert">'));
    } },
    { name: 'flags given but the gates anchor is gone: throws', run: () => {
      assert.throws(() => renderIndexHtml(`${INDEX_THEME_ANCHOR}<head></head>`, 'dark', 'simple', {}), /flag-gates anchor missing/);
    } },
    { name: 'git: data-git after data-level / data-flags; omitted ⇒ no attribute', run: () => {
      assert.match(renderIndexHtml(mini, 'dark', 'simple', undefined, { git: false }), /<html lang="en" data-theme="dark" data-level="simple" data-git="off">/);
      assert.match(renderIndexHtml(mini, 'light', 'expert', { ...every(false), [KEY]: true }, { git: true }),
        new RegExp(`<html lang="en" data-theme="light" data-level="expert" data-flags="${KEY}" data-git="on">`));
      assert.equal(renderIndexHtml(mini, 'dark', 'expert'), mini.replace(INDEX_THEME_ANCHOR, '<html lang="en" data-theme="dark" data-level="expert">'));
    } },
    { name: 'modules: named in the tag of one async script at the end of <head>; none ⇒ the same page', run: () => {
      const out = renderIndexHtml(mini, 'system', undefined, undefined, { modules: ['/a.mjs', '/src/shared/$&.mjs'] });
      assert.equal(out, mini.replace('</head>', () => '<script src="/shell/fetch-ahead.js" data-modules="/a.mjs /src/shared/$&amp;.mjs" async></script></head>'));
      assert.equal(renderIndexHtml(mini, 'system', undefined, undefined, { modules: [] }), mini);
    } },
  ]);
});
