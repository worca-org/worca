import { failedTitle } from '../action-errors.mjs';
import { button, h as make, setAttr } from '../dom.mjs';
import { icon } from '../icons.mjs';
import { fmtUsd } from '../../../src/shared/format.mjs';

const TOKEN_RE = /^--[a-z0-9-]+$/i;
const STATUS_CLASS_RE = /^is-[a-z-]+$/;

const tokenVar = (crew) => (typeof crew === 'string' && TOKEN_RE.test(crew) ? `var(${crew})` : '');
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));

function errorText(err) {
  if (typeof err === 'string') return err;
  return typeof err?.message === 'string' ? err.message : '';
}

export function createAgentsPanel({ doc, host, onStopAgent, onClose }) {
  const el = make(doc, 'div', 'dz-pop');
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Agents');
  el.hidden = true;
  const count = make(doc, 'span', 'dz-meta');
  const closeBtn = make(doc, 'button', 'btn btn-sm btn-quiet btn-icon');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close');
  closeBtn.title = 'Close';
  closeBtn.appendChild(icon(doc, 'x', 14));
  const head = make(doc, 'div', 'dz-pop-head');
  head.append(make(doc, 'b', null, 'Agents'), count, make(doc, 'span', 'dz-spacer'), closeBtn);
  const list = make(doc, 'div', 'dz-pop-list');
  el.append(head, list);
  host?.appendChild(el);

  let opened = false;
  let destroyed = false;
  let picked = null;
  let scrollOwed = false;
  let last = null;
  let returnTo = null;
  const entries = new Map();
  const models = new Map();
  const pending = new Set();
  const refused = new Map();

  const pics = {
    row: make(doc, 'div', 'dz-arow is-gone dz-arow-pics'),
    act: make(doc, 'span', 'dz-aact'),
    cost: make(doc, 'span', 'dz-acost'),
  };
  pics.row.append(make(doc, 'i', 'dz-adot'), make(doc, 'span', 'dz-aname', 'Pictures'), make(doc, 'span', 'dz-astat'),
    pics.act, pics.cost);

  function renderPictures() {
    const p = last?.pictures;
    const made = Number.isSafeInteger(p?.made) && p.made > 0 ? p.made : 0;
    if (made === 0) { pics.row.remove(); return; }
    pics.act.textContent = `${made} made`;
    pics.cost.textContent = typeof p.usd === 'number' && Number.isFinite(p.usd) && p.usd >= 0 ? fmtUsd(p.usd, { round: 'fixed' }) : '';
    if (list.lastElementChild !== pics.row) list.append(pics.row);
  }

  function makeEntry(agentId) {
    const e = {
      row: make(doc, 'div', 'dz-arow'),
      dot: make(doc, 'i', 'dz-adot'),
      name: make(doc, 'span', 'dz-aname'),
      stat: make(doc, 'span', 'dz-astat'),
      act: make(doc, 'span', 'dz-aact'),
      cost: make(doc, 'span', 'dz-acost'),
      stop: null,
      agentId,
    };
    e.row.append(e.dot, e.name, e.stat, e.act, e.cost);
    return e;
  }

  const stopButton = (e) => button(doc, null, { size: 'sm', variant: 'quiet', cls: 'btn-icon', icon: icon(doc, 'stop-square', 14),
    onClick: () => { stopAgent(e.agentId); } });

  function fill(e, r) {
    const id = e.agentId;
    e.row.className = 'dz-arow';
    if (r.gone === true) e.row.classList.add('is-gone');
    if (picked != null && picked === id) e.row.classList.add('is-picked');
    const bg = tokenVar(r.crew);
    if (bg) e.dot.style.background = bg;
    else e.dot.style.removeProperty('background');
    e.name.textContent = str(r.name);
    const ref = refused.get(id);
    if (ref && ref.status !== str(r.status)) refused.delete(id);
    if (refused.has(id)) {
      e.stat.className = 'dz-astat is-fail';
      e.stat.textContent = failedTitle(ref.message, 'Could not stop', 'May not have stopped');
      setAttr(e.stat, 'title', ref.message || null);
    } else {
      e.stat.className = 'dz-astat';
      if (STATUS_CLASS_RE.test(str(r.statusClass))) e.stat.classList.add(r.statusClass);
      e.stat.textContent = str(r.status);
      setAttr(e.stat, 'title', null);
    }
    e.act.textContent = str(r.action);
    setAttr(e.act, 'title', str(r.action) || null);
    e.cost.textContent = str(r.cost);
    setAttr(e.cost, 'title', str(r.costTitle) || null);
    if (r.canStop === true) {
      if (!e.stop) { e.stop = stopButton(e); e.row.appendChild(e.stop); }
      const label = `Stop ${str(r.name)}`;
      e.stop.setAttribute('aria-label', label);
      e.stop.title = label;
      e.stop.disabled = pending.has(id);
    } else if (e.stop) {
      e.stop.remove();
      e.stop = null;
    }
  }

  const holds = (node) => el.contains(node) && node.disabled !== true;
  function keepFocus(repaint) {
    const had = el.contains(doc.activeElement) ? doc.activeElement : null;
    repaint();
    if (!had || !opened || holds(doc.activeElement)) return;
    if (holds(had)) had.focus();
    if (!holds(doc.activeElement)) closeBtn.focus();
  }

  function repaintOne(agentId) {
    const e = entries.get(agentId);
    const r = models.get(agentId);
    if (opened && e && r) keepFocus(() => fill(e, r));
  }

  async function stopAgent(agentId) {
    if (destroyed || pending.has(agentId) || typeof onStopAgent !== 'function') return;
    pending.add(agentId);
    refused.delete(agentId);
    repaintOne(agentId);
    try {
      await onStopAgent(agentId);
    } catch (err) {
      if (!destroyed) refused.set(agentId, { message: errorText(err), status: str(models.get(agentId)?.status) });
    } finally {
      pending.delete(agentId);
      if (!destroyed) repaintOne(agentId);
    }
  }

  function scrollPicked() {
    if (!scrollOwed || picked == null) return;
    const e = entries.get(picked);
    if (!e) return;
    scrollOwed = false;
    e.row.scrollIntoView?.({ block: 'nearest' });
  }

  function render() {
    const rows = Array.isArray(last?.rows) ? last.rows : [];
    count.textContent = `${Number.isFinite(last?.running) ? last.running : 0} running`;
    const seen = new Set();
    let prev = null;
    for (const r of rows) {
      const id = r?.agentId;
      if (typeof id !== 'string' || seen.has(id)) continue;
      seen.add(id);
      let e = entries.get(id);
      if (!e) { e = makeEntry(id); entries.set(id, e); }
      models.set(id, r);
      fill(e, r);
      const want = prev ? prev.nextSibling : list.firstChild;
      if (want !== e.row) list.insertBefore(e.row, want);
      prev = e.row;
    }
    for (const [id, e] of entries) {
      if (seen.has(id)) continue;
      e.row.remove();
      entries.delete(id);
      models.delete(id);
      refused.delete(id);
    }
    renderPictures();
    scrollPicked();
  }

  function close() {
    const inside = el.contains(doc.activeElement);
    opened = false;
    scrollOwed = false;
    el.hidden = true;
    const back = returnTo;
    returnTo = null;
    if (inside && back?.isConnected) back.focus();
  }

  function dismiss() {
    if (!opened) return;
    close();
    onClose?.();
  }

  function onKeyDown(e) {
    if (e.key !== 'Escape' || !opened) return;
    e.stopPropagation();
    dismiss();
  }

  closeBtn.addEventListener('click', dismiss);
  el.addEventListener('keydown', onKeyDown);

  return {
    el,
    open(agentId) {
      if (destroyed) return;
      const active = doc.activeElement;
      if (!opened && active && active !== doc.body && !el.contains(active)) returnTo = active;
      picked = typeof agentId === 'string' && agentId ? agentId : null;
      scrollOwed = picked != null;
      opened = true;
      el.hidden = false;
      render();
      closeBtn.focus();
    },
    close,
    isOpen: () => opened,
    paint(model) {
      if (destroyed) return;
      last = model ?? null;
      if (opened) keepFocus(render);
    },
    destroy() {
      destroyed = true;
      opened = false;
      el.removeEventListener('keydown', onKeyDown);
      closeBtn.removeEventListener('click', dismiss);
      el.remove();
      entries.clear();
      models.clear();
      pending.clear();
      refused.clear();
      last = null;
      returnTo = null;
    },
  };
}

export function createDotTip({ doc, host }) {
  const el = make(doc, 'div', 'dz-tip');
  el.hidden = true;
  const dot = make(doc, 'i', 'dz-tip-dot');
  const name = make(doc, 'b');
  const action = make(doc, 'span');
  el.append(dot, name, action);
  host?.appendChild(el);
  return {
    el,
    show(row) {
      const c = tokenVar(row?.crew);
      if (c) dot.style.setProperty('--dot', c);
      else dot.style.removeProperty('--dot');
      name.textContent = str(row?.name);
      action.textContent = str(row?.action);
      el.hidden = false;
    },
    hide() { el.hidden = true; },
    destroy() { el.remove(); },
  };
}
