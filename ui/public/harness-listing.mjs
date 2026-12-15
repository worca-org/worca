// ui/public/harness-listing.mjs — which harnesses a picker that STARTS something lists (New run's Default harness, the
// step model picker of New run › Agents), by the rules Chat's model picker follows (ask-engine.mjs pickerGroups,
// askCatalog dropping an Off engine's models; docs/models.md § Chat):
//   - 'list'  on and installed here, or installed but signed out (one step from running), or nothing known yet;
//   - 'hide'  switched Off in Models: it never runs, so it is not offered;
//   - 'setup' its program is not installed here (readiness `cause: 'missing'`): offered only as a way to set it up.
// A harness the run or the pick is already on (`keep`) is always listed, Off or not installed, so the picker can say why
// it will not run. The settings pages (Models › Catalogue and Jobs, Settings › General) list every harness: that is
// where one is turned on again. Pure.

/**
 * @param {string} engine
 * @param {{ off?: string[], readiness?: Array<{name:string, ready?:boolean, cause?:string}>|null, keep?: string[] }} [o]
 *   off: the harnesses switched off; readiness: GET /api/engines rows (null: not read yet); keep: always listed
 * @returns {'list'|'hide'|'setup'}
 */
export function harnessListing(engine, { off = [], readiness = null, keep = [] } = {}) {
  if (Array.isArray(keep) && keep.includes(engine)) return 'list';
  if (Array.isArray(off) && off.includes(engine)) return 'hide';
  const row = Array.isArray(readiness) ? readiness.find((r) => r && r.name === engine) : null;
  if (row && !row.ready && row.cause === 'missing') return 'setup';
  return 'list';
}
