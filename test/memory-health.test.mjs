import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryHealth, renderDefragBrief, alwaysOnTotals } from '../src/core/memory-store.mjs';

const CAPS = { softBytesPerFile: 100, hardBytesPerFile: 200, maxFilesPerScope: 10, hookMaxChars: 160, defrag: { writes: 4, files: 5, bytesPct: 60, alwaysOnBytes: 300 } };
const NOW = '2026-09-09T10:00:00.000Z';
const file = (name, bytes, over = {}) => ({ name, description: `Hook ${name}`, paths: [], source: 'user', updated: NOW, bytes, hasFrontmatter: true, hash: name, ...over });
const STATE = { writesSinceDefrag: 0, lastWriteAt: null, lastDefragAt: null, lastDefragRunId: null };

test('alwaysOnTotals: sums path-less and role-less notes over global, project and team', () => {
  const t = alwaysOnTotals({
    global: [file('g1', 100), file('g2', 50, { roles: ['implementer'] })],
    project: [file('p1', 30), file('p2', 40, { paths: ['src/**'] })],
    team: [file('t1', 200), file('t2', 10, { roles: ['reviewer'], paths: ['x/**'] })],
  });
  assert.deepEqual(t, { total: 330, files: 3, byScope: { global: { bytes: 100, files: 1 }, project: { bytes: 30, files: 1 }, team: { bytes: 200, files: 1 } } });
  assert.equal(alwaysOnTotals(null).total, 0);
});

test('renderDefragBrief with loaded totals: the budget is the total, the reason is added over it and named per scope', () => {
  const h = memoryHealth([file('a', 10)], STATE, CAPS);
  assert.equal(h.level, 'ok');
  const over = alwaysOnTotals({ global: [file('g', 100)], project: [file('a', 10)], team: [file('t', 250)] });
  const brief = renderDefragBrief(h, CAPS, over);
  assert.doesNotMatch(brief, /^- 360 bytes/m, 'the total is context, never a reason the agent must clear');
  assert.match(brief, /No threshold is crossed/);
  assert.match(brief, /Context \(not a condition for finishing\): 360 bytes load into every agent across all scopes \(100 global, 10 project, 250 team\), over the 300 limit/);
  assert.match(brief, /across ALL scopes[^\n]*under 300 bytes in total — now 360 in 3 files \(100 global, 10 project, 250 team\)/);
  assert.match(brief, /This scope holds 10 of it in 1 file/);
  assert.match(brief, /WITHOUT `paths` or `roles`/);
  const under = renderDefragBrief(h, CAPS, alwaysOnTotals({ project: [file('a', 10)] }));
  assert.match(under, /No threshold is crossed/);
  assert.doesNotMatch(under, /Context \(not a condition/);
  assert.equal(renderDefragBrief(h, CAPS, over), brief);
});
