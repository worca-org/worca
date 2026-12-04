// Folds a burst of `shape-feature` frames into one refresh pass: a fixed window opens on the first frame and is
// never extended, so a steady stream still refreshes every window.
export const SHAPE_FEATURE_BURST_MS = 200;

export function createFeatureRefreshBurst({ run, delayMs = SHAPE_FEATURE_BURST_MS }) {
  let open = false;
  let ids = new Set();   // null once any frame had no id ("all")
  function fire() {
    const folded = ids;
    open = false;
    ids = new Set();
    run(folded);
  }
  return {
    add(id) {
      if (typeof id === 'string' && id) { if (ids) ids.add(id); } else ids = null;
      if (open) return;
      open = true;
      const d = typeof delayMs === 'function' ? delayMs() : delayMs;
      setTimeout(fire, Number.isFinite(d) && d >= 0 ? d : SHAPE_FEATURE_BURST_MS);
    },
    pending: () => open,
  };
}
