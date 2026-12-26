import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cssRules } from './helpers/css-rules.mjs';

const sheet = (name) => cssRules(readFileSync(new URL(`../ui/public/runs/${name}`, import.meta.url), 'utf8'));

test('M5: no .qpanel[data-held] rule is left (nothing sets data-held since step-card.mjs went)', () => {
  assert.deepEqual(sheet('questions-panel.css').filter((r) => /data-held/.test(r.sel)).map((r) => r.sel), []);
});

test('G11 styles: no still bar is left; under reduced motion the fill stays still', () => {
  const rules = sheet('running-detail-bar.css');
  assert.equal(rules.find((r) => /data-still/.test(r.sel)), undefined, '08-7b: no data-still rule');
  const reduced = rules.find((r) => /prefers-reduced-motion:\s*reduce/.test(r.media) && r.sel.split(',').some((s) => s.trim() === '.run-prog-fill'));
  assert.ok(reduced, 'the reduced-motion rule still lists .run-prog-fill');
  assert.match(reduced.body, /transition\s*:\s*none/);
});
