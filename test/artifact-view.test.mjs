import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, artifactsByNodeCycle } from '../ui/public/artifacts/render.mjs';

test('escapeHtml escapes the five metacharacters', () => {
  assert.equal(escapeHtml(`<a & "b" 'c'>`), '&lt;a &amp; &quot;b&quot; &#39;c&#39;&gt;');
});

test('artifactsByNodeCycle groups by nodeId then cycle, null -> run bucket', () => {
  const groups = artifactsByNodeCycle([
    { nodeId: 'planner', cycle: 0, relPath: 'plan.md' },
    { nodeId: 'planner', cycle: 1, relPath: 'plan-v2.md' },
    { nodeId: 'planner', cycle: 0, relPath: 'extra.md' },
    { nodeId: null, cycle: null, relPath: 'prompt.md' },
  ]);
  assert.deepEqual([...groups.keys()], ['planner', '__run__']);
  assert.equal(groups.get('planner').get(0).length, 2);
  assert.equal(groups.get('planner').get(1).length, 1);
  assert.equal(groups.get('__run__').get(0).length, 1);
  assert.equal(groups.get('__run__').get(0)[0].relPath, 'prompt.md');
});
