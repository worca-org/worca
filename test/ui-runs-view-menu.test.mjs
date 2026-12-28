import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadRunsView, saveRunsView, DEFAULT_VIEW, VIEW_KEY } from '../ui/public/runs-view-menu.mjs';

const mem = (seed = {}) => {
  const m = new Map(Object.entries(seed));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
};

test('the view is remembered per browser; old keys migrate once; junk falls back to the default', () => {
  const s = mem({ 'worca-cc.runs.filter': 'live', 'worca-cc.runs.groupBy': 'project' });
  assert.deepEqual(loadRunsView(s), { show: 'running', groupBy: 'project', person: '', labels: [], tags: [] });
  assert.equal(s.m.has('worca-cc.runs.filter'), false);
  saveRunsView(s, { show: 'needs', groupBy: 'none', person: '' });
  assert.deepEqual(loadRunsView(s), { show: 'needs', groupBy: 'none', person: '', labels: [], tags: [] });
  assert.deepEqual(loadRunsView(mem({ [VIEW_KEY]: '{bad' })), DEFAULT_VIEW);
  assert.deepEqual(loadRunsView({ getItem() { throw new Error('denied'); } }), DEFAULT_VIEW);
});

