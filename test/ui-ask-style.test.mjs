import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readStyleCss } from '../src/core/read-style-css.mjs';
import { ruleBody as ruleBodyIn } from './helpers/css-rules.mjs';

const css = readStyleCss();

const ruleBody = (selector) => ruleBodyIn(css, selector, { collapse: true });

test('ui-ask-style: hidden twins exist for the hideable ask elements', () => {
  for (const sel of ['.ask-jump[hidden]', '.ask-composer-msg[hidden]', '.ask-chips[hidden]',
    '.ask-mcp-btn[hidden]',
    '.ask-queue[hidden]', '.ask-queue-resume[hidden]']) {
    const body = ruleBody(sel);
    assert.ok(body, `${sel} twin exists`);
    assert.match(body, /display:none/);
  }
});

test('ui-ask-style: toasts stay above the corner button', () => {
  const clearance = Number(css.match(/--ask-dock-clearance:(\d+)px/)[1]);
  assert.match(ruleBody('.toasts'), /bottom:calc\(var\(--ask-dock-clearance\) \+ env\(safe-area-inset-bottom,0px\)\)/);
  assert.ok(clearance >= 24 + 48, `toasts' bottom edge (${clearance}px) clears the button's top edge (72px)`);
});
