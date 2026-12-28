export const RUN_NARROW_W = 760;

export function runScreenNarrow(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return false;
  const w = el.getBoundingClientRect().width;
  return w > 0 && w < RUN_NARROW_W;
}
