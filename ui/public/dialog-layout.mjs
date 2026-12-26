const EDGE_PX = 1;
const watchedDocs = new WeakSet();
const watchedBodies = new WeakSet();

export function layoutDialog(card, { head = [], foot = [] } = {}) {
  if (!card || card.classList.contains('dlg')) return card;
  const doc = card.ownerDocument;
  const own = (list) => list.filter((n) => n && n.parentNode === card);
  const headNodes = own(head);
  const footNodes = own(foot);
  const pinned = new Set([...headNodes, ...footNodes]);
  const bodyNodes = [...card.childNodes].filter((n) => !pinned.has(n));
  const region = (cls, nodes) => {
    const r = doc.createElement('div');
    r.className = cls;
    r.append(...nodes);
    return r;
  };
  const parts = [];
  if (headNodes.length) parts.push(region('dlg-head', headNodes));
  parts.push(region('dlg-body', bodyNodes));
  if (footNodes.length) parts.push(region('dlg-foot', footNodes));
  card.replaceChildren(...parts);
  card.classList.add('dlg');
  watchDialogEdges(card);
  return card;
}

export function syncDialogEdges(body) {
  const card = body?.parentElement;
  if (!card?.classList.contains('dlg')) return;
  const top = body.scrollTop > EDGE_PX;
  const below = body.scrollTop + body.clientHeight < body.scrollHeight - EDGE_PX;
  card.toggleAttribute('data-under-head', top);
  card.toggleAttribute('data-under-foot', below);
}

export function watchDialogEdges(root = globalThis.document) {
  if (!root) return;
  const doc = root.nodeType === 9 ? root : root.ownerDocument;
  if (!doc) return;
  if (!watchedDocs.has(doc)) {
    watchedDocs.add(doc);
    doc.addEventListener('scroll', (e) => {
      const t = e.target;
      if (t?.classList?.contains('dlg-body')) syncDialogEdges(t);
    }, true);
  }
  const RO = doc.defaultView && doc.defaultView.ResizeObserver;
  const bodies = root.classList?.contains('dlg-body') ? [root] : [...root.querySelectorAll('.dlg-body')];
  for (const body of bodies) {
    syncDialogEdges(body);
    if (typeof RO !== 'function' || watchedBodies.has(body)) continue;
    watchedBodies.add(body);
    const ro = new RO(() => syncDialogEdges(body));
    ro.observe(body);
    for (const child of body.children) ro.observe(child);
  }
}
