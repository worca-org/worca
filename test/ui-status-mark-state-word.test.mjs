import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMPONENTS } from '../tools/kit/registry.mjs';
import { styleRules } from './helpers/css-rules.mjs';

const body = (sel) => styleRules().filter((r) => r.sel === sel && !r.media).map((r) => r.body).join(';');

test('the State word rules and the small size carry today\'s values', () => {
  assert.match(body('.mdl-st'), /gap:7px/);
  assert.match(body('.mdl-st'), /font-size:var\(--fs-meta\)/);
  assert.match(body('.mdl-st::before'), /width:8px/);
  assert.match(body('.mdl-st.ok::before'), /var\(--green\)/);
  assert.match(body('.mdl-st.need::before'), /var\(--amber\)/);
  assert.match(body('.mdl-st.fail::before'), /var\(--red\)/);
  assert.match(body('.mdl-st.off::before'), /inset 0 0 0 2px currentColor/);
  assert.match(body('.mdl-st-sm'), /font-size:var\(--fs-caption\)/);
  assert.match(body('.mdl-st-sm'), /gap:5px/);
  assert.match(body('.mdl-st-sm::before'), /width:6px/);
  assert.match(body('.mdl-st-sm.off::before'), /1\.5px/);
});

test('the Harness tile no longer sets its own State word look', () => {
  for (const sel of ['.mdl-hx-state', '.mdl-hx-state.mdl-st', '.mdl-hx-state.mdl-st::before', '.mdl-hx-state.mdl-st.off::before']) assert.equal(body(sel), '', sel);
});

test('State word is a library component, with the tones as states and the small size', () => {
  const c = COMPONENTS.find((x) => x.id === 'state-word');
  assert.deepEqual([c.name, c.base, c.sizes.map((s) => s.class)], ['State word', ['mdl-st'], ['mdl-st-sm']]);
  assert.deepEqual(c.states.map((s) => s.class), ['ok', 'need', 'fail', 'off']);
});
