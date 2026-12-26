import { refFromHref, refsInText, REFS_MAX } from '../../src/shared/chip-refs.mjs';
import { runPill, TERMINAL_RUN_STATUS } from './ask-run-card.mjs';
import { textNodes } from './ask-file-links.mjs';
import { h as make } from './dom.mjs';
import { strokeSvg } from './icons.mjs';

export const CHIP_TTL_MS = 60_000;
export const CHIP_REHYDRATE_MS = 30_000;

const SKIP = new Set(['A', 'CODE', 'PRE']);
const RING = 'a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0';
const GLYPHS = {
  pr: [`M3.5 6${RING}`, `M3.5 18${RING}`, `M15.5 18${RING}`, 'M6 8.5v7M18 15.5V10a3 3 0 0 0-3-3h-4', 'M13 5l-2 2 2 2'],
  merged: [`M3.5 6${RING}`, `M15.5 18${RING}`, 'M6 8.5V21M6 9a9 9 0 0 0 9 9h.5'],
  issue: ['M4 12a8 8 0 1 0 16 0a8 8 0 1 0-16 0', 'M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0'],
  ref: ['M5 9h14M5 15h14M10 4 8 20M16 4l-2 16'],
  workitem: ['M10 7h10M10 12h10M10 17h10', 'M4 7l1.2 1.2L7.5 6M4 12l1.2 1.2 2.3-2.2M4 17l1.2 1.2 2.3-2.2'],
  run: ['M8 5.5v13l10.5-6.5z'],
  chat: ['M5 5.5h14A1.5 1.5 0 0 1 20.5 7v8a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5v-3.5H5A1.5 1.5 0 0 1 3.5 15V7A1.5 1.5 0 0 1 5 5.5z'],
};
const PROVIDER = { gh: 'GitHub', adopr: 'Azure DevOps', adowi: 'Azure DevOps' };
const labelOf = (ref) => ref.label || (ref.kind === 'run' ? `#${ref.id.slice(0, 8)}` : '');
export const ITEM_PILL = Object.freeze({ open: ['green', 'Open'], draft: ['slate', 'Draft'], merged: ['slate', 'Merged'], closed: ['red', 'Closed'] });
const RESULT_KINDS = { gh: ['pr', 'issue'], adopr: ['pr'], adowi: ['workitem'], run: ['run'], chat: ['chat'] };

