// ui/public/chat/run-line-agents.mjs — who works now, under a run's line in the conversation (run-line-row.mjs). One
// small entry per agent at work (workingAgentsOf, src/shared/run-card.mjs), newest first, three at most, then "+N more
// agents". An entry is two lines: a dot, the step's name and its task; then what the agent does now, in the words its
// row on the card beside the chat says. An agent that waits for an answer stands still (`is-still`). Nothing about the
// steps, no time, nothing to press: the card says the rest. The list is hidden while nobody works, and it is never
// read out as it moves. A paint writes only what changed and keeps an entry by its key, so its motion never starts
// again. No timer: the row paints it with its own paint.

/** The most agents the list shows; the rest are "+N more agents". */
export const LINE_AGENTS_MAX = 3;

function setText(n, text) { const t = String(text ?? ''); if (n.textContent !== t) n.textContent = t; }
function setHidden(n, hidden) { if (n.hidden !== !!hidden) n.hidden = !!hidden; }

/**
 * @param {Document} doc
 * @returns {{el:HTMLUListElement, paint:(agents:Array<{key:string, name:string, item:string, doing:string,
 *   idle:boolean}>) => void}} `el` is `ul.rpc-agents`, which the row's host puts right under the line
 */
export function createRunLineAgents(doc) {
  const make = (tag, cls, parent) => {
    const n = doc.createElement(tag);
    n.className = cls;
    if (parent) parent.append(n);
    return n;
  };
  const el = make('ul', 'rpc-agents');
  el.setAttribute('aria-label', 'Agents working now');
  el.hidden = true;
  const rows = new Map();      // an agent's key → its entry's nodes
  let more = null;

  function build(key) {
    const li = make('li', 'rpc-agent');
    li.dataset.key = key;
    const top = make('div', 'rpc-agent-top', li);
    make('span', 'rpc-agent-dot', top).setAttribute('aria-hidden', 'true');
    const who = make('span', 'rpc-agent-who', top);
    const name = make('b', 'rpc-agent-name', who);
    who.append(' ');             // the step and its task are read as two words, not as one
    const item = make('span', 'rpc-agent-item', who);
    const sub = make('div', 'rpc-agent-sub', li);
    make('span', 'rpc-agent-elbow', sub).setAttribute('aria-hidden', 'true');
    const doing = make('span', 'rpc-agent-doing', sub);
    return { li, name, item, doing };
  }

  function paint(agents) {
    const all = (Array.isArray(agents) ? agents : []).filter((a) => a && typeof a.key === 'string' && a.key);
    const shown = all.slice(0, LINE_AGENTS_MAX);
    const keep = new Set(shown.map((a) => a.key));
    for (const [key, r] of rows) if (!keep.has(key)) { r.li.remove(); rows.delete(key); }
    let prev = null;
    for (const a of shown) {
      let r = rows.get(a.key);
      if (!r) { r = build(a.key); rows.set(a.key, r); }
      setText(r.name, a.name);
      setText(r.item, a.item);
      setHidden(r.item, !a.item);
      setText(r.doing, a.doing);
      if (r.li.classList.contains('is-still') !== !!a.idle) r.li.classList.toggle('is-still', !!a.idle);
      // An entry in its place is not moved: a moved node starts its motion again.
      const at = prev ? prev.nextSibling : el.firstChild;
      if (at !== r.li) el.insertBefore(r.li, at);
      prev = r.li;
    }
    const extra = all.length - shown.length;
    if (extra > 0) {
      if (!more) more = make('li', 'rpc-agents-more');
      setText(more, `+${extra} more ${extra === 1 ? 'agent' : 'agents'}`);
      if (el.lastElementChild !== more) el.append(more);
    } else if (more && more.parentNode) more.remove();
    setHidden(el, !shown.length);
  }

  return { el, paint };
}
