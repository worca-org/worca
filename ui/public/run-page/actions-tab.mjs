import { viewApi, runScopeQuery } from '../page-util.mjs';
import { renderOverviewStrip, createActionsController, renderRunPill } from '../actions-view.mjs';
import { isTerminalStatus } from '../runs/step-model.mjs';
import { downloadPatch } from '../history/saved-actions.mjs';

export const actionsRunUrl = (runId, tail, scopeQuery) => `/api/runs/${encodeURIComponent(runId)}${tail}?${scopeQuery}`;

function destroyActionsCtl(sec) {
  if (!sec.__actionsCtl) return;
  sec.__actionsCtl.destroy();
  sec.__actionsCtl = null;
}

export function destroyActionsIn(root) {
  if (!root) return;
  for (const sec of root.querySelectorAll('[data-sec="actions"]')) destroyActionsCtl(sec);
}

export function createActionsTab({ deps }) {
  const { repaintTryHeads, openTryHeadScopes, historyDetail, hdGoDetails, rdGoDetails, state, confirmModal, runs, runningServicesOf } = deps;

  const actionControllers = new Set();
  const actionsModelCache = new Map();

  function paintActionsStrips(runId) {
    const model = actionsModelCache.get(runId);
    for (const el of [...document.querySelectorAll('.act-strip[data-run-id]')].filter((x) => x.dataset.runId === runId)) {
      el.replaceChildren(...(model ? [renderOverviewStrip(model, { doc: document, handlers: stripHandlers(el) })].filter(Boolean) : []));
    }
    repaintTryHeads(runId);
  }

  async function refreshActionsModel(runId, scopeQuery) {
    const r = await viewApi('GET', actionsRunUrl(runId, '/actions', scopeQuery));
    if (r.ok) actionsModelCache.set(runId, r.data);
    paintActionsStrips(runId);
    for (const c of actionControllers) if (c.runId === runId) c.refresh();
    return r;
  }

  async function diffEditorModel(runId, scopeQuery, { finishedNow = false } = {}) {
    const cached = actionsModelCache.get(runId);
    if (cached && !(cached.finished === false && finishedNow)) return cached;
    const r = await viewApi('GET', actionsRunUrl(runId, '/actions', scopeQuery));
    if (!r.ok) return null;
    actionsModelCache.set(runId, r.data);
    return r.data;
  }

  async function openInEditor(runId, scopeQuery, { member, workspace = false, file, line, mode }) {
    const failed = (r) => ({ ok: false, error: r.data?.error || `Request failed (${r.status})` });
    if (mode === 'checkout' || mode === 'use-folder') {
      const co = await viewApi('POST', actionsRunUrl(runId, '/checkout', scopeQuery),
        mode === 'use-folder' ? { members: [member], useExisting: true } : { members: [member] });
      if (!co.ok) return failed(co);
      await refreshActionsModel(runId, scopeQuery);
    }
    const body = {};
    if (workspace && member) body.member = member;
    if (file) { body.file = file; if (line) body.line = line; }
    const r = await viewApi('POST', actionsRunUrl(runId, '/open-in-editor', scopeQuery), body);
    return r.ok ? { ok: true } : failed(r);
  }

  function refreshActionsStrips() {
    deps.tryModelAsked.clear();
    const mounted = new Map();
    for (const el of document.querySelectorAll('.act-strip[data-run-id]')) mounted.set(el.dataset.runId, el.__scopeQuery);
    for (const [runId, scopeQuery] of openTryHeadScopes()) if (!mounted.has(runId)) mounted.set(runId, scopeQuery);
    for (const runId of [...actionsModelCache.keys()]) if (!mounted.has(runId)) actionsModelCache.delete(runId);
    const controlled = new Set([...actionControllers].map((c) => c.runId));
    for (const [runId, scopeQuery] of mounted) {
      if (controlled.has(runId)) continue;
      viewApi('GET', actionsRunUrl(runId, '/actions', scopeQuery)).then((r) => {
        if (r.ok) actionsModelCache.set(runId, r.data);
        paintActionsStrips(runId);
      });
    }
    for (const box of document.querySelectorAll('.shipit-try[data-run-id]')) box.__repaint?.();
  }

  function stripHandlers(el) {
    const runId = () => el.dataset.runId;
    const scope = () => el.__scopeQuery;
    const after = () => refreshActionsModel(runId(), scope());
    return {
      onCheckout: async () => { await viewApi('POST', actionsRunUrl(runId(), '/checkout', scope()), {}); await after(); },
      onStop: async (member, actionId) => {
        await viewApi('POST', actionsRunUrl(runId(), `/actions/${encodeURIComponent(actionId)}/stop`, scope()), { member });
        await after();
      },
      onOpenTab: () => {
        if (el.closest('.hd') && historyDetail.histDetailState) hdGoDetails('actions');
        else if (el.closest('.rd') && deps.runDetailState.runId) rdGoDetails('actions');
      },
    };
  }

  function buildRdActions(sec, ctx) {
    const paint = (c) => {
      if (!isTerminalStatus(c.run.status) || !c.run.pipelineId) {
        destroyActionsCtl(sec);
        const p = document.createElement('p'); p.className = 'hint act-hint';
        p.textContent = 'Actions are available once the run finishes.';
        sec.replaceChildren(p);
        return;
      }
      mountActionsController(sec, c.run.pipelineId, runScopeQuery(c.run));
    };
    paint(ctx);
    sec.__update = paint;
  }

  function buildHdActions(sec, record) {
    mountActionsController(sec, record.id, runScopeQuery(record));
  }

  function mountActionsController(sec, runId, scopeQuery) {
    if (sec.__actionsCtl && sec.__actionsCtl.runId === runId) return;
    destroyActionsCtl(sec);
    const host = document.createElement('div'); sec.replaceChildren(host);
    const ctl = createActionsController({ runId, scopeQuery, host, doc: document,
      api: viewApi, ws: { send: (o) => { if (state.ws && state.wsReady) state.ws.send(JSON.stringify(o)); } },
      confirm: confirmModal, navigate: (hash) => { location.hash = hash; }, downloadPatch,
      onModel: (m) => { actionsModelCache.set(runId, m); paintActionsStrips(runId); } });
    const wrapped = { ...ctl, destroy: () => { actionControllers.delete(wrapped); ctl.destroy(); } };
    sec.__actionsCtl = wrapped;
    actionControllers.add(wrapped);
    ctl.refresh();
  }

  function paintActionsHeaders() {
    const hdScreen = historyDetail.histDetailState && historyDetail.histDetailState.screen;
    if (hdScreen) {
      paintActionsHeader(hdScreen, '.hd-row1 .act-pill-slot', '.hd-tab[data-sec="actions"]', historyDetail.histDetailState.id,
        () => { hdGoDetails('actions'); });
    }
    const rdScreen = deps.runDetailState && deps.runDetailState.screen;
    if (rdScreen) {
      const r = runs.get(deps.runDetailState.runId);
      paintActionsHeader(rdScreen, '.rd-row1 .act-pill-slot', '.rd-tab[data-sec="actions"]', r && r.pipelineId,
        () => { rdGoDetails('actions'); });
    }
  }

  function paintActionsHeader(screen, slotSel, tabSel, runId, onClick) {
    const list = runId ? runningServicesOf(runId) : [];
    const slot = screen.querySelector(slotSel);
    if (slot) {
      const pill = renderRunPill(list, { doc: document, onClick });
      slot.replaceChildren(...(pill ? [pill] : []));
    }
    const tab = screen.querySelector(tabSel);
    if (tab) {
      const on = list.length > 0;
      const dot = tab.querySelector('.tab-dot');
      if (on && !dot) { const d = document.createElement('span'); d.className = 'tab-dot'; tab.appendChild(d); }
      else if (!on && dot) dot.remove();
    }
  }

  return {
    actionControllers, actionsModelCache, paintActionsStrips, refreshActionsModel, diffEditorModel, openInEditor, refreshActionsStrips,
    buildRdActions, buildHdActions, paintActionsHeaders,
  };
}
