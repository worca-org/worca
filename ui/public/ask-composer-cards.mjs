import { cardKit, draftCardView, buildCardView, okChip } from './workflows/card-views.mjs';
import { renderAutoProposal } from './auto-proposal.mjs';
import { bareReason, failedTitle } from './action-errors.mjs';

export const ASK_COMPOSER_CARD_TYPES = Object.freeze(['agent-draft', 'script-draft', 'workflow-build']);
export const LIBRARY_TTL_MS = 15000;

const isDraftCard = (c) => Boolean(c) && (c.type === 'agent-draft' || c.type === 'script-draft') && Boolean(c.draft) && typeof c.draft.key === 'string';
const kindOf = (c) => (c.type === 'agent-draft' ? 'agent' : 'script');
const rowsOf = (d, key) => (Array.isArray(d) ? d : d && Array.isArray(d[key]) ? d[key] : []);

export function createAskComposerCards({ doc, fetch, blocks = () => [], postCard, actions = {}, openComposer = null, now = () => Date.now(), onChange = () => {} }) {
  const { h, button } = cardKit(doc, { onChange });
  const act = (name, ...a) => (actions && typeof actions[name] === 'function' ? actions[name](...a) : undefined);
  const lib = { agents: new Set(), scripts: new Set(), descs: new Map(), at: -Infinity, tried: -Infinity, loading: null };
  const flipped = new Set();
  const savedFrom = new Map();
  const recordFailed = new Map();
  const errEls = new Map();
  const serverCmds = new Map();

  function loadLibrary() {
    if (lib.loading) return lib.loading;
    lib.tried = now();
    lib.loading = (async () => {
      try {
        const [a, s] = await Promise.all([fetch('/api/agents?all=1'), fetch('/api/scripts')]);
        if (!a || !a.ok || !s || !s.ok) return false;
        const [ad, sd] = await Promise.all([a.json(), s.json()]);
        lib.agents = new Set(rowsOf(ad, 'agents').map((x) => x && x.key).filter(Boolean));
        lib.scripts = new Set(rowsOf(sd, 'scripts').map((x) => x && x.key).filter(Boolean));
        lib.descs = new Map([...rowsOf(sd, 'scripts'), ...rowsOf(ad, 'agents')]
          .filter((x) => x && typeof x.key === 'string').map((x) => [x.key, String(x.description || '')]));
        lib.at = now();
        return true;
      } catch { return false; } finally { lib.loading = null; }
    })();
    return lib.loading;
  }
  const libraryHas = (key, kind) => (kind !== 'script' && lib.agents.has(key)) || (kind !== 'agent' && lib.scripts.has(key));
  const flip = async (b, body) => {
    try { return { ok: true, body: await postCard(b, body) }; }
    catch (e) { return { ok: false, status: (e && e.status) || 0, error: (e && e.message) || 'failed', body: (e && e.body) || null }; }
  };

  const draftBlocks = () => blocks().filter((x) => x && x.kind === 'card' && isDraftCard(x.card));
  const findDraft = (key) => { let found = null; for (const x of draftBlocks()) if (x.card.draft.key === key) found = x; return found; };
  const superseded = (x) => { const n = findDraft(x.card.draft.key); return Boolean(n) && n.id !== x.id; };
  const savedByOther = (x) => {
    const key = x.card.draft.key;
    if (savedFrom.has(key)) return savedFrom.get(key) !== x.id;
    return draftBlocks().some((y) => y.id !== x.id && y.card.draft.key === key && (y.state === 'saved' || y.state === 'added'));
  };
  const heldFor = (x) => libraryHas(x.card.draft.key, kindOf(x.card)) && !savedByOther(x);
  const retryLater = (x) => recordFailed.has(x.id) && now() - recordFailed.get(x.id) <= LIBRARY_TTL_MS;
  function fail(b, text) {
    const line = errEls.get(b.id);
    if (line) { line.textContent = text; line.hidden = false; }
    act('notify', { tone: 'err', title: text });
    return { ok: false, error: text };
  }

  async function saveDraft(b) {
    const c = b.card;
    const kind = kindOf(c);
    if (superseded(b)) return fail(b, `Not saved: a newer draft of "${c.draft.key}" replaced this one.`);
    const r = heldFor(b) ? { ok: true, key: c.draft.key }
      : kind === 'agent' ? await act('saveAgentDraft', c.draft) : await act('saveScriptDraft', c.draft);
    if (!r || !r.ok) return fail(b, `${failedTitle(r?.status)}: ${(r && r.error) || 'failed'}`);
    (kind === 'agent' ? lib.agents : lib.scripts).add(r.key);
    savedFrom.set(c.draft.key, b.id);
    recordFailed.delete(b.id);
    flipped.add(b.id);
    const f = await flip(b, { state: 'saved', card: { savedKey: r.key } });
    if (!f.ok && f.status !== 409) {
      flipped.delete(b.id);
      recordFailed.set(b.id, now());
      return fail(b, `Saved, but the card ${failedTitle(f.status, 'was not', 'may not have been')} updated: ${bareReason(f.error)}`);
    }
    return { ok: true, key: r.key };
  }
  async function saveBuildDrafts(b) {
    for (const key of b.card.drafts || []) {
      const d = findDraft(key);
      if (libraryHas(key) && !(d && d.state === 'proposed' && savedByOther(d))) continue;
      if (!d) return fail(b, `The draft "${key}" is no longer in this chat.`);
      if (d.state === 'declined' || d.state === 'failed') return fail(b, `Not saved: this workflow needs "${key}", which was ${d.state === 'declined' ? 'declined' : 'not saved'}.`);
      if (d.state === 'proposed') { const s = await saveDraft(d); if (!s.ok) return s; }
    }
    return { ok: true };
  }
  async function saveBuild(b) {
    const s = await saveBuildDrafts(b);
    if (!s.ok) return;
    const list = serverCmds.get(b.id) || (Array.isArray(b.card.scriptNodes) ? b.card.scriptNodes : []);
    const shown = list.length > 0;
    const f = await flip(b, { state: 'saved', ...(shown ? { acceptScripts: list.map((n) => ({ nodeId: n && n.nodeId, params: (n && n.params) || {} })) } : {}) });
    const listed = !f.ok && f.status === 409 && f.body && f.body.code === 'SCRIPTS_UNCONFIRMED' && Array.isArray(f.body.scriptNodes) ? f.body.scriptNodes : [];
    if (listed.length) {
      serverCmds.set(b.id, listed);
      const card = errEls.get(b.id) && errEls.get(b.id).parentNode;
      const box = commandsOf({ scriptNodes: listed });
      if (card && box) { const old = card.querySelector('.gv-import-scripts'); if (old) old.replaceWith(box); else card.insertBefore(box, card.querySelector('.wfc-actions')); }
      fail(b, 'Not saved. Check the commands this workflow runs (listed above), then save again to confirm them.');
      return;
    }
    if (!f.ok) { fail(b, `${failedTitle(f.status)}: ${f.error}`); return; }
    const turn = f.body && f.body.turn;
    if (turn && turn.error) fail(b, `Saved. Chat could not reply: ${turn.error}`);
  }
  async function openBuild(b) {
    if (b.state === 'saved' && b.workflowId) { if (typeof openComposer === 'function') openComposer(b.workflowId); return; }
    const s = await saveBuildDrafts(b);
    if (!s.ok) return;
    const c = b.card;
    await act('openBuild', { name: c.name || '', domain: c.domain || '', nodes: c.workflow.nodes, wires: c.workflow.wires });
  }
  async function decline(b) {
    const f = await flip(b, { state: 'declined' });
    if (!f.ok) fail(b, `${failedTitle(f.status, 'Not declined', 'It may not have been declined')}: ${f.error}`);
  }

  function describeKey(key) {
    const d = findDraft(key);
    const own = d && d.state !== 'declined' && d.state !== 'failed' && d.card.draft.meta && d.card.draft.meta.description;
    return own ? String(own) : (lib.descs.get(key) || '');
  }
  function graphOf(b) {
    const c = b.card;
    const m = c.manifest;
    if (!m || !m.graph || !Array.isArray(m.graph.nodes) || !m.graph.nodes.length) return null;
    return renderAutoProposal({ name: c.name || '', manifest: { version: 2, graph: m.graph }, nodes: {}, order: null },
      { doc, order: ['graph'], editableName: false, pick: false, canvas: true, chips: false,
        descriptionOf: describeKey, onExpand: () => openBuild(b) });
  }
  function commandsOf(c) {
    const list = Array.isArray(c.scriptNodes) ? c.scriptNodes : [];
    if (!list.length) return null;
    const box = h('div', 'gv-import-scripts');
    box.appendChild(h('p', '', "These commands run on this machine with worca's privileges when the workflow runs."));
    for (const n of list) {
      for (const [id, value] of Object.entries((n && n.params) || {})) {
        box.append(h('div', 'gv-import-script-h', `${n.displayName || n.key} (${n.nodeId}, ${n.runtime}) · ${id}`), h('pre', 'mono gv-import-script-v', String(value)));
      }
    }
    return box;
  }
  function savedToLine(b) {
    const name = typeof b.card.name === 'string' && b.card.name.trim() ? b.card.name.trim() : 'Workflow';
    const line = h('div', 'wfc-savedto', 'Saved to Workflows: ');
    const a = h('a', 'wfc-savedlink', name);
    a.href = `#workflows/${encodeURIComponent(b.workflowId)}`;
    a.setAttribute('data-ask-wf-link', '');
    a.addEventListener('click', (e) => {
      if (typeof openComposer !== 'function') return;
      e.preventDefault();
      openComposer(b.workflowId);
    });
    line.appendChild(a);
    return line;
  }
  function renderBuild(b) {
    const c = b.card;
    const handle = b.state === 'declined' || b.state === 'failed' ? null : graphOf(b);
    const el = buildCardView(b, { h, graph: handle ? handle.el : null, title: b.state === 'saved' ? 'Saved workflow' : 'Proposed workflow', actions: (row) => {
      if (b.state === 'proposed') {
        row.append(button('Decline', 'btn btn-sm', () => decline(b)), h('span', 'wfc-spacer'),
          button('Open in Workflows', 'btn btn-sm', () => openBuild(b)),
          button(c.thenRun ? 'Save & propose' : 'Save as workflow', 'btn btn-sm btn-primary', () => saveBuild(b)));
      } else if (b.state === 'saved') {
        row.append(okChip(h, `Saved as ${b.workflowId || c.name}`), h('span', 'wfc-spacer'), button('Open in Workflows', 'btn btn-sm', () => openBuild(b)));
      } else {
        row.appendChild(h('span', 'wfc-muted', String(b.state || '')));
      }
    } });
    // Why: With the card's own list here, a redrawn card hides commands that the next Save confirms.
    const cmds = b.state === 'proposed' || b.state === 'saved' ? commandsOf(serverCmds.has(b.id) ? { scriptNodes: serverCmds.get(b.id) } : c) : null;
    if (cmds) el.insertBefore(cmds, el.querySelector('.wfc-actions'));
    if (b.state === 'saved' && b.workflowId) el.insertBefore(savedToLine(b), el.querySelector('.wfc-actions'));
    return { el, handle };
  }
  function draftView(b) {
    if (b.state !== 'proposed') return b.state;
    if (superseded(b)) return 'superseded';
    return heldFor(b) && !recordFailed.has(b.id) ? 'saved' : 'proposed';
  }
  function renderDraft(b) {
    const c = b.card;
    const isAgent = c.type === 'agent-draft';
    return draftCardView(b, { h, button, state: draftView(b),
      onEdit: (d) => act(isAgent ? 'openAgentDraft' : 'openScriptDraft', d),
      onDecline: () => decline(b),
      onSave: () => saveDraft(b) });
  }

  return {
    render(b) {
      const built = b.card && b.card.type === 'workflow-build' ? renderBuild(b) : { el: renderDraft(b), handle: null };
      const err = h('p', 'wfc-err');
      err.hidden = true;
      err.setAttribute('role', 'status');
      built.el.appendChild(err);
      errEls.set(b.id, err);
      const wrap = h('div', 'ask-ccard');
      wrap.dataset.cardId = b.id;
      wrap.appendChild(built.el);
      return { el: wrap, ...(built.handle ? { handle: built.handle, dispose: () => built.handle.destroy() } : {}) };
    },
    view(b) { return b && b.card && b.card.type === 'workflow-build' ? String(b.state || '') : draftView(b); },
    async sweep() {
      const pending = draftBlocks().filter((x) => x.state === 'proposed' && !flipped.has(x.id) && !retryLater(x) && !superseded(x));
      if (!pending.length) return;
      if (now() - Math.max(lib.at, lib.tried) > LIBRARY_TTL_MS && !(await loadLibrary())) return;
      for (const x of pending) {
        if (flipped.has(x.id) || superseded(x) || !heldFor(x)) continue;
        flipped.add(x.id);
        savedFrom.set(x.card.draft.key, x.id);
        const f = await flip(x, { state: 'saved', card: { savedKey: x.card.draft.key } });
        if (f.ok || f.status === 409) recordFailed.delete(x.id);
        else { flipped.delete(x.id); recordFailed.set(x.id, now()); }
      }
    },
    stale() { lib.at = -Infinity; lib.tried = -Infinity; },
    describe: describeKey,
    describedAt: () => lib.at,
    async describeGraphs() {
      const at = lib.at;
      if (lib.loading) await lib.loading;
      else if (lib.at === -Infinity && now() - lib.tried > LIBRARY_TTL_MS) await loadLibrary();
      if (lib.at !== at) onChange();
    },
  };
}
