// ui/public/chat/widget-size.mjs — the three heights of the cards beside a chat (chat widgets fixes C14, D13): Small,
// Medium and Large, nothing between. A card takes the smallest that holds what it shows (`data-size`, whose
// `min-height` is the size's token in shell/self-hosted.css); a folded card is a row, not a size. The column fits each
// card once per key (what gives the card its height, and the column's width), so a repaint, the clock's tick and a
// relayout read no layout. No DOM of its own: it reads and writes the card it is given.

/** The tokens' numbers (`--h-widget-s`, `--h-widget-m`, `--h-widget-l`; a test holds the two together). */
export const CARD_HEIGHTS = Object.freeze({ s: 136, m: 256, l: 408 });
const ORDER = Object.freeze(['s', 'm', 'l']);

/** card element → the key it was last fitted at. */
const fitted = new WeakMap();

/**
 * The smallest size whose height is at least `px`; Large over Large (the card grows past it by its `min-height`).
 * @param {number} px
 * @returns {'s'|'m'|'l'}
 */
export function sizeFor(px) {
  return ORDER.find((s) => px <= CARD_HEIGHTS[s]) || 'l';
}

/**
 * Size a card for `key`. An equal key does nothing (no layout read). A measure of 0 means the card is not laid out (its
 * column is `display:none`, it is not in the document yet): nothing is written and no key kept, so the next call
 * measures. Else the card is measured at Small and takes the size that holds it; with `grow` it is measured as it
 * stands and never gets smaller than its last size.
 * @param {Element} el
 * @param {{ key: string, measure?: (el: Element) => number, grow?: boolean }} opts
 */
export function fitCard(el, { key, measure = (n) => n.offsetHeight, grow = false }) {
  if (fitted.get(el) === key) return;
  const first = Number(measure(el)) || 0;
  if (first <= 0) return;
  fitted.set(el, key);
  const cur = el.getAttribute('data-size');
  let next;
  if (grow) {
    // Measured at the size it has: what it holds pushes past the floor, or the floor stays.
    const was = ORDER.indexOf(cur);
    next = ORDER[Math.max(was, ORDER.indexOf(sizeFor(first)))];
  } else {
    let h = first;
    if (cur !== 's') {
      el.setAttribute('data-size', 's');
      // With no size the card already stood at Small's floor (the cards' bare rules): the first read holds.
      if (cur) h = Number(measure(el)) || 0;
    }
    next = sizeFor(h);
  }
  if (el.getAttribute('data-size') !== next) el.setAttribute('data-size', next);
}

/** The card's key is dropped: the next `fitCard` measures it whatever its key (a fold, a hide, the fonts loaded). */
export function forgetFit(el) {
  fitted.delete(el);
}
