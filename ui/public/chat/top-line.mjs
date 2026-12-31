import { momentTitle } from './moments.mjs';
import { parseQuotedMessage } from '../pinpoint-model.mjs';
import { copyButton, copyFromButton } from '../copy-button.mjs';

const SWAP_MS = 160;
const INSET = 8;
const FADE = 24;
const LABEL_PREFIX = 'Go to your message: ';
const LABEL_MAX = 80;

export function lineText(row) {
  const { quote, rest } = parseQuotedMessage(row.text || '');
  const shown = quote ? rest : (row.text || '');
  return shown.trim() ? { text: shown, copy: shown } : { text: momentTitle(row), copy: null };
}

export function lineLabel(text) {
  const chars = Array.from(String(text).replace(/\s+/g, ' ').trim());
  const excerpt = chars.length > LABEL_MAX ? `${chars.slice(0, LABEL_MAX - 1).join('')}…` : chars.join('');
  return LABEL_PREFIX + excerpt;
}

export function topLineTurn(spans, { scrollTop, ground }) {
  let i = -1;
  for (let k = 0; k < spans.length; k += 1) if (spans[k] && spans[k].bottom <= scrollTop) i = k;
  return i >= 0 && spans[i].end > scrollTop + ground ? i : -1;
}

export function mountTopLine({ doc, win, scroller, column, page, turns, rowEl, reveal, raf, motionOk, measureCards, paintJump,
  switching = () => false, minHeight = 240 }) {
  const band = doc.createElement('div');
  band.className = 'msg-line-band chat-top-line';
  const line = doc.createElement('div');
  line.className = 'msg-line is-away';
  const go = doc.createElement('button');
  go.type = 'button';
  go.className = 'msg-line-go';
  const text = doc.createElement('span');
  text.className = 'msg-line-text';
  text.setAttribute('dir', 'auto');
  go.appendChild(text);
  line.appendChild(go);
  band.appendChild(line);
  scroller.insertBefore(band, column);

  let dead = false;
  let list = [];
  let spans = [];
  let slot = 56;
  let reach = 0;
  let shown = -1;
  let shownId = null;
  let copyValue = null;
  let copyBtn = null;
  let refreshArmed = false;
  let paintArmed = false;
  let instantNext = true;
  let swapTimer = null;

  function measureCut() {
    const open = line.matches(':hover, :focus-within');
    text.classList.toggle('is-cut', open ? text.scrollHeight > text.clientHeight + 1 : text.scrollWidth > go.clientWidth + 1);
  }

  function setContent(row) {
    const { text: words, copy } = lineText(row);
    text.textContent = words;
    text.setAttribute('data-line', words);
    go.setAttribute('aria-label', lineLabel(words));
    copyValue = copy;
    if (copy && !copyBtn) {
      copyBtn = copyButton(doc, { name: 'Copy message', cls: 'msg-copy' });
      copyBtn.addEventListener('click', () => { void copyFromButton(copyBtn, copyValue); });
      line.appendChild(copyBtn);
    } else if (!copy && copyBtn) {
      copyBtn.remove();
      copyBtn = null;
    }
    measureCut();
  }

  function clearSwap() {
    if (swapTimer != null) { win.clearTimeout(swapTimer); swapTimer = null; }
  }

  function show(index, instant) {
    const row = list[index].user;
    const wasShown = shown >= 0;
    shown = index;
    shownId = row.id;
    clearSwap();
    if (!wasShown || instant || !motionOk()) {
      setContent(row);
      text.classList.remove('is-away');
      line.classList.remove('is-away');
      return;
    }
    text.classList.add('is-away');
    swapTimer = win.setTimeout(() => {
      swapTimer = null;
      if (dead) return;
      setContent(row);
      text.classList.remove('is-away');
    }, SWAP_MS);
  }

  function hide() {
    clearSwap();
    shown = -1;
    shownId = null;
    line.classList.add('is-away');
  }

  function paint(instant = false) {
    if (dead) return;
    const off = page.dataset.view !== 'thread' || switching() || !list.length || scroller.clientHeight < minHeight;
    const index = off ? -1 : topLineTurn(spans, { scrollTop: scroller.scrollTop, ground: reach + slot + FADE });
    if (index < 0) { if (shown >= 0) hide(); } else if (index !== shown || list[index].user.id !== shownId) show(index, instant);
    paintJump();
  }

  const bandVars = {};
  function setBand(name, px) {
    if (bandVars[name] === px) return;
    bandVars[name] = px;
    band.style.setProperty(name, `${px}px`);
  }

  function measure() {
    list = turns();
    const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
    spans = list.map((turn) => {
      const node = rowEl(turn.user.id);
      if (!node || !node.isConnected) return null;
      const r = node.getBoundingClientRect();
      let end = r.bottom - base;
      for (const row of turn.rows) {
        const el = rowEl(row.id);
        if (!el || !el.isConnected) continue;
        const box = el.getBoundingClientRect();
        if (box.height > 0) end = Math.max(end, box.bottom - base);
      }
      return { top: r.top - base, bottom: r.bottom - base, end };
    });
    if (shown >= 0) {
      if (!line.matches(':hover, :focus-within') && line.offsetHeight) slot = INSET + line.offsetHeight;
      measureCut();
    }
    reach = parseFloat(win.getComputedStyle(scroller).paddingTop) || 0;
    setBand('--msg-line-reach', reach);
    setBand('--msg-line-ground', slot + FADE);
    measureCards();
  }

  function refresh({ instant = false } = {}) {
    if (instant) instantNext = true;
    if (refreshArmed || dead) return;
    refreshArmed = true;
    raf(() => {
      refreshArmed = false;
      if (dead) return;
      measure();
      const now = instantNext;
      instantNext = false;
      paint(now);
    });
  }

  function schedule() {
    if (paintArmed || dead) return;
    paintArmed = true;
    raf(() => { paintArmed = false; paint(); });
  }

  function reset() {
    hide();
    list = [];
    spans = [];
    instantNext = true;
  }

  function onGo() {
    if (shownId == null) return;
    const node = rowEl(shownId);
    if (node) reveal(node);
  }

  let tabbing = false;
  let tabTimer = null;
  function clearTabbing() { tabbing = false; tabTimer = null; }
  function onKeydown(e) {
    if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return;
    tabbing = true;
    if (tabTimer != null) win.clearTimeout(tabTimer);
    tabTimer = win.setTimeout(clearTabbing, 0);
  }

  function onFocusIn(e) {
    const t = e.target;
    if (!tabbing || shown < 0 || !t || typeof t.getBoundingClientRect !== 'function' || line.contains(t)) return;
    const overlap = line.getBoundingClientRect().bottom + INSET - t.getBoundingClientRect().top;
    if (overlap > 0) scroller.scrollTop -= overlap;
  }

  go.addEventListener('click', onGo);
  for (const type of ['pointerenter', 'pointerleave', 'focusin', 'focusout']) line.addEventListener(type, measureCut);
  column.addEventListener('focusin', onFocusIn);
  const onRowAnimationEnd = () => refresh();
  column.addEventListener('animationend', onRowAnimationEnd);
  doc.addEventListener('keydown', onKeydown, true);
  let ro = null;
  if (typeof win.ResizeObserver === 'function') {
    ro = new win.ResizeObserver(() => refresh());
    ro.observe(scroller);
    ro.observe(column);
  }

  function destroy() {
    dead = true;
    clearSwap();
    if (ro) { ro.disconnect(); ro = null; }
    column.removeEventListener('focusin', onFocusIn);
    column.removeEventListener('animationend', onRowAnimationEnd);
    doc.removeEventListener('keydown', onKeydown, true);
    if (tabTimer != null) { win.clearTimeout(tabTimer); tabTimer = null; }
    band.remove();
  }

  return { refresh, schedule, paint: () => paint(), reset, height: () => slot, shownId: () => shownId, destroy };
}
