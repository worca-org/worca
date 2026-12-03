// shaperPickHome: every Shaper id stores its node picks under wf_shape; other ids are untouched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shaperPickHome, SHAPER_PICK_IDS, SHAPER_PICK_HOME } from '../src/shared/shape/pick-home.mjs';
import { shaperPickIds } from '../src/core/graph/builtin-workflows.mjs';

test('shaperPickHome: every Shaper id maps to wf_shape', () => {
  assert.equal(SHAPER_PICK_HOME, 'wf_shape');
  for (const id of SHAPER_PICK_IDS) assert.equal(shaperPickHome(id), 'wf_shape', id);
});

test('shaperPickHome: ordinary ids and non-strings come back unchanged', () => {
  for (const v of ['wf_default', 'wf_lean', 'wf_x', 'wf_shape_custom', '', '__proto__']) assert.equal(shaperPickHome(v), v);
  for (const v of [undefined, null, 3, {}]) assert.equal(shaperPickHome(v), v);
});

test('SHAPER_PICK_IDS: frozen, in migration rank order', () => {
  assert.ok(Object.isFrozen(SHAPER_PICK_IDS));
  assert.deepEqual([...SHAPER_PICK_IDS], ['wf_shape', 'wf_shape_ux', 'wf_shape_req', 'wf_shape_slice_req', 'wf_shape_verify',
    'wf_shape_ux_req', 'wf_shape_ux_slice_req', 'wf_shape_slice']);
});

test('the save side and the read side name the same family', () => {
  for (const id of [...SHAPER_PICK_IDS, 'wf_default', 'wf_lean', 'wf_x']) assert.equal(shaperPickHome(id), shaperPickIds(id)[0], id);
});
