import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { ruleBody } from './helpers/css-rules.mjs';

const css = readStyleCss();
const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');

function afBodies() {
  const out = [];
  const re = /([^{}]*)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(bare)) !== null) if (/\.af-/.test(m[1])) out.push([m[1].trim(), m[2]]);
  return out;
}

test('[hidden] is guarded blanket-wide AND per class (W19)', () => {
  const blanket = bare.match(/\.af-form \[hidden\][^{]*\{([^}]*)\}/);
  assert.ok(blanket, '.af-form [hidden] blanket rule missing');
  assert.match(blanket[1], /display:\s*none/);
  assert.ok(/\.af-form\[hidden\]/.test(bare), 'the root itself is guarded too');
  assert.ok(!/\.af-[^{}]*!important/.test(bare), 'specificity, not !important');
  for (const sel of ['.af-err[hidden]', '.af-rv-note[hidden]', '.af-pane[hidden]', '.af-open[hidden]']) {
    const body = ruleBody(bare, sel);
    assert.ok(body, `${sel} rule missing`);
    assert.match(body, /display:\s*none/);
  }
  for (const [sel, body] of afBodies()) {
    if (!/display\s*:/.test(body)) continue;
    const classes = (sel.match(/\.[-\w]+/g) || []).length;
    assert.ok(classes <= 1 || /\[hidden\]/.test(sel) || /\.rd-questions/.test(sel),
      `${sel} sets display at a specificity the blanket [hidden] rule cannot beat`);
  }
});