export async function resolveRefKeys({ fetch, keys }) {
  const list = [...new Set((Array.isArray(keys) ? keys : []).filter((k) => typeof k === 'string' && k))];
  const out = {};
  for (let i = 0; i < list.length; i += REFS_MAX) {
    const slice = list.slice(i, i + REFS_MAX);
    try {
      const res = await fetch('/api/ask/refs/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refs: slice }) });
      const body = res && res.ok ? await res.json() : null;
      const refs = body && body.refs && typeof body.refs === 'object' ? body.refs : {};
      for (const k of slice) {
        const r = Object.prototype.hasOwnProperty.call(refs, k) ? refs[k] : null;
        if (r && r.ok === true) out[k] = { state: typeof r.state === 'string' ? r.state : null, title: typeof r.title === 'string' ? r.title : null };
      }
    } catch {}
  }
  return out;
}

export function workItemTone(state) {
  const s = String(state || '').trim().toLowerCase();
  if (['closed', 'done', 'completed'].includes(s)) return 'green';
  if (['removed', 'cut'].includes(s)) return 'red';
  if (s === 'resolved') return 'amber';
  if (['active', 'in progress', 'committed', 'doing', 'approved', 'open'].includes(s)) return 'blue';
  return 'slate';
}

export function createRefChips({ doc, fetch, runStore = null, now = () => Date.now(), root = () => null, ttlMs = CHIP_TTL_MS, rehydrateMs = CHIP_REHYDRATE_MS, visible = () => true } = {}) {
  const cache = new Map();
  const inflight = new Set();
  const want = new Set();
  const info = new WeakMap();
  let sendQueued = false, repaintQueued = false, missed = false, timer = null, unsub = null, dead = false;

  const h = (tag, cls, text) => make(doc, tag, cls, text);
  const put = (n, k, v) => { if (n[k] !== v) n[k] = v; };
  const fresh = (key) => { const hit = cache.get(key); return !!hit && now() - hit.at < ttlMs; };
  const resultOf = (ref) => {
    const hit = cache.get(ref.key);
    const r = hit && hit.result;
    return r && r.ok === true && (RESULT_KINDS[ref.kind] || []).includes(r.kind) ? r : null;
  };
  const shown = (el) => !!el && el.isConnected && !(el.closest && el.closest('.hidden, [hidden]'));

  const glyph = (name) => strokeSvg(doc, GLYPHS[name] || GLYPHS.ref, { size: 14, stroke: 1.9, cls: 'ask-ref-ic' });

  function runSnap(ref, r) {
    let snap = null;
    if (runStore) {
      const pid = r ? r.id : (/^[0-9a-f]{8}$/.test(ref.id) ? ref.id : null);
      const rid = (r && r.runId) || (pid === ref.id ? null : ref.id);
      if (pid && typeof runStore.byPipeline === 'function') snap = runStore.byPipeline(pid);
      if (!snap && rid && typeof runStore.get === 'function') snap = runStore.get(rid);
    }
    if (snap || !r) return snap;
    const status = String(r.status || '').toLowerCase();
    return { source: 'rest', title: r.title || '', status, pauseReason: r.pauseReason || null, pendingQuestion: null, active: [], terminal: TERMINAL_RUN_STATUS.has(status) };
  }

  function fill(el) {
    const meta = info.get(el);
    if (!meta) return;
    const { ref, fallback, parts } = meta;
    const r = resultOf(ref);
    let icon = ref.kind === 'adowi' ? 'workitem' : ref.kind === 'gh' ? (ref.type || 'ref') : ref.kind === 'adopr' ? 'pr' : ref.kind;
    let title = '', tone = '', text = '';
    if (ref.kind === 'run') {
      const snap = runSnap(ref, r);
      if (snap) { const p = runPill(snap); title = snap.title || ''; tone = p.family; text = p.text; }
      if (r && r.id) put(parts.label, 'textContent', `#${r.id}`);
    } else if (ref.kind === 'chat') {
      if (r) title = r.title || 'New chat';
    } else if (r) {
      title = r.title;
      if (r.kind === 'workitem') { tone = workItemTone(r.state); text = r.state; } else [tone, text] = Object.hasOwn(ITEM_PILL, r.state) ? ITEM_PILL[r.state] : ['', ''];
      if (ref.kind === 'gh') icon = r.kind === 'issue' ? 'issue' : r.state === 'merged' ? 'merged' : 'pr';
      else if (r.state === 'merged') icon = 'merged';
    }
    title = title || fallback;
    if (parts.icon !== icon) { el.replaceChild(glyph(icon), el.firstChild); parts.icon = icon; }
    // Why: Pull request and issue titles are written by strangers: set as HTML they could run script here.
    put(parts.title, 'textContent', title);
    put(parts.title, 'hidden', !title);
    put(parts.sep, 'hidden', !title || parts.label.hidden);
    put(parts.sep, 'textContent', parts.sep.hidden ? '' : ' · ');
    put(parts.pill, 'textContent', text);
    put(parts.pill, 'className', `ask-ref-pill tone-${tone || 'slate'}`);
    put(parts.pill, 'hidden', !text);
    const what = ref.kind === 'gh' ? (r ? (r.kind === 'issue' ? 'issue' : 'pull request') : 'issue or pull request')
      : ref.kind === 'adopr' ? 'pull request' : ref.kind === 'adowi' ? (r && r.type ? r.type : 'work item') : ref.kind === 'run' ? 'Run' : 'Chat';
    put(el, 'title', [`${PROVIDER[ref.kind] ? `${PROVIDER[ref.kind]} ` : ''}${what} ${parts.label.textContent}`.trim(), title, text].filter(Boolean).join(' · '));
  }

  function chip(ref, words = '') {
    const fallback = words || (ref.kind === 'chat' ? 'Chat' : '');
    const href = ref.url || null;
    const a = h('a', `ask-ref-chip ask-ref-chip-${ref.kind}`);
    if (href) a.setAttribute('href', href);
    if (href && !href.startsWith('#')) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener noreferrer'); }
    const label = h('span', 'ask-ref-label', labelOf(ref));
    label.hidden = ref.kind === 'chat';
    const sep = h('span', 'ask-ref-sep');
    const title = h('span', 'ask-ref-title');
    const pill = h('span', 'ask-ref-pill');
    a.append(glyph('ref'), label, sep, title, doc.createTextNode(' '), pill);
    info.set(a, { ref, fallback, parts: { icon: 'ref', label, sep, title, pill } });
    fill(a);
    return a;
  }

  const confirmedUrl = (ref) => { const r = resultOf(ref); return r ? (ref.kind === 'chat' ? ref.url : routeOf(r)) : null; };

  function candidate(ref, text) {
    const url = confirmedUrl(ref);
    if (url) return chip({ ...ref, url });
    if (fresh(ref.key)) return doc.createTextNode(text);
    const span = h('span', 'ask-ref-cand', text);
    info.set(span, { ref, fallback: '', parts: null });
    return span;
  }
  const routeOf = (r) => (r.runId && !TERMINAL_RUN_STATUS.has(String(r.status || '').toLowerCase()) ? `#running/${r.runId}`
    : r.home && r.id ? `#history/${r.home}/${r.id}` : r.runId ? `#running/${r.runId}` : null);

  function customText(a, ref) {
    const t = (a.textContent || '').trim();
    const label = labelOf(ref);
    if (!t || t === a.getAttribute('href') || t === ref.url || (label && label.endsWith(t)) || refFromHref(t)) return '';
    return t;
  }

  function need(ref, live) {
    if (live || inflight.has(ref.key) || fresh(ref.key)) return;
    want.add(ref.key);
  }

  function decorate(container, { live = false } = {}) {
    if (dead || !container) return;
    let runs = false;
    for (const a of [...container.querySelectorAll('a[href]')]) {
      if (a.closest('pre, code')) continue;
      const ref = refFromHref(a.getAttribute('href'));
      if (!ref) continue;
      a.replaceWith(chip(ref, customText(a, ref)));
      need(ref, live);
      runs ||= ref.kind === 'run';
    }
    for (const node of textNodes(container, SKIP)) {
      const hits = refsInText(node.data);
      if (!hits.length) continue;
      const frag = doc.createDocumentFragment();
      let at = 0;
      for (const { start, end, ref } of hits) {
        if (start > at) frag.append(node.data.slice(at, start));
        const text = node.data.slice(start, end);
        frag.append(ref.candidate || ref.kind === 'chat' ? candidate(ref, text) : chip(ref));
        need(ref, live);
        runs ||= ref.kind === 'run';
        at = end;
      }
      if (at < node.data.length) frag.append(node.data.slice(at));
      node.replaceWith(frag);
    }
    if (runs) wire();
    if (want.size && !sendQueued) { sendQueued = true; Promise.resolve().then(send); }
  }

  function send() {
    sendQueued = false;
    if (dead) return;
    const keys = [...want].filter((k) => !inflight.has(k));
    want.clear();
    const local = keys.filter((k) => k.startsWith('run:') || k.startsWith('chat:'));
    const remote = keys.filter((k) => !local.includes(k));
    for (const group of [local, remote]) for (let i = 0; i < group.length; i += REFS_MAX) post(group.slice(i, i + REFS_MAX));
  }

  async function post(keys) {
    for (const k of keys) inflight.add(k);
    let refs = null;
    try {
      const res = await fetch('/api/ask/refs/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refs: keys }) });
      if (res && res.ok) {
        const body = await res.json();
        if (body && body.refs && typeof body.refs === 'object') refs = body.refs;
      }
    } catch {}
    const t = now();
    for (const k of keys) {
      inflight.delete(k);
      const r = refs && Object.prototype.hasOwnProperty.call(refs, k) ? refs[k] : null;
      cache.set(k, { at: t, result: r && typeof r === 'object' ? r : null });
    }
    if (!dead) repaint((ref) => keys.includes(ref.key));
  }

  function repaint(pick) {
    const host = root();
    if (!host) return;
    for (const el of [...host.querySelectorAll('.ask-ref-chip, .ask-ref-cand')]) {
      const meta = info.get(el);
      if (!meta || !pick(meta.ref)) continue;
      if (meta.parts) { fill(el); continue; }
      const url = confirmedUrl(meta.ref);
      if (url) el.replaceWith(chip({ ...meta.ref, url }));
      else if (fresh(meta.ref.key)) el.replaceWith(doc.createTextNode(el.textContent));
    }
  }

  function tick() {
    if (dead) return;
    const host = root();
    if (!host) return;
    let any = false;
    for (const el of host.querySelectorAll('.ask-ref-chip-run')) {
      const meta = info.get(el);
      if (!meta || !shown(el) || inflight.has(meta.ref.key)) continue;
      if (cache.has(meta.ref.key) && !resultOf(meta.ref)) continue;
      const snap = runSnap(meta.ref, resultOf(meta.ref));
      if (snap && (snap.source === 'live' || snap.terminal)) continue;
      want.add(meta.ref.key);
      any = true;
    }
    if (any) send();
  }

  function queueRunRepaint() {
    repaintQueued = true;
    Promise.resolve().then(() => { repaintQueued = false; if (!dead) repaint((ref) => ref.kind === 'run'); });
  }

  function wire() {
    if (!unsub && runStore && typeof runStore.subscribe === 'function') {
      unsub = runStore.subscribe((runId, type) => {
        if (dead || type === 'log' || repaintQueued) return;
        if (!visible()) { missed = true; return; }
        queueRunRepaint();
      });
    }
    if (!timer && rehydrateMs > 0) {
      timer = setInterval(tick, rehydrateMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }
  }

  return {
    decorate,
    tick,
    show() {
      if (dead || !missed || !visible()) return;
      missed = false;
      if (!repaintQueued) queueRunRepaint();
    },
    destroy() {
      dead = true;
      if (timer) { clearInterval(timer); timer = null; }
      if (unsub) { try { unsub(); } catch {} unsub = null; }
      cache.clear(); want.clear();
    },
  };
}
