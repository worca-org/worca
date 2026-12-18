import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readStyleCss } from '../src/core/read-style-css.mjs';

const MARKER = '/* ---------- Requirements feature page ---------- */';
const part = fs.readFileSync(new URL('../ui/public/requirements/requirements-feature.css', import.meta.url), 'utf8');
const css = readStyleCss();

test('v5 CSS: the rail is sticky, and static under 900px', () => {
  assert.match(css, /\.req-rail\{position:sticky;top:24px;max-height:calc\(100vh - 96px\);overflow-y:auto;/);
  assert.match(css, /@media \(max-width:900px\)\{\.req-rail\{position:static;max-height:none;overflow:visible\}\}/);
});
test('v5 CSS: the tab panel keeps its 420px floor and the page is 1320px wide', () => {
  assert.match(css, /\.req-tabpanel\{min-height:420px;/);
  assert.match(css, /\.req-page\.req-feature-page\{gap:24px;max-width:1320px\}/);
});
test('v5 CSS: the brief page keeps its own .req-page rule', () => {
  const rule = css.split('\n').find((l) => l.startsWith('.req-page{'));
  assert.equal(rule, '.req-page{display:flex;flex-direction:column;gap:18px;max-width:1180px}');
});
test('v5 CSS: the helper layout column is 420px and collapses under 900px', () => {
  assert.ok(css.includes('.req-body.with-helper{grid-template-columns:minmax(0,1fr) 420px}'));
  assert.ok(css.includes('@media (max-width:900px){.req-body,.req-body.with-helper{grid-template-columns:1fr}}'));
});
test('v5 CSS: no hex colour on a .req- line of the part', () => {
  for (const line of part.split('\n').filter((l) => l.includes('.req-'))) assert.doesNotMatch(line, /#[0-9a-f]{3,8}\b/i, line);
});
test('v5 CSS: the part opens with its marker and the marker appears once', () => {
  const lines = part.split('\n');
  assert.equal(lines[0], MARKER);
  assert.deepEqual(lines.filter((l) => /-{3,}|={3,}|──/.test(l)), [MARKER]);
  assert.ok(lines.length <= 1000);
});
test('v5 CSS: a checked workflow card is an ink outline, never a green fill', () => {
  assert.match(css, /\.req-wf\[aria-checked="true"\]\{border-color:var\(--ink\);background:var\(--field\)\}/);
  for (const line of part.split('\n').filter((l) => /aria-checked="true"|\.on\b|:checked/.test(l))) assert.doesNotMatch(line, /var\(--green(-bg)?\)/, line);
});
test('v5 CSS: a workflow card without a description still reaches 44px on a phone', () => {
  // padding, never a height: 26 px of padding + 2 px of border + the 16 px dot's row; an off-scale min-height on a button fails A5
  assert.match(part, /@media \(max-width:600px\)\{button\.req-wf\{padding-block:13px\}\}/);
  assert.doesNotMatch(part, /button\.req-wf\{[^}]*min-height/);
});
test('v5 CSS: every fileState value has a dot rule that colours it', async () => {
  const { fileState } = await import('../ui/public/requirements-layout.mjs');
  for (const status of ['done', 'failed', 'queued', 'running', 'pending']) {
    const state = fileState({ status });
    if (state === 'queued') continue;
    assert.match(part, new RegExp(`\\.req-fdot\\[data-state="${state}"\\]\\{background:var\\(--(green|red-ink)\\)\\}`), state);
  }
});
test('v5 CSS: an aria-disabled Next / Submit answers button fades like the Start rail, hover included', () => {
  const buttons = fs.readFileSync(new URL('../ui/public/design-system/buttons-component.css', import.meta.url), 'utf8');
  assert.match(buttons, /\.req-q \.btn\[aria-disabled="true"\]\{opacity:\.45;cursor:not-allowed;\}/);
  assert.match(buttons, /\.req-q \.btn-primary\[aria-disabled="true"\]:hover\{background-color:var\(--ink\);\}/);
});
