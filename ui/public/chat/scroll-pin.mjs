// ui/public/chat/scroll-pin.mjs — the transcript's pin to the bottom: a growing reply is followed until the reader scrolls up, and
// again once they are back at the end or press Jump to latest. The pin itself (st.pinned, st.pinWrite, st.scrollSeen,
// st.restoreTop) stays on the panel's state: opening a page, switching chats and jumping to a message set it too.

/** ctx: { doc, win, now, st, el }; the elements are read when an event comes, so it can be made before the page is built. */
export function createScrollPin(ctx) {
  const { doc, win, now, st, el } = ctx;
  let intentAt = null;   // now() of the last wheel, touch, press or key on the transcript
  let held = false;      // a press on the transcript (its scrollbar) is held until pointerup

  // Only the reader's own scroll UP (wheel, touch, a press on the transcript or its scrollbar, a key on the
  // transcript) leaves the bottom; a scroll down toward an end the stream keeps moving away follows it. A scroll the
  // browser makes after a layout change (a clamp while a card measures) is not theirs. Tab, and Enter/Space on a
  // control, count: they can scroll a card control into view.
  const USER_SCROLL_MS = 600;
  const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
  function noteScrollIntent() { intentAt = now(); }
  function onScrollPress() { held = true; noteScrollIntent(); }
  function onScrollRelease() { if (held) { held = false; noteScrollIntent(); } }
  function onScrollKey(e) {
    const tg = e.target;
    if (tg !== doc.body && !(tg && el.transcript.contains(tg))) return;   // keys in the Chats list or a menu: not ours
    const field = !!tg && (tg.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName || ''));
    if (e.key === 'Tab' || (!field && (SCROLL_KEYS.has(e.key) || e.key === 'Enter'))) noteScrollIntent();
  }
  function userScrolling() {
    return held || (intentAt != null && now() - intentAt < USER_SCROLL_MS);
  }

  function updatePinFromScroll() {
    st.moments?.paintCurrent();
    const t = el.transcript;
    // The scroll event of our OWN pin write (applyPin, jumpToLatest) can arrive after the column grew again (a card's
    // graph laying out): that is not the user leaving the bottom — stay pinned and follow. A user scroll up from
    // there reads below the written position and unpins as before.
    if (st.pinned && st.pinWrite != null && t.scrollTop >= st.pinWrite) {
      st.pinWrite = null;
      applyPin();
      st.scrollSeen = t.scrollTop;
      return;
    }
    st.pinWrite = null;
    const atBottom = t.scrollHeight - t.scrollTop - t.clientHeight < 24;
    if (!userScrolling()) {                          // not the reader: never unpins; reaching the bottom re-pins
      if (st.pinned) applyPin();
      else if (atBottom) { st.pinned = true; if (el.jump) el.jump.hidden = true; }
      st.scrollSeen = t.scrollTop;
      return;
    }
    // The reader's scroll. Down (more than 1px, for a fractional scrollTop at zoom) while pinned, short of an end the
    // stream moved further: keep following. Up, or an unknown direction: the bottom decides, as before.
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
    if (st.restoreTop != null && t.clientHeight > 0) {   // a same-chat return, unpinned, once the page has a box
      const top = st.restoreTop;
      st.restoreTop = null;
      if (!st.pinned) { t.scrollTop = top; st.scrollSeen = t.scrollTop; }
    }
    if (st.pinned) {
      // Only when the bottom has actually moved away. flush() runs this on EVERY
      // rAF of a stream, and an unconditional write re-snapped the scrollport on
      // each one — which is what turned a growing answer into a twitch.
      const max = t.scrollHeight - t.clientHeight;
      if (max > 0 && t.scrollTop < max) { t.scrollTop = t.scrollHeight; st.pinWrite = t.scrollTop; st.scrollSeen = t.scrollTop; }
    }
    if (el.jump) el.jump.hidden = st.pinned;
  }

  /** A user toggle (an activity head, a command's output) opens or closes content below its control. The pin was
   *  written to follow a growing stream: pinned to the end, applyPin() (the next frame, the column's ResizeObserver)
   *  would follow the opened body and scroll the clicked control off the top. So the control keeps its place on
   *  screen, and the pin follows the new geometry, as after a user scroll: a body opened past the end leaves it,
   *  one closed back at the end pins again. */
  function keepInPlace(control, change) {
    const t = el.transcript;
    const before = control.getBoundingClientRect().top;
    change();
    const moved = control.getBoundingClientRect().top - before;
    if (moved) t.scrollTop += moved;
    st.scrollSeen = t.scrollTop;   // the toggle's geometry is a fresh baseline, moved or not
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

  /** The listeners a press needs beyond the transcript: keys, and the release wherever the pointer is by then. */
  function listen() {
    doc.addEventListener('keydown', onScrollKey, true);
    doc.addEventListener('pointerup', onScrollRelease, true);
    doc.addEventListener('pointercancel', onScrollRelease, true);
    win.addEventListener('blur', onScrollRelease);    // a release outside the window never reaches the document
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
