import { failedTitle } from '../action-errors.mjs';
import { button, h as make, setAttr } from '../dom.mjs';

const TOKEN_RE = /^--[a-z0-9-]+$/i;

const STATE_CLASS = {
  done: 'is-done',
  active: 'is-active',
  waiting: 'is-active is-waiting',
  failed: 'is-failed',
  stopped: 'is-stopped',
};

const RETRY_WAIT = 'Available once the others finish';
const retryRefused = (why) => failedTitle(why, 'Could not retry', 'May not have retried');

const tokenVar = (crew) => (typeof crew === 'string' && TOKEN_RE.test(crew) ? `var(${crew})` : '');
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const list = (v) => (Array.isArray(v) ? v : []);
const hasId = (s) => typeof s?.id === 'string' && s.id !== '';
const errorText = (err) => (typeof err === 'string' ? err : typeof err?.message === 'string' ? err.message : '');

let headSeq = 0;

export function createPlanList({ doc, onRetry, onDetails }) {
  let unit = 'section';
  const el = make(doc, 'div', 'dz-plan-wrap');
  el.hidden = true;
  const meta = make(doc, 'span', 'dz-meta');
  const head = make(doc, 'div', 'dz-plan-head');
  head.append(make(doc, 'b', null, 'Plan'), meta);
  const rowsEl = make(doc, 'div', 'dz-plan-list');
  const card = make(doc, 'div', 'ask-card dz-plan');
  card.append(head, rowsEl);
  el.appendChild(card);

  let destroyed = false;
  const rows = new Map();
  const retryRows = new Map();
  const failCards = new Map();
  const pending = new Set();
  const refused = new Map();
  let canRetryNow = false;

  function makeRow() {
    const e = {
      row: make(doc, 'div', 'dz-plan-row'),
      name: make(doc, 'span', 'dz-plan-name'),
      who: make(doc, 'span', 'dz-who'),
      n: make(doc, 'span', 'dz-plan-n'),
      whoSig: null,
    };
    e.row.append(make(doc, 'span', 'dz-sdot'), e.name, e.who, e.n);
    return e;
  }

  function fillRow(e, r) {
    const cls = Object.hasOwn(STATE_CLASS, r.state) ? STATE_CLASS[r.state] : '';
    e.row.className = cls ? `dz-plan-row ${cls}` : 'dz-plan-row';
    e.name.textContent = str(r.name);
    e.n.textContent = Number.isFinite(r.n) ? `${r.n} ${r.n === 1 ? unit : `${unit}s`}` : '';
    const who = list(r.who);
    const sig = who.map((w) => `${str(w?.agentId)}=${str(w?.crew)}`).join('|');
    if (sig === e.whoSig) return;
    e.whoSig = sig;
    e.who.replaceChildren(...who.map((w) => {
      const dot = make(doc, 'i', 'dz-who-dot');
      const bg = tokenVar(w?.crew);
      if (bg) dot.style.background = bg;
      return dot;
    }));
  }

  async function retry(id) {
    if (destroyed || pending.has(id) || typeof onRetry !== 'function') return;
    pending.add(id);
    refused.delete(id);
    repaintRetry(id);
    try {
      await onRetry(id);
    } catch (err) {
      if (!destroyed) refused.set(id, errorText(err));
    } finally {
      pending.delete(id);
      if (!destroyed) repaintRetry(id);
    }
  }

  function repaintRetry(id) {
    const row = retryRows.get(`k:${id}`);
    if (row) fillRetryState(row, id);
    const card = failCards.get(`k:${id}`);
    if (card) fillFailState(card, id, canRetryNow);
  }

  function makeRetryRow(id) {
    const e = {
      row: make(doc, 'div', 'dz-retry-row'), name: doc.createTextNode(''), state: make(doc, 'small', null, 'stopped'),
      button: button(doc, 'Retry', { size: 'sm' }),
    };
    const label = make(doc, 'span');
    label.append(e.name, e.state);
    e.button.addEventListener('click', () => { void retry(id); });
    e.row.append(label, e.button);
    return e;
  }

  function fillRetryState(e, id) {
    e.button.disabled = pending.has(id);
    const ref = refused.has(id);
    e.state.className = ref ? 'dz-retry-err' : '';
    e.state.textContent = ref ? retryRefused(refused.get(id)) : 'stopped';
    setAttr(e.state, 'title', refused.get(id) || null);
  }

  function fillRetryRow(e, s) {
    const name = str(s.name);
    e.name.data = `${name} `;
    e.button.setAttribute('aria-label', `Retry ${name}`);
    fillRetryState(e, s.id);
  }

  function makeFailCard(id) {
    const headId = `dz-fail-h-${++headSeq}`;
    const e = {
      el: make(doc, 'section', 'chat-rc-q chat-q dz-fail'),
      head: make(doc, 'h3', 'chat-rc-q-head'),
      intro: make(doc, 'p', 'gate-intro'),
      note: make(doc, 'p', 'dz-retry-err'),
      foot: make(doc, 'div', 'qpanel-foot gate-actions'),
      retry: button(doc, 'Retry', { size: 'sm', variant: 'primary' }),
      details: button(doc, 'Details', { size: 'sm', variant: 'quiet' }),
      agentId: null,
    };
    e.head.id = headId;
    e.el.setAttribute('aria-labelledby', headId);
    const panel = make(doc, 'div', 'qpanel');
    panel.dataset.kind = 'recovery';
    const body = make(doc, 'div', 'chat-rc-qbody');
    e.note.hidden = true;
    e.foot.append(e.retry, e.details);
    panel.append(e.intro, e.note, e.foot);
    body.appendChild(panel);
    e.el.append(e.head, body);
    e.retry.addEventListener('click', () => { void retry(id); });
    e.details.addEventListener('click', () => { if (e.agentId) onDetails?.(e.agentId); });
    return e;
  }

  function fillFailState(e, id, canRetry) {
    e.retry.disabled = !canRetry || pending.has(id);
    setAttr(e.retry, 'title', canRetry ? null : RETRY_WAIT);
    e.note.hidden = !refused.has(id);
    e.note.textContent = retryRefused(refused.get(id));
    setAttr(e.note, 'title', refused.get(id) || null);
  }

  function fillFailCard(e, f, canRetry) {
    const name = str(f.name);
    e.head.textContent = `${name} failed`;
    e.intro.textContent = `The ${name} builder stopped before it finished.`;
    fillFailState(e, f.id, canRetry);
    e.agentId = typeof f.agentId === 'string' && f.agentId ? f.agentId : null;
    if (!e.agentId) e.details.remove();
    else if (e.details.parentNode !== e.foot) e.foot.appendChild(e.details);
  }

  function reconcile(map, items, keyOf, create, fill, elOf) {
    const seen = new Set();
    const out = [];
    items.forEach((item, i) => {
      if (!item || typeof item !== 'object') return;
      let k = keyOf(item);
      if (k == null || seen.has(k)) k = `#${i}`;
      if (seen.has(k)) return;
      seen.add(k);
      let e = map.get(k);
      if (!e) { e = create(item); map.set(k, e); }
      fill(e, item);
      out.push(elOf(e));
    });
    for (const [k, e] of map) {
      if (seen.has(k)) continue;
      elOf(e).remove();
      map.delete(k);
    }
    return out;
  }

  // Why: Re-adding a row that is in place drops the focus and a click in progress on its buttons.
  function order(parent, kids) {
    let prev = null;
    for (const kid of kids) {
      const want = prev ? prev.nextSibling : parent.firstChild;
      if (want !== kid) parent.insertBefore(kid, want);
      prev = kid;
    }
  }

  return {
    el,
    paint(model) {
      if (destroyed) return;
      const m = model && typeof model === 'object' ? model : {};
      const planRows = list(m.rows);
      const canRetry = m.canRetry === true;
      canRetryNow = canRetry;
      unit = str(m.one) || 'section';
      el.hidden = planRows.length === 0;
      meta.textContent = `${Number.isFinite(m.count) ? m.count : 0} ${str(m.noun) || 'sections'}`;

      const rowEls = reconcile(rows, planRows, (r) => (typeof r.key === 'string' ? `k:${r.key}` : null),
        makeRow, fillRow, (e) => e.row);
      order(rowsEl, rowEls);

      const retryEls = reconcile(retryRows, canRetry ? list(m.stopped).filter(hasId) : [], (s) => `k:${s.id}`,
        (s) => makeRetryRow(s.id), fillRetryRow, (e) => e.row);
      const failEls = reconcile(failCards, list(m.failed).filter(hasId), (f) => `k:${f.id}`,
        (f) => makeFailCard(f.id), (e, f) => fillFailCard(e, f, canRetry), (e) => e.el);
      order(el, [card, ...retryEls, ...failEls]);
      for (const id of refused.keys()) if (!retryRows.has(`k:${id}`) && !failCards.has(`k:${id}`)) refused.delete(id);
    },
    destroy() {
      destroyed = true;
      el.remove();
      rows.clear();
      retryRows.clear();
      failCards.clear();
      pending.clear();
      refused.clear();
    },
  };
}
