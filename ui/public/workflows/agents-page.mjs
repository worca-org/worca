// ui/public/workflows/agents-page.mjs — the agents in the Workflows view's sheet: one agent's card with its text and its forms, the
// editor of a user agent, Duplicate and Delete, and the wizard that makes a new one (agent-wizard.mjs).
import { coerceAgentIcon } from '../../../src/shared/graph/agent-icon.mjs';
import { failedTitle, failureText } from '../action-errors.mjs';
import { cardAlert, clearFieldErrors, fieldError, withButton } from '../feedback.mjs';
import { jsonResult, refusalText, safeJson } from '../http.mjs';
import { $, histEmpty, reportStatus } from '../page-util.mjs';
import { pendingSaves } from '../pending-saves.mjs';
import { agentEditDirty, agentEditSnap, agentFormRead, createAgentForm, disposeAgentForm, ICON_STAGED_MSG } from './agent-form.mjs';
import { createAgentWizard } from './agent-wizard.mjs';

function agentChip(text, cls) {
  const s = document.createElement('span');
  s.className = 'agent-chip ' + cls;
  s.textContent = text;
  return s;
}

// One pill per typed port: `id · type`, void ports dashed, loop inputs marked
// with ↺ (a loop input is optional and re-fires the agent on a fresh token).
function fillPortRow(container, ports, cls) {
  const list = Array.isArray(ports) ? ports : [];
  if (list.length === 0) {
    const none = document.createElement('span');
    none.className = 'agent-io-none';
    none.textContent = '—';
    container.appendChild(none);
    return;
  }
  for (const p of list) {
    if (!p || p.synthetic || p.id === 'await') continue; // the await gate is engine surface
    const text = `${p.loop ? '↺ ' : ''}${p.id} · ${p.type}`;
    container.appendChild(agentChip(text, `${cls}${p.type === 'void' ? ' void' : ''}`));
  }
}

function buildAgentCard(a) {
  const tpl = $('#agent-card-tpl');
  const node = tpl.content.firstElementChild.cloneNode(true);
  node.dataset.agentKey = a.key || '';
  node.querySelector('.agent-name').textContent = a.displayName || a.key;
  node.querySelector('.agent-origin').textContent = a.origin || 'builtin';
  node.querySelector('.agent-origin').classList.add(a.origin === 'user' ? 'origin-user' : 'origin-builtin');
  // placeable defaults TRUE; the badge says the agent runs off-pipeline (the
  // workspace scanner) and can never be dropped on a canvas.
  node.querySelector('.agent-not-placeable').hidden = a.placeable !== false;
  // The blurb the user authored wins; a port summary stands in when it is empty.
  node.querySelector('.agent-sub').textContent =
    `${a.key} · ${a.runnerType || 'producer'}: ${a.description || a.portSummary || ''}`;
  fillPortRow(node.querySelector('.agent-chips-in'), a.inputs, 'cons');   // INPUT row
  fillPortRow(node.querySelector('.agent-chips-out'), a.outputs, 'prod'); // OUTPUT row
  const isUser = a.origin === 'user';
  node.querySelector('.agent-edit').hidden = !isUser;
  node.querySelector('.agent-delete').hidden = !isUser;
  node.querySelector('.agent-duplicate').hidden = isUser;
  return node;
}

async function fetchAgentFull(key) {
  try {
    const res = await fetch(`/api/agents/${encodeURIComponent(key)}`);
    const data = await safeJson(res);
    return res.ok ? data : null;
  } catch { return null; }
}

