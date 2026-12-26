import { rangeKeys } from './runs-selection.mjs';

export const LIST_NAV = 'a.runs-row, button.runs-sec-head[data-section-key]';
export const navKey = (n) => (n.dataset.rowKey ? `row:${n.dataset.rowKey}` : `sec:${n.dataset.sectionKey}`);

export function createListRove({ host, state, nav = LIST_NAV, keyOf = navKey, current = 'a.runs-row.selected',
  row = 'a.runs-row', inner = '.runs-more, .runs-expand, .runs-check' }) {
  const items = () => (host ? [...host.querySelectorAll(nav)].filter((n) => !n.closest('[hidden]')) : []);
  const find = (keys, list = items()) => keys.map((k) => list.find((x) => keyOf(x) === k)).find(Boolean) || null;
  function rove() {
    if (!host) return null;
    const list = items();
    const want = list.find((n) => keyOf(n) === state.focusKey) || host.querySelector(current)
      || list.find((n) => n.matches(row)) || list[0] || null;
    for (const n of host.querySelectorAll(nav)) n.tabIndex = n === want ? 0 : -1;
    for (const b of host.querySelectorAll(inner)) b.tabIndex = -1;
    return want;
  }
  function focus(n) {
    if (!n) return;
    n.focus();
    n.scrollIntoView?.({ block: 'nearest' });
  }
  function move(from, dir) {
    const list = items();
    const i = from ? list.indexOf(from) : -1;
    focus(i < 0 ? rove() : list[Math.max(0, Math.min(list.length - 1, i + dir))]);
  }
  function around(n, { self = false } = {}) {
    const list = items();
    const i = n ? list.indexOf(n) : -1;
    return i < 0 ? [] : [self && list[i], list[i + 1], list[i - 1]].filter(Boolean).map(keyOf);
  }
  host?.addEventListener('focusin', (e) => {
    const n = e.target.closest?.(nav);
    if (!n) return;
    state.focusKey = keyOf(n);
    for (const x of host.querySelectorAll(nav)) x.tabIndex = x === n ? 0 : -1;
  });
  return { items, find, rove, focus, move, around, keyOf };
}

export const LANDED_MS = 1500;

export function collapsedSectionOf(model, rowKey) {
  const s = (model?.sections || []).find((x) => (x.rows || []).some((r) => r.key === rowKey));
  return s && s.collapsed ? s.id : null;
}

export function paintLanded(host, state, now = Date.now()) {
  if (!host) return;
  for (const a of host.querySelectorAll('a.runs-row.is-landed')) a.classList.remove('is-landed');
  const l = state.landed;
  if (!l || now >= l.until) { state.landed = null; return; }
  const a = [...host.querySelectorAll('a.runs-row')].find((x) => navKey(x) === l.key);
  if (a) a.classList.add('is-landed');
}

export function landOn({ host, rove, state, node, fallback = () => null, win = host?.ownerDocument?.defaultView || globalThis, ms = LANDED_MS, now = Date.now() }) {
  if (!node) { const f = fallback(); if (f && typeof f.focus === 'function') f.focus(); return null; }
  state.focusKey = rove.keyOf(node);
  rove.rove();
  rove.focus(node);
  state.landed = { key: state.focusKey, until: now + ms };
  paintLanded(host, state, now);
  win.setTimeout(() => paintLanded(host, state), ms);
  return node;
}

export function paintBulkBar(bar, { label, actions = {} }) {
  if (!bar) return;
  const n = bar.querySelector('.runs-bulk-n');
  if (n) n.textContent = label;
  for (const [key, a] of Object.entries(actions)) {
    const b = bar.querySelector(`[data-bulk="${key}"]`);
    if (!b) continue;
    const c = b.querySelector('.runs-bulk-c');
    if (c) c.textContent = String(a.count);
    b.disabled = a.count === 0;
    if (a.title) b.title = a.title; else b.removeAttribute('title');
    const w = a.word != null ? b.querySelector('.runs-bulk-w') : null;
    if (w) w.textContent = a.word;
  }
}

export function bindPointerSelect({ list, visibleKeys, getAnchor, setAnchor, toggle, selectRange, win = list?.ownerDocument?.defaultView, pressMs = 500 }) {
  if (!list) return () => {};
  const w = win || globalThis;
  const keyOf = (n) => (n && n.closest ? n.closest('.runs-item')?.dataset.rowKey || '' : '');
  let press = null;
  let pressed = '';
  const cancel = () => { if (press) w.clearTimeout(press); press = null; };
  const onDown = (e) => {
    if (e.pointerType !== 'touch') return;
    const key = keyOf(e.target);
    if (!key) return;
    cancel();
    press = w.setTimeout(() => { press = null; pressed = key; toggle(key); }, pressMs);
  };
  const onClick = (e) => {
    if (pressed) { e.preventDefault(); e.stopPropagation(); pressed = ''; return; }
    const row = e.target && e.target.closest ? e.target.closest('a.runs-row') : null;
    if (!row || e.button || !(e.metaKey || e.ctrlKey || e.shiftKey)) return;
    const key = keyOf(row);
    if (!key) return;
    e.preventDefault();
    e.stopPropagation();
    const anchor = getAnchor();
    const range = e.shiftKey && anchor ? rangeKeys(visibleKeys(), anchor, key) : [];
    if (range.length) { selectRange(range); return; }
    setAnchor(key);
    toggle(key);
  };
  list.addEventListener('pointerdown', onDown);
  for (const t of ['pointerup', 'pointercancel', 'pointermove']) list.addEventListener(t, cancel);
  list.addEventListener('click', onClick, true);
  return () => {
    cancel();
    list.removeEventListener('pointerdown', onDown);
    for (const t of ['pointerup', 'pointercancel', 'pointermove']) list.removeEventListener(t, cancel);
    list.removeEventListener('click', onClick, true);
  };
}
