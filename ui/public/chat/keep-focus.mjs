export function keepFocus(root, doc) {
  const MO = doc.defaultView && doc.defaultView.MutationObserver;
  let kept = null;
  let mo = null;
  function stop() {
    kept = null;
    if (mo) { mo.disconnect(); mo = null; }
    doc.removeEventListener('pointerdown', press, true);
  }
  function press(e) { if (kept && !(e.target && kept.contains(e.target))) stop(); }
  function moved(records) {
    for (const r of records) for (const n of r.removedNodes) if (n === kept || (n.contains && n.contains(kept))) return true;
    return false;
  }
  function restore(records) {
    const node = kept;
    if (!node || doc.activeElement === node || !moved(records)) return;
    const a = doc.activeElement;
    if (!node.isConnected || (a && a !== doc.body)) { stop(); return; }
    node.focus({ preventScroll: true });
    if (doc.activeElement !== node) stop();
  }
  function onIn(e) {
    kept = e.target;
    if (!mo && MO) {
      mo = new MO(restore);
      mo.observe(root, { childList: true, subtree: true });
      doc.addEventListener('pointerdown', press, true);
    }
  }
  // Why: Chrome fires focusout with no relatedTarget when a repaint moves the control: nobody left it.
  function onOut(e) { if (e.relatedTarget && !root.contains(e.relatedTarget)) stop(); }
  root.addEventListener('focusin', onIn);
  root.addEventListener('focusout', onOut);
  return {
    stop,
    destroy() { stop(); root.removeEventListener('focusin', onIn); root.removeEventListener('focusout', onOut); },
  };
}
