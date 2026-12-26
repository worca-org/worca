import { UNREACHABLE_DETAIL } from '../action-errors.mjs';
import { icon } from '../icons.mjs';
import { cardKit, draftCardView, buildCardView, okChip, scriptApprovalCardView } from './card-views.mjs';
import { plural } from '../../../src/shared/text.mjs';

export function createCardController({ doc, composer, sessionId, client, actions = {}, blocks = () => [],
  reducedMotion = () => false, onChange = () => {}, occluder = () => null }) {
  const win = doc.defaultView || globalThis;
  const undoChord = /mac|iphone|ipad|ipod/i.test(String(win.navigator?.userAgentData?.platform || win.navigator?.platform || '')) ? '⌘Z' : 'Ctrl+Z';
  const { h, button } = cardKit(doc, { onChange: () => onChange() });
  const act = (name, ...a) => (typeof actions[name] === 'function' ? actions[name](...a) : undefined);
  const handled = new Set();
  let lastEdit = null;
  let lastBuild = null;
  let retryQueued = false;
  let disposed = false;
  const appliedHere = new Set();
  const flipRetry = new Set();
  const notAdded = new Map();
  const mine = (card) => Boolean(card) && card.sessionId === sessionId;
  const onDoc = (card) => mine(card) && card.docToken === composer.docToken();
  const snap = () => JSON.stringify(composer.serialize());
  const stateOf = (b) => (b.state === 'proposed' && appliedHere.has(b.id) ? 'applied' : b.state);
  const undoLive = (rec, id) => Boolean(rec) && rec.cardId === id && composer.docToken() === rec.docToken
    && composer.undoDepth() === rec.depth && snap() === rec.after;
  const flip = (id, body) => client.postCard(id, body);

  async function sweep() {
    if (disposed) return;
    for (const b of blocks()) {
      if (!b || b.kind !== 'card' || !b.card || b.card.type !== 'canvas-edit' || b.state !== 'proposed' || !mine(b.card)) continue;
      if (flipRetry.has(b.id)) { flipRetry.delete(b.id); await flip(b.id, { state: 'applied' }); continue; }
      if (handled.has(b.id)) continue;
      if (composer.gesture() || (typeof composer.inspectorFocused === 'function' && composer.inspectorFocused())) {
        if (!retryQueued) { retryQueued = true; win.setTimeout(() => { retryQueued = false; void sweep(); }, 200); }
        return;
      }
      handled.add(b.id);
      if (!onDoc(b.card)) {
        await flip(b.id, { state: 'failed', error: 'Another workflow was opened before this change arrived. Nothing was changed.' });
        continue;
      }
      const r = composer.applyOps(b.card.ops, `chat: ${b.card.summary || 'edit'}`);
      if (!r.ok) { await flip(b.id, { state: 'failed', error: `The canvas changed: ${r.error}` }); continue; }
      lastEdit = { cardId: b.id, depth: r.depth, docToken: composer.docToken(), after: snap() };
      reveal(r.added);
      const f = await flip(b.id, { state: 'applied' });
      if (!f || !f.ok) { appliedHere.add(b.id); flipRetry.add(b.id); }
      onChange();
    }
  }
  function dockIn(r) {
    const o = occluder();
    const d = o && o.width > 0 && o.height > 0 ? { x0: o.left - (r.left || 0), y0: o.top - (r.top || 0) } : null;
    return d && d.x0 < r.width && d.x0 + o.width > 0 && d.y0 < r.height && d.y0 + o.height > 0 ? { ...d, x1: d.x0 + o.width, y1: d.y0 + o.height } : null;
  }
  function fitAboveDock() {
    const v = composer.view;
    const r = v && typeof v.readRect === 'function' ? v.readRect() : null;
    const dock = r ? dockIn(r) : null;
    composer.fit({ insetBottom: dock ? Math.min(Math.max(0, r.height - dock.y0 + 16), Math.max(0, r.height - 120)) : 0 });
  }
  function reveal(ids) {
    const v = composer.view;
    if (!Array.isArray(ids) || !ids.length || !v) return;
    enterAnimation(ids);
    if (typeof v.bounds !== 'function' || typeof v.readRect !== 'function' || typeof v.toScreen !== 'function') return;
    const r = v.readRect();
    const box = v.bounds(0, ids);
    if (!box || !r.width || !r.height) return;
    const a = v.toScreen(box.x, box.y);
    const z = v.toScreen(box.x + box.w, box.y + box.h);
    const dock = dockIn(r);
    const under = Boolean(dock) && a.x < dock.x1 && z.x > dock.x0 && a.y < dock.y1 && z.y > dock.y0;
    if (!(a.x < 0 || a.y < 0 || z.x > r.width || z.y > r.height || under)) return;
    fitAboveDock();
  }

  function renderEdit(b) {
    const c = b.card;
    const state = stateOf(b);
    const el = h('div', `wfc-edit is-${state}`);
    if (state === 'failed') { el.append(h('span', 'wfc-x', '!'), h('span', 'wfc-sum', `Not applied: ${b.error || 'the canvas changed'}`)); return el; }
    if (state === 'proposed') {
      el.appendChild(h('span', 'wfc-sum', mine(c) ? `Applying: ${c.summary || 'a change'}` : `Not applied. Made for an earlier visit: ${c.summary || 'a change'}`));
      return el;
    }
    const ok = h('span', 'wfc-ok');
    ok.append(icon(doc, 'check', 12));
    el.append(ok, h('span', 'wfc-sum', c.summary || 'Canvas changed'));
    if (state === 'undone') { el.appendChild(h('span', 'wfc-muted', 'Undone')); return el; }
    if (c.todo) el.appendChild(h('span', 'wfc-muted', `${plural(c.todo, 'port')} to wire`));
    const undo = button('Undo', 'wfc-link', async () => {
      if (!undoLive(lastEdit, b.id)) return;
      composer.undo();
      lastEdit = null;
      await flip(b.id, { state: 'undone' });
    });
    if (!undoLive(lastEdit, b.id)) { undo.disabled = true; undo.title = mine(c) ? `Use ${undoChord} on the canvas` : 'Applied in another tab or visit. Undo it there'; }
    el.appendChild(undo);
    return el;
  }

  function findDraft(key) {
    let found = null;
    for (const x of blocks()) if (x && x.card && (x.card.type === 'agent-draft' || x.card.type === 'script-draft') && x.card.draft && x.card.draft.key === key) found = x;
    return found;
  }
  const inLibrary = (c) => Boolean(c && c.draft && act('libraryHas', c.draft.key, c.type === 'agent-draft' ? 'agent' : 'script'));
  async function saveDraft(b, { add = false } = {}) {
    const c = b.card;
    const r = inLibrary(c) ? { ok: true, key: c.draft.key }
      : c.type === 'agent-draft' ? await act('saveAgentDraft', c.draft) : await act('saveScriptDraft', c.draft);
    if (!r || !r.ok) { act('notify', { tone: 'err', title: r?.status === 0 ? 'It may not have been saved' : 'Not saved', detail: (r && r.error) || 'failed' }); return { ok: false, error: (r && r.error) || 'failed' }; }
    let added = false;
    if (add && c.then && Array.isArray(c.then.ops) && c.then.ops.length && onDoc(c)) {
      await act('reloadRegistry');
      const a = onDoc(c) ? composer.applyOps(c.then.ops, `chat: add ${(c.draft.meta && c.draft.meta.displayName) || r.key}`)
        : { ok: false, error: 'another workflow was opened meanwhile' };
      added = a.ok;
      if (a.ok) lastEdit = { cardId: b.id, depth: a.depth, docToken: composer.docToken(), after: snap() };
      else notAdded.set(b.id, a.error || 'the canvas refused it');
    }
    await flip(b.id, { state: added ? 'added' : 'saved', card: { savedKey: r.key, ...(added ? { added: true } : {}) } });
    return { ok: true, key: r.key, added };
  }
  function enterAnimation(ids = null) {
    if (reducedMotion() || !composer.view || !composer.view.world) return;
    const only = ids ? new Set(ids) : null;
    [...composer.view.world.querySelectorAll('.node')].filter((n) => !only || only.has(n.dataset.nodeId)).forEach((n, i) => {
      n.classList.add('wfc-enter');
      n.style.animationDelay = `${i * 70}ms`;
      win.setTimeout(() => { n.classList.remove('wfc-enter'); n.style.removeProperty('animation-delay'); }, 400 + i * 70);
    });
  }
  async function applyBuild(b) {
    const c = b.card;
    for (const key of c.drafts || []) {
      const d = findDraft(key);
      if (!d || d.state === 'proposed' || d.state === 'saved' || d.state === 'added' || inLibrary(d.card)) continue;
      act('notify', { tone: 'err', title: `Not applied: this workflow needs "${key}", which was ${d.state === 'declined' ? 'declined' : 'not saved'}.` });
      return;
    }
    if (!(await composer.guardDiscard())) return;
    for (const key of c.drafts || []) {
      const d = findDraft(key);
      if (!d) { if (act('libraryHas', key)) continue; act('notify', { tone: 'err', title: `The draft "${key}" is no longer in this chat.` }); return; }
      if (d.state === 'proposed') { const s = await saveDraft(d); if (!s.ok) return; }
    }
    if ((c.drafts || []).length) await act('reloadRegistry');
    const prev = { tpl: JSON.parse(JSON.stringify(composer.template())), dirty: composer.isDirty(), origin: composer.origin(), copyOf: composer.copyOf() };
    composer.loadDraft({ name: c.name, domain: c.domain, nodes: c.workflow.nodes, wires: c.workflow.wires });
    enterAnimation();
    fitAboveDock();
    lastBuild = { cardId: b.id, docToken: composer.docToken(), depth: 0, after: snap(), prev };
    await flip(b.id, { state: 'applied' });
  }
  function renderBuild(b) {
    return buildCardView(b, { h, actions: (row) => {
      if (b.state === 'proposed') {
        row.append(button('Decline', 'btn btn-sm', () => flip(b.id, { state: 'declined' })), h('span', 'wfc-spacer'),
          button('Apply to canvas', 'btn btn-sm btn-primary', () => applyBuild(b)));
      } else if (b.state === 'applied') {
        row.appendChild(okChip(h, 'Applied to canvas'));
        const undo = button('Undo', 'wfc-link', async () => {
          if (!lastBuild || !undoLive(lastBuild, b.id)) return;
          const p = lastBuild.prev;
          composer.loadTemplate({ ...p.tpl, origin: p.origin }, { copyOf: p.copyOf });
          // Why: Setting the name marks the canvas unsaved again: without it the next
          // workflow opened drops this work without asking.
          if (p.dirty) composer.setName(p.tpl.name || '');
          fitAboveDock();
          lastBuild = null;
          await flip(b.id, { state: 'undone' });
        });
        if (!undoLive(lastBuild, b.id)) { undo.disabled = true; undo.title = 'The canvas changed since, so the previous workflow can’t be restored'; }
        row.append(undo);
        if (lastBuild && lastBuild.cardId === b.id && composer.docToken() === lastBuild.docToken) {
          row.append(h('span', 'wfc-spacer'), button('Save as workflow', 'btn btn-sm', () => { composer.openSaveDialog(); }));
        }
      } else {
        row.appendChild(h('span', 'wfc-muted', 'Undone'));
      }
    } });
  }

  function renderDraft(b) {
    const c = b.card;
    const d = c.draft || {};
    const isAgent = c.type === 'agent-draft';
    const name = (d.meta && d.meta.displayName) || d.key;
    const placeable = Boolean(c.then && Array.isArray(c.then.ops) && c.then.ops.length) && onDoc(c);
    return draftCardView(b, { h, button, notAdded: notAdded.get(b.id) || '',
      onEdit: (draft) => act(isAgent ? 'openAgentDraft' : 'openScriptDraft', draft),
      onDecline: () => flip(b.id, { state: 'declined' }),
      onSave: () => saveDraft(b),
      savedExtra: placeable ? (row) => row.append(h('span', 'wfc-spacer'), button('Add to canvas', 'btn btn-sm', async () => {
        await act('reloadRegistry');
        if (!onDoc(c)) { act('notify', { tone: 'err', title: 'Not added: another workflow was opened meanwhile.' }); return; }
        const a = composer.applyOps(c.then.ops, `chat: add ${name}`);
        if (!a.ok) { act('notify', { tone: 'err', title: 'Not added', detail: a.error }); return; }
        lastEdit = { cardId: b.id, depth: a.depth, docToken: composer.docToken(), after: snap() };
        await flip(b.id, { state: 'added', card: { added: true } });
      })) : null,
      proposedExtra: placeable ? (row) => row.appendChild(button('Add to canvas', 'btn btn-sm btn-primary', () => saveDraft(b, { add: true }))) : null });
  }

  return {
    sweep,
    sig: (b) => JSON.stringify([b.id, stateOf(b), b.error || null, b.card || null, mine(b.card), onDoc(b.card), undoLive(lastEdit, b.id),
      Boolean(lastBuild && lastBuild.cardId === b.id && composer.docToken() === lastBuild.docToken), undoLive(lastBuild, b.id)]),
    render(b) {
      const t = b && b.card && b.card.type;
      const el = t === 'canvas-edit' ? renderEdit(b) : t === 'workflow-build' ? renderBuild(b)
        : t === 'script-approval' ? scriptApprovalCardView(b, { h, button, onAnswer: async (body) => {
          const r = await flip(b.id, body);
          return r && r.ok ? '' : r?.status === 0 ? `It may not have been sent. ${UNREACHABLE_DETAIL}` : (r && r.body && r.body.error) || 'failed';
        } })
          : renderDraft(b);
      el.dataset.cardId = b.id;
      return el;
    },
    pendingDrafts() {
      const out = new Map();
      for (const x of blocks()) {
        if (!x || !x.card || x.state !== 'proposed' || (x.card.type !== 'agent-draft' && x.card.type !== 'script-draft') || !x.card.draft) continue;
        if (inLibrary(x.card)) continue;
        out.set(x.card.draft.key, { kind: x.card.type === 'agent-draft' ? 'agent' : 'script', key: x.card.draft.key, meta: x.card.draft.meta || {} });
      }
      return [...out.values()].slice(-8);
    },
    notAdded: (id) => notAdded.get(id) || '',
    reset() { handled.clear(); appliedHere.clear(); flipRetry.clear(); lastEdit = null; lastBuild = null; },
    dispose() { disposed = true; },
  };
}
