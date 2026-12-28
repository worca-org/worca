import { hdCheckoutFor } from '../history/retained-work.mjs';
import { runScopeQuery, viewApi } from '../page-util.mjs';
import { RD_TERMINAL } from '../runs/step-model.mjs';
import { failedTitle } from '../action-errors.mjs';
import { notify } from '../feedback.mjs';
import { tryServiceOf } from '../run-head.mjs';
import { actionsRunUrl } from './actions-tab.mjs';

const TRY_WAIT_MS = 15000;

export function createTryIt({ deps }) {
  const {
    actionsModelCache, refreshActionsModel, historyDetail, hdCurrentRecord, rdOpenRun, paintHdHead, paintRdHead, historyCache, rdHistoryRecord,
  } = deps;

  const tryBusy = new Map();
  const tryModelAsked = new Set();

  function setTryBusy(id, step, wait = 0) {
    clearTryBusy(id);
    const timer = wait ? setTimeout(() => { if (tryBusy.get(id)?.timer === timer) { tryBusy.delete(id); repaintTryHeads(id); } }, wait) : null;
    tryBusy.set(id, { step, timer });
    repaintTryHeads(id);
  }

  function clearTryBusy(id) {
    const b = tryBusy.get(id);
    if (b && b.timer) clearTimeout(b.timer);
    tryBusy.delete(id);
  }

  function tryFactsOf(rec) {
    if (!rec || !rec.id) return null;
    const checkout = hdCheckoutFor(rec);
    if (checkout && tryBusy.get(rec.id)?.step === 'checkout') clearTryBusy(rec.id);
    if (checkout && !actionsModelCache.has(rec.id) && !tryModelAsked.has(rec.id)) {
      tryModelAsked.add(rec.id);
      void refreshActionsModel(rec.id, runScopeQuery(rec));
    }
    return { checkout, actions: actionsModelCache.get(rec.id) || null, busy: tryBusy.get(rec.id)?.step || '' };
  }

  function repaintTryHeads(runId) {
    const hd = historyDetail.histDetailState;
    if (hd && hd.screen && hd.screen.isConnected && hd.data && hd.record && hd.record.id === runId) paintHdHead(hd.screen, hdCurrentRecord(hd.record), hd.data);
    const r = rdOpenRun();
    if (r && r.pipelineId === runId && deps.runDetailState.screen && RD_TERMINAL.includes(r.status)) paintRdHead(deps.runDetailState.screen, r);
  }

  function openTryHeadScopes() {
    const out = [];
    const add = (rec) => { if (rec && rec.id && hdCheckoutFor(rec)) out.push([rec.id, runScopeQuery(rec)]); };
    if (historyDetail.histDetailState && historyDetail.histDetailState.screen && historyDetail.histDetailState.screen.isConnected && historyDetail.histDetailState.record) {
      add((historyCache.historyAll || []).find((x) => x && x.id === historyDetail.histDetailState.record.id) || historyDetail.histDetailState.record);
    }
    const r = rdOpenRun();
    if (r && r.pipelineId && RD_TERMINAL.includes(r.status)) add(rdHistoryRecord(r));
    return out;
  }

  async function tryItFlow(rec) {
    const scope = runScopeQuery(rec);
    setTryBusy(rec.id, 'checkout', TRY_WAIT_MS);
    const r = await viewApi('POST', actionsRunUrl(rec.id, '/checkout', scope), {});
    if (!r.ok) {
      clearTryBusy(rec.id);
      notify({ tone: 'err', title: failedTitle(r.status, 'Could not check out', 'It may not have been checked out'), detail: (r.data && r.data.error) || `HTTP ${r.status}` });
    }
    tryModelAsked.delete(rec.id);
    await refreshActionsModel(rec.id, scope);
  }

  async function tryStartFlow(rec) {
    const t = tryServiceOf(hdCheckoutFor(rec), actionsModelCache.get(rec.id));
    if (!t || !t.action) return;
    const scope = runScopeQuery(rec);
    setTryBusy(rec.id, 'start');
    const r = await viewApi('POST', actionsRunUrl(rec.id, `/actions/${encodeURIComponent(t.action.id)}/start`, scope), { member: t.member.projectKey });
    if (!r.ok) notify({ tone: 'err', title: failedTitle(r.status, `Could not start ${t.action.label}`, `${t.action.label} may not have started`), detail: (r.data && r.data.error) || `HTTP ${r.status}` });
    tryModelAsked.delete(rec.id);
    await refreshActionsModel(rec.id, scope);
    clearTryBusy(rec.id);
    repaintTryHeads(rec.id);
  }

  async function tryStopFlow(rec) {
    const t = tryServiceOf(hdCheckoutFor(rec), actionsModelCache.get(rec.id));
    if (!t || !t.live) return;
    const scope = runScopeQuery(rec);
    setTryBusy(rec.id, 'stop');
    const r = await viewApi('POST', actionsRunUrl(rec.id, `/actions/${encodeURIComponent(t.live.actionId)}/stop`, scope), { member: t.live.member });
    if (!r.ok) notify({ tone: 'err', title: failedTitle(r.status, `Could not stop ${t.live.label || 'the service'}`, `${t.live.label || 'The service'} may still be running`), detail: (r.data && r.data.error) || `HTTP ${r.status}` });
    tryModelAsked.delete(rec.id);
    await refreshActionsModel(rec.id, scope);
    clearTryBusy(rec.id);
    repaintTryHeads(rec.id);
  }

  return { tryModelAsked, tryFactsOf, repaintTryHeads, openTryHeadScopes, tryItFlow, tryStartFlow, tryStopFlow };
}
