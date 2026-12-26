import { fileRefsInText, fileRefFromCode, clampLines, FILE_REFS_MAX } from '../../src/shared/file-refs.mjs';
import { h } from './dom.mjs';

export const FILE_LINK_TTL_MS = 60_000;
const SHOW_TEXT = 4;
const SKIP = new Set(['A', 'PRE', 'CODE', 'BUTTON']);

export function textNodes(container, skip) {
  const out = [];
  const walker = container.ownerDocument.createTreeWalker(container, SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    let inside = false;
    for (let p = n.parentNode; p && p !== container; p = p.parentNode) if (skip.has(p.nodeName)) { inside = true; break; }
    if (!inside && n.data.trim()) out.push(n);
  }
  return out;
}

export function createFileLinks({ doc, fetch, threadId = () => null, enabled = () => true, root = () => null, onOpen = () => {}, webHint = null, now = () => Date.now(), ttlMs = FILE_LINK_TTL_MS } = {}) {
  const cache = new Map();
  const inflight = new Set();
  const want = new Map();
  const queues = new Map();
  const busy = new Set();
  const info = new WeakMap();
  let queued = false;
  let dead = false;
  const ck = (thread, key) => `${thread}\n${key}`;
  const fresh = (k) => { const hit = cache.get(k); return !!hit && now() - hit.at < ttlMs; };
  const confirmed = (k) => { const hit = cache.get(k); return hit && hit.result && hit.result.ok === true ? hit.result : null; };
  const make = (tag, cls, text) => h(doc, tag, cls, text);

  function link(thread, ref, r, text) {
    const { line, endLine } = r.type === 'dir' ? { line: null, endLine: null } : clampLines(ref, r.lines);
    const b = make('button', `ask-file-link${r.type === 'dir' ? ' is-dir' : ''}`, text);
    b.type = 'button';
    const where = `${r.path}${line ? `, line ${line}${endLine ? ` to ${endLine}` : ''}` : ''}`;
    b.title = `Open ${where} in the panel`;
    b.setAttribute('aria-label', `${r.type === 'dir' ? 'Folder' : 'File'} ${where}, opens in the panel`);
    const target = { threadId: thread, path: r.path, type: r.type, line, endLine, root: r.root || null, member: r.member || null };
    b.addEventListener('click', (e) => { e.preventDefault(); onOpen(target); });
    return b;
  }

  function ask(thread, key, live) {
    if (live || inflight.has(ck(thread, key)) || fresh(ck(thread, key))) return;
    if (!want.has(thread)) want.set(thread, new Set());
    want.get(thread).add(key);
  }

  function candidate(thread, ref, text, live) {
    const k = ck(thread, ref.key);
    const r = confirmed(k);
    ask(thread, ref.key, live);
    if (r) return link(thread, ref, r, text);
    if (fresh(k)) return doc.createTextNode(text);
    const span = make('span', 'ask-file-cand', text);
    info.set(span, { thread, ref });
    return span;
  }

  function labelLinks(container) {
    if (typeof webHint !== 'function') return;
    for (const a of [...container.querySelectorAll('a[href]:not(.ask-ref-chip)')]) {
      const href = a.getAttribute('href') || '';
      if (!/^https?:/i.test(href)) continue;
      const hint = webHint(href);
      if (hint !== 'panel' && hint !== 'tab') continue;
      const text = a.textContent.replace(/\s+/g, ' ').trim() || href;
      a.setAttribute('aria-label', `${text}, ${hint === 'panel' ? 'opens in the panel' : 'opens in a new tab'}`);
    }
  }

  function decorate(container, { live = false } = {}) {
    if (dead || !container || !enabled()) return;
    labelLinks(container);
    const thread = threadId();
    if (!thread) return;
    for (const code of [...container.querySelectorAll('code')]) {
      if (code.closest('pre, a, button') || code.querySelector('a, button')) continue;
      const ref = fileRefFromCode(code.textContent);
      if (ref) code.replaceChildren(candidate(thread, ref, code.textContent, live));
    }
    for (const node of textNodes(container, SKIP)) {
      const hits = fileRefsInText(node.data);
      if (!hits.length) continue;
      const frag = doc.createDocumentFragment();
      let at = 0;
      for (const { start, end, ref } of hits) {
        if (start > at) frag.append(node.data.slice(at, start));
        frag.append(candidate(thread, ref, node.data.slice(start, end), live));
        at = end;
      }
      if (at < node.data.length) frag.append(node.data.slice(at));
      node.replaceWith(frag);
    }
    if (want.size && !queued) { queued = true; Promise.resolve().then(send); }
  }

  function send() {
    queued = false;
    if (dead) return;
    for (const [thread, keys] of want) {
      const list = [...keys].filter((k) => !inflight.has(ck(thread, k)));
      if (!list.length) continue;
      for (const k of list) inflight.add(ck(thread, k));
      if (!queues.has(thread)) queues.set(thread, []);
      for (let i = 0; i < list.length; i += FILE_REFS_MAX) queues.get(thread).push(list.slice(i, i + FILE_REFS_MAX));
      pump(thread);
    }
    want.clear();
  }

  function pump(thread) {
    if (dead || busy.has(thread)) return;
    const keys = queues.get(thread)?.shift();
    if (!keys) { queues.delete(thread); return; }
    busy.add(thread);
    void post(thread, keys).finally(() => { busy.delete(thread); pump(thread); });
  }

  async function post(thread, keys) {
    let body = null;
    try {
      const res = await fetch('/api/ask/files/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ threadId: thread, paths: keys }) });
      if (res && res.ok) body = await res.json();
    } catch {}
    const t = now();
    const rootSpec = body && typeof body.root === 'string' ? body.root : null;
    for (const k of keys) {
      inflight.delete(ck(thread, k));
      const r = body && body.paths && Object.prototype.hasOwnProperty.call(body.paths, k) ? body.paths[k] : null;
      cache.set(ck(thread, k), { at: t, result: r && r.ok === true ? { ...r, root: rootSpec } : null });
    }
    if (!dead) repaint(thread, new Set(keys));
  }

  function repaint(thread, keys) {
    const host = root();
    if (!host) return;
    for (const el of [...host.querySelectorAll('.ask-file-cand')]) {
      const m = info.get(el);
      if (!m || m.thread !== thread || !keys.has(m.ref.key)) continue;
      const r = confirmed(ck(thread, m.ref.key));
      if (r) el.replaceWith(link(thread, m.ref, r, el.textContent));
      else if (fresh(ck(thread, m.ref.key))) el.replaceWith(doc.createTextNode(el.textContent));
    }
  }

  return {
    decorate,
    destroy() { dead = true; cache.clear(); want.clear(); queues.clear(); },
  };
}
