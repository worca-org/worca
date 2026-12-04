// shaperPickIds: which stored workflow ids a Shaper run reads its project node picks from (lowest layer first).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shaperPickIds } from '../src/core/graph/builtin-workflows.mjs';

test('shaperPickIds: non-UX Shaper ids read wf_shape then themselves', () => {
  assert.deepEqual(shaperPickIds('wf_shape'), ['wf_shape']);
  for (const id of ['wf_shape_req', 'wf_shape_slice_req', 'wf_shape_verify', 'wf_shape_slice']) {
    assert.deepEqual(shaperPickIds(id), ['wf_shape', id]);
  }
});

test('shaperPickIds: UX ids read wf_shape, then wf_shape_ux, then themselves', () => {
  assert.deepEqual(shaperPickIds('wf_shape_ux'), ['wf_shape', 'wf_shape_ux']);
  for (const id of ['wf_shape_ux_req', 'wf_shape_ux_slice_req']) {
    assert.deepEqual(shaperPickIds(id), ['wf_shape', 'wf_shape_ux', id]);
  }
});

test('shaperPickIds: an ordinary id maps to itself only', () => {
  for (const id of ['wf_default', 'wf_lean', 'wf_x', '__proto__', '', undefined]) {
    assert.deepEqual(shaperPickIds(id), [id]);
  }
});

test('shaperPickIds: the result is frozen and has no duplicates', () => {
  for (const id of ['wf_shape', 'wf_shape_ux', 'wf_shape_ux_req', 'wf_shape_verify', 'wf_x']) {
    const r = shaperPickIds(id);
    assert.ok(Object.isFrozen(r));
    assert.equal(new Set(r).size, r.length);
  }
});

test('shaperPickHome is re-exported from builtin-workflows as the shared function', async () => {
  const shared = await import('../src/shared/shape/pick-home.mjs');
  const bw = await import('../src/core/graph/builtin-workflows.mjs');
  assert.equal(bw.shaperPickHome, shared.shaperPickHome);
  assert.equal(bw.SHAPER_PICK_HOME, 'wf_shape');
});
