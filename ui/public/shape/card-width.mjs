// ui/public/shape/card-width.mjs — the one 520px card rule (flag shaperSmallRuns): a card this wide or less is narrow.
// The Story fold and the first step's Effort row both read it, so the two cannot disagree.

/** A card of this width or less is narrow. */
export const NARROW_CARD_MAX = 520;

/** Calls `onWidth(card.clientWidth)` now and on each size change of the card, skipping widths of 0 or less (a
 *  detached card). Without a card it does nothing; without a ResizeObserver it reports once. */
export function watchCardWidth(doc, card, onWidth) {
  if (!card) return;
  const report = () => {
    const width = card.clientWidth;
    if (width > 0) onWidth(width);
  };
  report();
  const Observer = doc?.defaultView?.ResizeObserver || globalThis.ResizeObserver;
  if (typeof Observer !== 'function') return;
  new Observer(report).observe(card);
}
