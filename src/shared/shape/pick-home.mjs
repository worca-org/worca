// The one stored home of Shaper agent picks. Browser-loadable (the card imports it), so no imports.
export const SHAPER_PICK_HOME = 'wf_shape';

/** Every id that names a Shaper run or variant, home first; the order is the migration's rank. */
export const SHAPER_PICK_IDS = Object.freeze([
  'wf_shape', 'wf_shape_ux', 'wf_shape_req', 'wf_shape_slice_req', 'wf_shape_verify',
  'wf_shape_ux_req', 'wf_shape_ux_slice_req', 'wf_shape_slice',
]);

/** The id a Shaper node pick is stored under: wf_shape for any Shaper id, anything else comes back unchanged. */
export function shaperPickHome(workflowId) {
  return typeof workflowId === 'string' && SHAPER_PICK_IDS.includes(workflowId) ? SHAPER_PICK_HOME : workflowId;
}
