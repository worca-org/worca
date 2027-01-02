import { cardStatus } from './moments.mjs';

export function jumpState({ pinned, newBelow, waitingBelow }) {
  const dot = waitingBelow > 0 ? 'wait' : newBelow ? 'ink' : null;
  const name = dot === 'wait' ? 'Waiting for you below' : dot === 'ink' ? 'New answer below' : 'Jump to latest';
  return { shown: !pinned, dot, name };
}

export function createScrollPin(ctx) {
  const { doc, win, now, st, el } = ctx;
  let intentAt = null;
  let held = false;
  let newBelow = false;
  let seeding = true;
  let cards = [];
  let waiting = [];
  const known = new Set();
  let painted = null;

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

  function viewBottom() { return el.transcript.scrollTop + el.transcript.clientHeight; }

  function calm() { return el.page.dataset.view === 'thread' && !ctx.switching(); }

  function paintJump() {
    const jump = el.jump;
    if (!jump) return;
    if (st.pinned) newBelow = false;
    waiting = calm() ? cards.filter((c) => c.wait && c.top > viewBottom()).sort((a, b) => a.top - b.top) : [];
    const state = jumpState({ pinned: st.pinned, newBelow: calm() && newBelow, waitingBelow: waiting.length });
    const key = `${state.shown}|${state.dot}`;
    if (painted === key) return;
    painted = key;
    jump.classList.toggle('is-away', !state.shown);
    const dot = jump.querySelector(':scope > .btn-dot');
    if (dot) {
      dot.hidden = !state.dot;
      if (state.dot === 'wait') dot.dataset.tone = 'wait'; else delete dot.dataset.tone;
    }
    jump.setAttribute('aria-label', state.name);
    jump.title = state.name;
  }

  function measureCards() {
    if (!st.open || el.transcript.clientHeight === 0) return;
    if (!st.cardEls || !st.model) { cards = []; return; }
    const t = el.transcript;
    const base = t.getBoundingClientRect().top - t.scrollTop;
    const next = [];
    for (const [id, built] of st.cardEls) {
      const node = built && built.el;
      const block = st.model.findCard(id)?.block;
      if (!node || !node.isConnected || !block) continue;
      next.push({ id, top: node.getBoundingClientRect().top - base, wait: cardStatus({ block, el: node })?.tone === 'wait' });
    }
    cards = next;
    for (const c of cards) {
      if (!seeding && !known.has(c.id) && !st.pinned && c.top > viewBottom()) newBelow = true;
      known.add(c.id);
    }
    if (cards.length || st.model.messages().length) seeding = false;
    paintJump();
  }

  function noteReplyEnded() {
    if (st.pinned) return;
    newBelow = true;
    paintJump();
  }

  function resetPlace({ keep = false } = {}) {
    if (!keep) {
      newBelow = false;
      known.clear();
      seeding = true;
    }
    cards = [];
    painted = null;
    paintJump();
  }

  function onJumpClick() {
    if (waiting.length) {
      const target = st.cardEls.get(waiting[0].id)?.el;
      if (target && ctx.revealNode(target)) {
        if (!target.hasAttribute('tabindex') && target.tabIndex < 0) target.setAttribute('tabindex', '-1');
        target.focus({ preventScroll: true });
        paintJump();
        return;
      }
    }
    jumpToLatest();
  }

  function updatePinFromScroll() {
    st.moments?.paintCurrent();
    st.topLine?.schedule();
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
      else if (atBottom) { st.pinned = true; paintJump(); }
      st.scrollSeen = t.scrollTop;
      return;
    }
    const up = st.scrollSeen == null || t.scrollTop < st.scrollSeen - 1;
    if (st.pinned && !atBottom && !up) {
      applyPin();
      paintJump();
    } else {
      st.pinned = atBottom;
      paintJump();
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
    paintJump();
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
    paintJump();
  }

  function jumpToLatest() {
    st.pinned = true;
    st.restoreTop = null;
    el.transcript.scrollTop = el.transcript.scrollHeight;
    st.pinWrite = el.transcript.scrollTop;
    st.scrollSeen = st.pinWrite;
    paintJump();
  }

  const unwatch = ctx.watch ? ctx.watch((kind) => { if (kind === 'thread') resetPlace(); }) : () => {};

  function listen() {
    doc.addEventListener('keydown', onScrollKey, true);
    doc.addEventListener('pointerup', onScrollRelease, true);
    doc.addEventListener('pointercancel', onScrollRelease, true);
    win.addEventListener('blur', onScrollRelease);
  }
  function destroy() {
    unwatch();
    doc.removeEventListener('keydown', onScrollKey, true);
    doc.removeEventListener('pointerup', onScrollRelease, true);
    doc.removeEventListener('pointercancel', onScrollRelease, true);
    win.removeEventListener('blur', onScrollRelease);
  }

  return { noteScrollIntent, onScrollPress, updatePinFromScroll, applyPin, keepInPlace, jumpToLatest,
    paintJump, measureCards, noteReplyEnded, resetPlace, onJumpClick, listen, destroy };
}
