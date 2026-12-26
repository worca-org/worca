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
