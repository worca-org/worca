import { icon } from '../icons.mjs';
import { setText, setAttr, setHidden } from '../dom.mjs';
import { isObj } from '../../../src/shared/is.mjs';
import { plural } from '../../../src/shared/text.mjs';

const str = (v) => (typeof v === 'string' ? v : '');

const TEE = '├─ ';
const ELBOW = '└─ ';
const BAR = '│  ';
const GAP = '   ';
const ARROW = '→ ';
const WAITS = 'Waits for your answer';
const WORKING = 'Working';

export function agentsLineOf(runs) {
  const groups = [];
  let working = 0;
  let waiting = 0;
  for (const run of Array.isArray(runs) ? runs : []) {
    if (!isObj(run) || !str(run.key)) continue;
    const agents = (Array.isArray(run.agents) ? run.agents : []).filter((a) => isObj(a) && str(a.key));
    if (!agents.length) continue;
    const rows = [];
    agents.forEach((a, i) => {
      const lastAgent = i === agents.length - 1;
      const under = lastAgent ? GAP : BAR;
      if (a.idle) waiting += 1; else working += 1;
      rows.push({ key: `a:${a.key}`, kind: 'agent', lead: lastAgent ? ELBOW : TEE, name: str(a.name), item: str(a.item), text: '', wait: false });
      rows.push({ key: `a:${a.key}:does`, kind: 'does', lead: under + ARROW, name: '', item: '',
        text: a.idle ? WAITS : str(a.line) || str(a.doing) || WORKING, wait: !!a.idle });
      const subs = (Array.isArray(a.subs) ? a.subs : []).filter((h) => isObj(h) && str(h.key));
      subs.forEach((h, k) => {
        const lastSub = k === subs.length - 1;
        rows.push({ key: `s:${a.key}:${h.key}`, kind: 'sub', lead: under + (lastSub ? ELBOW : TEE), name: str(h.name), item: str(h.item), text: '', wait: false });
        rows.push({ key: `s:${a.key}:${h.key}:does`, kind: 'does', lead: under + (lastSub ? GAP : BAR) + ARROW, name: '', item: '',
          text: str(h.line) || WORKING, wait: false });
      });
    });
    groups.push({ key: run.key, title: str(run.title) || 'Run', rows });
  }
  if (!groups.length) return null;
  if (waiting > 0) {
    return { main: `${plural(waiting, 'agent waits', 'agents wait')} for you`, more: working > 0 ? `· ${working} working` : '', still: true, groups };
  }
  return { main: plural(working, 'agent working', 'agents working'), more: groups.length > 1 ? `· ${groups.length} runs` : '', still: false, groups };
}

export function createAgentsLine(doc, { onJump = null, id = 'chat-agents-console' } = {}) {
  const make = (tag, cls, parent) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (parent) parent.append(n);
    return n;
  };
  const el = make('section', 'chat-agents');
  el.setAttribute('aria-label', 'Agents working now');
  el.hidden = true;
  const head = make('button', 'chat-agents-head', el);
  head.type = 'button';
  head.setAttribute('aria-expanded', 'false');
  head.setAttribute('aria-controls', id);
  make('span', 'chat-agents-dot', head).setAttribute('aria-hidden', 'true');
  const main = make('span', 'chat-agents-main', head);
  const more = make('span', 'chat-agents-more', head);
  head.append(icon(doc, 'chevron', 12, 'ic chat-agents-arrow'));
  const box = make('div', 'chat-agents-console', el);
  box.id = id;
  box.hidden = true;
  let isOpen = false;
  const groups = new Map();

  head.addEventListener('click', () => setOpen(!isOpen));

  function setOpen(on) {
    isOpen = !!on;
    setAttr(head, 'aria-expanded', String(isOpen));
    setAttr(el, 'data-open', String(isOpen));
    setHidden(box, !isOpen);
  }

  function buildGroup(key) {
    const g = make('div', 'chat-agents-run');
    g.dataset.key = key;
    const top = make('div', 'chat-agents-ln', g);
    const name = make('button', 'chat-agents-jump', top);
    name.type = 'button';
    name.addEventListener('click', () => { if (typeof onJump === 'function') onJump(key); });
    const up = make('span', 'chat-agents-tr', top);
    up.textContent = ' ↑';
    up.setAttribute('aria-hidden', 'true');
    return { el: g, top, name, rows: new Map() };
  }

  function buildRow(row) {
    const ln = make('div', 'chat-agents-ln');
    ln.dataset.kind = row.kind;
    const lead = make('span', 'chat-agents-tr', ln);
    if (row.kind === 'does') return { ln, lead, text: make('span', 'chat-agents-does', ln) };
    const name = make(row.kind === 'agent' ? 'b' : 'span', 'chat-agents-name', ln);
    const item = make('span', 'chat-agents-item', ln);
    return { ln, lead, name, item };
  }

  function paintGroup(g, data) {
    setText(g.name, data.title);
    setAttr(g.name, 'aria-label', `Go to where ${data.title} was asked for`);
    const keep = new Set(data.rows.map((r) => r.key));
    for (const [key, r] of g.rows) if (!keep.has(key)) { r.ln.remove(); g.rows.delete(key); }
    let prev = g.top;
    for (const row of data.rows) {
      let r = g.rows.get(row.key);
      if (!r) { r = buildRow(row); g.rows.set(row.key, r); }
      setText(r.lead, row.lead);
      if (row.kind === 'does') {
        setText(r.text, row.text);
        if (r.text.classList.contains('is-wait') !== row.wait) r.text.classList.toggle('is-wait', row.wait);
      } else {
        setText(r.name, row.name);
        setText(r.item, row.item ? `  ${row.item}` : '');
      }
      if (prev.nextSibling !== r.ln) g.el.insertBefore(r.ln, prev.nextSibling);
      prev = r.ln;
    }
  }

  function paint(line) {
    const data = isObj(line) && Array.isArray(line.groups) && line.groups.length ? line : null;
    setHidden(el, !data);
    if (!data) {
      for (const g of groups.values()) g.el.remove();
      groups.clear();
      return;
    }
    setText(main, data.main);
    setText(more, data.more);
    setHidden(more, !data.more);
    setAttr(el, 'data-still', String(!!data.still));
    const keep = new Set(data.groups.map((g) => g.key));
    for (const [key, g] of groups) if (!keep.has(key)) { g.el.remove(); groups.delete(key); }
    let prev = null;
    for (const d of data.groups) {
      let g = groups.get(d.key);
      if (!g) { g = buildGroup(d.key); groups.set(d.key, g); }
      paintGroup(g, d);
      const at = prev ? prev.nextSibling : box.firstChild;
      if (at !== g.el) box.insertBefore(g.el, at);
      prev = g.el;
    }
  }

  setOpen(false);
  return { el, paint, open: () => isOpen, setOpen, shown: () => !el.hidden };
}
