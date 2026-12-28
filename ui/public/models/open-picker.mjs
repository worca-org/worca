const OPEN = new WeakMap();

export function openPicker({ doc, win, anchor, root, place, refocus = () => null }) {
  const prev = OPEN.get(doc);
  if (prev) {
    prev.close();
    if (prev.anchor === anchor) return null;
  }
  const view = win || doc.defaultView;
  let closed = false;
  let observer = null;

  function close(focusAnchor = false) {
    if (closed) return;
    closed = true;
    if (view) {
      view.removeEventListener('keydown', onEscape, true);
      view.removeEventListener('resize', place);
    }
    doc.removeEventListener('pointerdown', onPointerDown, true);
    doc.removeEventListener('focusin', onFocusIn, true);
    doc.removeEventListener('scroll', onScroll, true);
    if (observer) observer.disconnect();
    root.remove();
    anchor.setAttribute('aria-expanded', 'false');
    if (OPEN.get(doc)?.anchor === anchor) OPEN.delete(doc);
    if (focusAnchor) { try { anchor.focus(); } catch {} }
  }

  function onEscape(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    close(true);
  }
  const outside = (t) => !!t && t.nodeType === 1 && !root.contains(t) && !anchor.contains(t);
  function onPointerDown(e) { if (outside(e.target)) close(false); }
  function onFocusIn(e) { if (outside(e.target)) close(false); }
  function onScroll(e) { if (!(e.target && e.target.nodeType === 1 && root.contains(e.target))) place(); }
  function onMutation() {
    if (closed || anchor.isConnected) return;
    const hadFocus = root.contains(doc.activeElement);
    close(false);
    if (hadFocus) {
      const next = refocus();
      if (next) { try { next.focus(); } catch {} }
    }
  }

  doc.body.append(root);
  place();
  anchor.setAttribute('aria-expanded', 'true');
  OPEN.set(doc, { anchor, close: () => close(false) });
  if (view) {
    view.addEventListener('keydown', onEscape, true);
    view.addEventListener('resize', place);
  }
  doc.addEventListener('pointerdown', onPointerDown, true);
  doc.addEventListener('focusin', onFocusIn, true);
  doc.addEventListener('scroll', onScroll, true);
  if (view && typeof view.MutationObserver === 'function') {
    observer = new view.MutationObserver(onMutation);
    observer.observe(doc.body, { childList: true, subtree: true });
  }
  return {
    close,
    pick(report) {
      if (closed) return;
      close(true);
      if (typeof report === 'function') report();
    },
  };
}

export function openPickerOf(doc) {
  return OPEN.get(doc) || null;
}
