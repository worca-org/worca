// Folds a burst of server frames into one refresh pass. Without `maxMs` a fixed window opens on the first frame and is
// never extended, so a steady stream still refreshes every window. With `maxMs` the window is trailing: each frame
// re-arms the quiet timer (`delayMs`), but the pass never fires later than `maxMs` after the window's first frame.
export const SHAPE_FEATURE_BURST_MS = 200;
export const FRAME_REFRESH_QUIET_MS = 250;
export const FRAME_REFRESH_MAX_MS = 1000;

const valid = (n) => Number.isFinite(n) && n >= 0;

export function createFeatureRefreshBurst({ run, delayMs = SHAPE_FEATURE_BURST_MS, maxMs }) {
  let open = false;
  let ids = new Set();   // null once any frame had no id ("all")
  let timer = null;
  let first = 0;
  let quiet = 0;
  let cap = 0;
  let trailing = false;
  function fire() {
    const folded = ids;
    open = false;
    timer = null;
    ids = new Set();
    run(folded);
  }
  function trigger() {
    const now = Date.now();
    if (!open) {
      open = true;
      first = now;
      const d = typeof delayMs === 'function' ? delayMs() : delayMs;
      quiet = valid(d) ? d : SHAPE_FEATURE_BURST_MS;
      trailing = maxMs !== undefined;
      const m = typeof maxMs === 'function' ? maxMs() : maxMs;
      cap = Math.max(quiet, valid(m) ? m : quiet);
    } else if (!trailing) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(fire, Math.max(0, Math.min(now + quiet, first + cap) - now));
  }
  return {
    add(id) {
      if (typeof id === 'string' && id) { if (ids) ids.add(id); } else ids = null;
      trigger();
    },
    poke: trigger,
    pending: () => open,
  };
}
