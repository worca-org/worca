export function createScrollPin(ctx) {
  const { doc, win, now, st, el } = ctx;
  let intentAt = null;
  let held = false;

  const USER_SCROLL_MS = 600;
  const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
  function noteScrollIntent() { intentAt = now(); }
  function onScrollPress() { held = true; noteScrollIntent(); }
  function onScrollRelease() { if (held) { held = false; noteScrollIntent(); } }
  function onScrollKey(e) {
    const tg = e.target;
    if (tg !== doc.body && !(tg && el.transcript.contains(tg))) return;
    const field = !!tg && (tg.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName || ''));
    if (e.key === 'Tab' || (!field && (SCROLL_KEYS.has(e.key) || e.key === 'Enter'))) noteScrollIntent();
  }
  function userScrolling() {
    return held || (intentAt != null && now() - intentAt < USER_SCROLL_MS);
  }

  function updatePinFromScroll() {
    st.moments?.paintCurrent();
    const t = el.transcript;
    if (st.pinned && st.pinWrite != null && t.scrollTop >= st.pinWrite) {
      st.pinWrite = null;
      applyPin();
      st.scrollSeen = t.scrollTop;
      return;
    }
    st.pinWrite = null;
    const atBottom = t.scrollHeight - t.scrollTop - t.clientHeight < 24;
    if (!userScrolling()) {
      if (st.pinned) applyPin();
      else if (atBottom) { st.pinned = true; if (el.jump) el.jump.hidden = true; }
      st.scrollSeen = t.scrollTop;
      return;
    }
    const up = st.scrollSeen == null || t.scrollTop < st.scrollSeen - 1;
    if (st.pinned && !atBottom && !up) {
      applyPin();
      if (el.jump) el.jump.hidden = true;
    } else {
      st.pinned = atBottom;
      if (el.jump) el.jump.hidden = st.pinned;
    }
    st.scrollSeen = t.scrollTop;
  }

  function applyPin() {
    if (!st.open) return;
    const t = el.transcript;
    if (st.restoreTop != null && t.clientHeight > 0) {
      const top = st.restoreTop;
      st.restoreTop = null;
      if (!st.pinned) { t.scrollTop = top; st.scrollSeen = t.scrollTop; }
    }
    if (st.pinned) {
      const max = t.scrollHeight - t.clientHeight;
      if (max > 0 && t.scrollTop < max) { t.scrollTop = t.scrollHeight; st.pinWrite = t.scrollTop; st.scrollSeen = t.scrollTop; }
    }
    if (el.jump) el.jump.hidden = st.pinned;
  }

  function keepInPlace(control, change) {
    const t = el.transcript;
    const before = control.getBoundingClientRect().top;
    change();
    const moved = control.getBoundingClientRect().top - before;
    if (moved) t.scrollTop += moved;
    st.scrollSeen = t.scrollTop;
    st.pinWrite = null;
    st.pinned = t.scrollHeight - t.scrollTop - t.clientHeight < 24;
    if (el.jump) el.jump.hidden = st.pinned;
  }

  function jumpToLatest() {
    st.pinned = true;
    st.restoreTop = null;
    el.transcript.scrollTop = el.transcript.scrollHeight;
    st.pinWrite = el.transcript.scrollTop;
    st.scrollSeen = st.pinWrite;
    if (el.jump) el.jump.hidden = true;
  }

  function listen() {
    doc.addEventListener('keydown', onScrollKey, true);
    doc.addEventListener('pointerup', onScrollRelease, true);
    doc.addEventListener('pointercancel', onScrollRelease, true);
    win.addEventListener('blur', onScrollRelease);
  }
  function destroy() {
    doc.removeEventListener('keydown', onScrollKey, true);
    doc.removeEventListener('pointerup', onScrollRelease, true);
    doc.removeEventListener('pointercancel', onScrollRelease, true);
    win.removeEventListener('blur', onScrollRelease);
  }

  return { noteScrollIntent, onScrollPress, updatePinFromScroll, applyPin, keepInPlace, jumpToLatest,
    listen, destroy };
}