export function createAgentsView({ host: el, deps }) {
  const {
    state, router, hdMarkdown, pageMarkdown, bindMarkdownReady, scriptHighlight, confirmModal, showClaudeSignedOut,
    invalidateAgentCaches, gvLoadAgents, routeWorkflows, wfvEls, wfvGoCanvas, wfvRefocus,
  } = deps;

  const agents = {
    list: [],              // GET /api/agents?all=1
    sheetKey: '',          // the agent sheet (#workflows/agents/<key>) shows this one agent
    mockWriterRoles: [],   // closed mock-role list from /api/agents (drives the agent form)
  };
  // New each time the sheet opens an agent or leaves it. An answer asked for on an earlier visit repaints nothing and moves
  // the page nowhere: the editor open by then may hold text nobody has saved.
  const saves = pendingSaves();
  let visit = {};
  let reading = null;   // the visit whose agent is being read for its editor

  const { agentFormRender, paintAgentFormsView } = createAgentForm({
    deps: { agents, confirmModal, hdMarkdown, pageMarkdown, bindMarkdownReady, scriptHighlight },
  });

  const agentWizard = createAgentWizard({
    host: el,
    deps: {
      state, agents, agentFormRender, invalidateAgentCaches, gvLoadAgents, routeWorkflows, showClaudeSignedOut, wfvGoCanvas, wfvRefocus,
      loadAgentsList: (...a) => loadAgentsList(...a), setAgentsMsg: (...a) => setAgentsMsg(...a),
      get claudeSignedOutHints() { return deps.claudeSignedOutHints; }, get wfvLibrary() { return deps.wfvLibrary; },
      get wfvPendingDraft() { return deps.wfvPendingDraft; },
    },
  });
  const { enterAgentWizard, leaveAgentWizard, agentWizardLoss, openAgentDraft, onAgentGenEvent } = agentWizard;

  async function loadAgentsList() {
    try {
      const res = await fetch('/api/agents?all=1');
      const data = await safeJson(res);
      agents.list = res.ok && Array.isArray(data.agents) ? data.agents : [];
      if (res.ok && Array.isArray(data.mockWriterRoles)) agents.mockWriterRoles = data.mockWriterRoles;
    } catch { agents.list = []; }
    return agents.list;
  }

  /** Reads the list anew and paints it. False, with nothing painted, when the sheet has moved on from the visit `from`, or an
   *  editor opened meanwhile holds text. */
  async function loadAgentsView(from) {
    await loadAgentsList();
    if (visit !== from || agentSheetDirty()) return false;
    renderAgentsList();
    return true;
  }

  function setAgentsMsg(text, kind) {
    reportStatus(el.agentsMsg, 'form-msg', text, kind);
  }

  function renderAgentsList() {
    const host = el.agentsList;
    if (!host) return;
    host.innerHTML = '';
    // The Workflows view's agent sheet (#workflows/agents/<key>) shows ONE agent; the Library is the list.
    if (agents.sheetKey) {
      const a = agents.list.find((x) => x.key === agents.sheetKey);
      if (a) host.appendChild(buildAgentCard(a));
      return;
    }
    if (!agents.list.length) {
      host.appendChild(histEmpty('No agents found. Is the server running?'));
      return;
    }
    const groups = [
      ['Built-in agents', agents.list.filter((a) => a.origin !== 'user')],
      ['Your agents', agents.list.filter((a) => a.origin === 'user')],
    ];
    for (const [label, list] of groups) {
      if (!list.length) continue;
      const h = document.createElement('div');
      h.className = 'agents-group-label';
      h.textContent = label;
      host.appendChild(h);
      for (const a of list) host.appendChild(buildAgentCard(a));
    }
  }

  function toggleAgentDetail(card) {
    const head = card.querySelector('.agent-head');
    const detail = card.querySelector('.agent-detail');
    const open = head.getAttribute('aria-expanded') === 'true';
    head.setAttribute('aria-expanded', String(!open));
    detail.hidden = open;
    if (!open && !detail.dataset.loaded) {
      detail.dataset.loaded = '1';
      fetchAgentFull(card.dataset.agentKey).then((data) => {
        const pre = card.querySelector('.agent-md-view');
        if (pre) pre.textContent = (data && data.markdown) || '(no markdown body)';
        paintAgentFormsView(card.querySelector('.agent-forms-view'), data && data.meta);
      });
    }
  }

  async function deleteAgentCard(card, a) {
    const here = visit;
    const ok = await confirmModal({
      title: 'Delete agent', danger: true, confirmLabel: 'Delete',
      message: `Delete agent "${a.displayName || a.key}"?\n\nThis removes its markdown + metadata pair. This cannot be undone.`,
    });
    if (!ok) return;
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(a.key)}`, { method: 'DELETE' });
      const data = await safeJson(res);
      if (!res.ok) { setAgentsMsg(data.error || `HTTP ${res.status}`, 'err'); return; }
      agents.list = agents.list.filter((x) => x.key !== a.key);
      invalidateAgentCaches();
      setAgentsMsg('Agent deleted.', 'ok');
      if (visit === here) renderAgentsList();
      if (agents.sheetKey === a.key) location.hash = 'workflows/agents';
    } catch (err) { setAgentsMsg(failureText(err), 'err'); }
  }

  async function duplicateAgentCard(a) {
    const here = visit;
    const full = await fetchAgentFull(a.key);
    if (!full) { setAgentsMsg('Could not load the agent to duplicate.', 'err'); return; }
    // Drop the computed fields (this path never goes through the form): the copy
    // gets its own key/agentFile, and a description derived from the source .md
    // frontmatter must not be copied in as authored sidecar text.
    const { key, origin, agentFile, agentPath, descriptionDerived, ...rest } = full.meta || {};
    const meta = { ...rest, displayName: `${full.meta.displayName || a.key} (copy)` };
    if (descriptionDerived) meta.description = '';
    // A legacy or hand-edited icon is coerced, never refused: Duplicate is not a place a person picked it.
    meta.icon = coerceAgentIcon(rest.icon);
    if (!meta.icon) delete meta.icon;
    try {
      const res = await fetch('/api/agents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ meta, markdown: full.markdown }),
      });
      const data = await safeJson(res);
      if (!res.ok) { setAgentsMsg(data.error || `HTTP ${res.status}`, 'err'); return; }
      invalidateAgentCaches();
      setAgentsMsg(`Duplicated as "${data.meta.key}".`, 'ok');
      await loadAgentsView(here);
      await gvLoadAgents(); deps.wfvLibrary?.highlight('agent', data.meta.key);
      // A Duplicate from the agent sheet (View on a built-in) moves the sheet to the copy, open for editing.
      if (visit === here && agents.sheetKey) location.hash = `workflows/agents/${data.meta.key}/edit`;
    } catch (err) { setAgentsMsg(failureText(err), 'err'); }
  }

  /** #workflows/agents/<key>[/edit]: the one agent's card in the sheet — expanded (markdown + forms), or with
   *  its editor open when it is a user agent and the route says edit. */
  async function openAgentSheet(key, { edit = false } = {}) {
    for (const p of document.querySelectorAll('#agents-list .agent-edit-pane')) disposeAgentForm(p);
    agents.sheetKey = String(key || '');
    const here = visit = {};
    if (!agents.list.some((a) => a.key === agents.sheetKey)) await loadAgentsList();
    if (visit !== here) return;
    renderAgentsList();
    const card = [...(el.agentsList ? el.agentsList.querySelectorAll('.agent-card') : [])].find((c) => c.dataset.agentKey === agents.sheetKey);
    const a = agents.list.find((x) => x.key === agents.sheetKey);
    if (!card || !a) {
      setAgentsMsg(`No agent "${agents.sheetKey}".`, 'err');
      // Back after a Delete, or an old #agents/<key>: never an empty sheet over an inert view — land on the Library.
      if (deps.wfvSheet === 'agent' && router.currentShownView === 'workflows') {
        try { window.history.replaceState(null, '', '#workflows/agents'); } catch { /* sandboxed */ }
        await routeWorkflows('agents');
      }
      return;
    }
    wfvEls().sheetTitle.textContent = a.displayName || a.key;
    if (edit && a.origin === 'user') await openAgentEdit(card, a);
    else toggleAgentDetail(card);
  }

  async function openAgentEdit(card, a) {
    const detail = card.querySelector('.agent-detail');
    const head = card.querySelector('.agent-head');
    if (detail.hidden) { detail.hidden = false; head.setAttribute('aria-expanded', 'true'); }
    const pane = card.querySelector('.agent-edit-pane');
    const here = reading = visit;
    const full = await saves.read(a.key, () => fetchAgentFull(a.key));
    if (reading === here) reading = null;
    if (visit !== here || !pane.hidden) return;   // the sheet moved on, or a second press of Edit was answered first
    if (!full) { setAgentsMsg('Could not load the agent.', 'err'); return; }
    agentFormRender(pane, full.meta, {
      markdown: full.markdown,
      mockWriterRoles: agents.mockWriterRoles,
      registryKeys: agents.list.map((x) => x.key).filter((k) => k !== a.key),
    });
    pane.__agentBase = agentEditSnap(pane);   // what "unsaved changes" is measured against (agentEditDirty)
    pane.hidden = false;
    // The editor is open: a second Edit would only repaint it from disk and drop the unsaved work, so it hides until
    // Cancel / Save closes the pane.
    const editBtn = card.querySelector('.agent-edit');
    editBtn.hidden = true;
    // Cancel is the explicit discard: in the agent sheet it closes the sheet (no confirm), elsewhere only the pane.
    pane.querySelector('.agent-edit-cancel').onclick = () => {
      disposeAgentForm(pane); pane.hidden = true; editBtn.hidden = false;
      if (deps.wfvSheet === 'agent') wfvGoCanvas();
    };
    // A refusal is a card alert directly above this row of buttons.
    pane.querySelector('.agent-edit-save').closest('.actions')?.setAttribute('data-card-actions', '');
    pane.querySelector('.agent-edit-save').onclick = () => saveAgentEdit(card, a, pane);
  }

  // Save shows busy → "Saved"; a client rule is a field error on the offending input, a
  // server refusal a card alert above the buttons; success closes the pane and raises a toast.
  async function saveAgentEdit(card, a, pane) {
    const here = visit;
    const sent = agentEditSnap(pane);
    clearFieldErrors(pane);
    cardAlert(pane, null);
    const { problems, problemFields, ...body } = agentFormRead(pane);
    if (pane.querySelector('.agent-f-iconstaged')?.value === '1') {
      fieldError(pane.querySelector('.aip-root'), ICON_STAGED_MSG, { focus: true });
      return;
    }
    // The rules the store cannot see: two rows with one form id, a row with none.
    if (problems.length) {
      problemFields.forEach(([input, rule], i) => fieldError(input, rule, { focus: i === 0 }));
      return;
    }
    const r = await withButton(pane.querySelector('.agent-edit-save'), async () => {
      const { ok, status, data } = await saves.save(a.key, () => jsonResult('PUT', `/api/agents/${encodeURIComponent(a.key)}`, body));
      if (!ok) return { ok, status, error: status ? data.error || `HTTP ${status}` : refusalText(0) };
      return { ok, data };
    });
    if (r.skipped) return;
    if (!r.ok) {
      if (visit === here) cardAlert(pane, { title: failedTitle(r.status), detail: r.error });
      else setAgentsMsg(`${failedTitle(r.status)}: agent "${a.displayName || a.key}". ${r.error}`, 'err');   // its editor is gone
      return;
    }
    const { data } = r;
    const typed = visit === here && agentEditSnap(pane) !== sent;   // typed since Save: the editor stays open with it
    if (typed) pane.__agentBase = sent;
    else {
      disposeAgentForm(pane);   // the editors' highlight debounce must not outlive a pane loadAgentsView() replaces
      pane.hidden = true;
      card.querySelector('.agent-edit').hidden = false;
    }
    invalidateAgentCaches();
    // The save SUCCEEDED. `updatedVariants` is the workspace variants this port
    // change was propagated into (a success); `warnings` names the saved pipelines
    // it stranded — the run gate refuses those until they are re-wired.
    const warns = Array.isArray(data.warnings) ? data.warnings : [];
    const variants = Array.isArray(data.updatedVariants) ? data.updatedVariants : [];
    const parts = ['Agent saved.'];
    if (variants.length) parts.push(`Workspace variants updated: ${variants.join(', ')}.`);
    parts.push(...warns);
    setAgentsMsg(parts.join(' '), warns.length ? 'warn' : 'ok');
    // The agent sheet then closes, as Cancel does — the toast says it saved, and wfvCloseSheet hands the focus back to
    // the opener. Not when the sheet closed or opened anew during the PUT.
    if (typed) { await loadAgentsList(); return; }
    if (await loadAgentsView(here)) { if (agents.sheetKey === a.key) wfvGoCanvas(); return; }
    // Opened anew meanwhile, its card still shows what was saved over. Its editor was read after this save, and stays once it holds text.
    if (agents.sheetKey !== a.key || agentSheetDirty()) return;
    await openAgentSheet(a.key, { edit: reading === visit || !!document.querySelector('#agents-list .agent-edit-pane:not([hidden])') });
  }

  /** The sheet leaves the agent: its open editor ends, and no card is "the sheet's" any more. */
  function leaveAgentSheet() {
    for (const p of document.querySelectorAll('#agents-list .agent-edit-pane')) disposeAgentForm(p);
    agents.sheetKey = '';
    visit = {};
  }

  /** Whether the open card editor holds work that closing would throw away. */
  function agentSheetDirty() {
    return [...document.querySelectorAll('#agents-list .agent-edit-pane')].some(agentEditDirty);
  }

  function hasAgent(key) { return agents.list.some((x) => x.key === key); }

  function wire() {
    if (el.agentsList) {
      el.agentsList.addEventListener('click', (e) => {
        const card = e.target.closest && e.target.closest('.agent-card');
        if (!card) return;
        const a = agents.list.find((x) => x.key === card.dataset.agentKey);
        if (e.target.closest('.agent-delete')) { e.stopPropagation(); if (a) deleteAgentCard(card, a); return; }
        if (e.target.closest('.agent-duplicate')) { e.stopPropagation(); if (a) duplicateAgentCard(a); return; }
        if (e.target.closest('.agent-edit')) { e.stopPropagation(); if (a) openAgentEdit(card, a); return; }
        if (e.target.closest('.agent-head')) toggleAgentDetail(card);
      });
      // Keyboard access for the role=button header (mirrors the ws-head pattern).
      el.agentsList.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
        const head = e.target.closest && e.target.closest('.agent-head');
        if (!head) return;
        // Edit / Duplicate / Delete sit INSIDE the header: their Enter / Space is their own native click, never a fold.
        if (e.target !== head && e.target.closest('button, a, input, select, textarea')) return;
        e.preventDefault();
        toggleAgentDetail(head.closest('.agent-card'));
      });
    }

    agentWizard.wire();
  }

  return {
    get agentSheetKey() { return agents.sheetKey; },
    hasAgent, openAgentSheet, leaveAgentSheet, agentSheetDirty, deleteAgentCard, duplicateAgentCard, setAgentsMsg,
    enterAgentWizard, leaveAgentWizard, agentWizardLoss, openAgentDraft, onAgentGenEvent, wire,
    buildAgentCard, toggleAgentDetail, openAgentEdit, agentFormRender, agentFormRead, disposeAgentForm,
  };
}
