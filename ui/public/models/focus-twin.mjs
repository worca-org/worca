// ui/public/models/focus-twin.mjs — the focus through a redraw of a Models tab, which draws every control anew.

/**
 * Called before the redraw of `host`; call its answer after it. The control that had the focus gives it to its twin: the one
 * with the same `keyOf(node)`, at the same place among its look-alikes. A text field that still reads the same keeps its
 * caret. '' = a control that is not followed; nothing happens either when the focus was elsewhere or the twin is gone.
 */
export function focusTwin(host, keyOf) {
  const had = host?.contains(document.activeElement) ? document.activeElement : null;
  const key = had && keyOf(had);
  if (!key) return () => {};
  const twins = () => [...host.querySelectorAll('button, input, select')].filter((n) => keyOf(n) === key);
  const nth = Math.max(twins().indexOf(had), 0);
  const caret = Number.isInteger(had.selectionStart) ? [had.selectionStart, had.selectionEnd] : null;
  return () => {
    const all = twins();
    const next = all[Math.min(nth, all.length - 1)];
    if (!next || document.activeElement === next) return;
    next.focus({ preventScroll: true });
    if (caret && next.value === had.value) next.setSelectionRange(...caret);
  };
}
