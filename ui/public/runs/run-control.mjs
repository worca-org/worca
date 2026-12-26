import { CREATE_PR_FAILED } from '../../../src/shared/ship-words.mjs';
import { failureText, lostAnswer, failedTitle, actionError } from '../action-errors.mjs';
import { safeJson, jsonFetch } from '../http.mjs';
import { logTailUrl, parseLogRecs } from '../run-page/saved-log.mjs';
import { isBaseRefusal } from '../team-policy/policy-line.mjs';
import { notify, cardAlert, announce } from '../feedback.mjs';
import { guardModal } from '../modal-guard.mjs';
import { groupRow } from '../runs-list.mjs';
import { rowTarget } from '../runs-selection.mjs';
import { showCard } from '../group-page.mjs';
import { questionFocusTarget } from '../ask/card-chrome.mjs';
import { rdHash } from '../run-page/live-page.mjs';
import { isPaused, RD_TERMINAL } from './step-model.mjs';
import { applyServerStatus } from './run-events.mjs';
import { postJson, NO_ANSWER, postWithAsks } from './refusal-retry.mjs';
import { isEngineRefusal } from './resume-engine.mjs';
import { finishedResumeRefusal } from './parked-copies.mjs';

const PAUSE_HOLD_MS = 30000;

export const COST_OVERRIDE_CONFIRM = {
  title: 'Continue without cap?',
  message: 'This pipeline will ignore the per-pipeline cost limit from now on, ' +
    'including future resumes. The total budget limit still applies.',
  confirmLabel: 'Continue without cap',
};

function resumeBody(pipelineId, { ignoreCostCap = false, pastTeamCap = false, policyReason = null, baseAck = false, engine = null, allowUnguardedEngine = false, model = null, confirmModel = null } = {}) {
  return {
    pipelineId, baseCheck: true,
    ...(baseAck ? { baseAck: true } : {}),
    ...(ignoreCostCap ? { ignoreCostCap: true } : {}),
    ...(pastTeamCap ? { pastTeamCap: true, ...(policyReason ? { policyReason } : {}) } : {}),
    ...(engine ? { engine } : {}),
    ...(allowUnguardedEngine ? { allowUnguardedEngine: true } : {}),
    ...(model ? { model } : {}),
    ...(confirmModel ? { confirmModel } : {}),
  };
}

function answerOrApprove(btn, ref = {}) {
  const root = (btn && btn.closest('.gpage, .rd')) || document;
  if (root !== document && root.matches('.gpage')) showCard(root);
  const own = root.querySelector('.qpanel:not(.hidden) .plan-actions:not([hidden]) .btn-primary:not([disabled])');
  if (own && btn && btn.textContent === own.textContent) { own.click(); return undefined; }
  return focusQuestionOf(btn, ref);
}

function focusQuestionOf(btn, ref = {}) {
  const root = (btn && btn.closest('.gpage, .rd')) || document;
  if (root !== document && root.matches('.gpage')) showCard(root);
  const q = questionFocusTarget(root);
  if (q) { if (typeof q.scrollIntoView === 'function') q.scrollIntoView({ block: 'nearest' }); q.focus(); return; }
  if (ref.runId) location.hash = rdHash(ref.runId);
  else if (ref.href) location.hash = ref.href;
}

async function scheduleCall(method, url, ok, what, lost) {
  try {
    await jsonFetch(method, url);
    announce(ok);
  } catch (e) { notify(actionError(what, e, { lost })); }
}

export function createRunControl({ host: el, deps }) {
  const {
    runs, onLog, endParkedCopy, pokeAskRuns, renderRunningView, updateNavCounts, MAX_LOG_LINES, confirmModal, baseMovedConfirm, teamCapAsk,
    engineRefusalRetry, state, upsertRun, settleFinishedParkedCopy, alertRun, landOnResumedRun, runsGroupItems, historyCache, chatLiveRun,
    chatRunControls, runBulkAction, openReportModal,
  } = deps;

  async function stopRun(runId, btn, { pipelineId = '' } = {}) {
    if (btn) btn.disabled = true;
    const r = runId ? runs.get(runId) : null;
    const pid = pipelineId || (r && isPaused(r) ? (r.pipelineId || '') : '');
    try {
      const res = await fetch('/api/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(runId ? { runId } : {}), ...(pid ? { pipelineId: pid } : {}) }),
      });
      if (!res.ok) {
        const err = await safeJson(res);
        if (btn) btn.disabled = false;
        const msg = String((err && err.error) || res.status);
        const rr = runs.get(runId);
        if (rr) onLog(rr, { source: 'ui', level: 'error', text: `stop failed: ${msg}`, ts: Date.now() });
        return { ok: false, error: msg };
      }
      const data = await safeJson(res);
      if (pid) {
        for (const x of [...runs.values()]) {
          if (x.pipelineId !== pid || !isPaused(x) || (data && data.runId === x.runId)) continue;
          endParkedCopy(x, 'stopped');
        }
      }
    } catch (e) {
      if (btn) btn.disabled = false;
      const rr = runs.get(runId);
      if (rr) onLog(rr, { source: 'ui', level: 'error', text: `stop error: ${failureText(e)}`, ts: Date.now() });
      return { ok: false, error: failureText(e), ...(lostAnswer(e) ? { status: 0 } : {}) };
    }
    return { ok: true };
  }

  async function pauseRun(runId, btn) {
    if (btn) btn.disabled = true;
    showPausePending(runId, true);
    try {
      const res = await fetch('/api/pause', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runId }),
      });
      if (!res.ok) {
        const err = await safeJson(res);
        if (err && err.code === 'CANNOT_PAUSE' && (err.status === 'pausing' || err.status === 'paused')) {
          const r0 = runs.get(runId);
          if (r0 && !r0._finished && !RD_TERMINAL.includes(r0.status)) { r0.pausePending = true; applyServerStatus(r0, err.status); repaintPending(r0); }
          if (btn) btn.dataset.awaitStatus = '1';
          return null;
        }
        showPausePending(runId, false);
        if (btn) btn.disabled = false;
        const r = runs.get(runId);
        if (r) onLog(r, { source: 'ui', level: 'error', text: `pause failed: ${err.error || res.status}`, ts: Date.now() });
        return String(err.error || `HTTP ${res.status}`);
      }
      // Why: Without this mark Pause stays disabled for good when the run goes back to running after all.
      if (btn && runs.get(runId)?.pausePending) btn.dataset.awaitStatus = '1';
      endPauseHold(runId);
      return null;
    } catch (e) {
      showPausePending(runId, false);
      if (btn) btn.disabled = false;
      const r = runs.get(runId);
      if (r) onLog(r, { source: 'ui', level: 'error', text: `pause error: ${failureText(e)}`, ts: Date.now() });
      return failureText(e);
    }
  }

  function repaintPending(r) {
    r._decorSeq = (r._decorSeq || 0) + 1;
    updateNavCounts();
    renderRunningView();
    pokeAskRuns(r.runId, 'state');
  }

  function showPausePending(runId, on) {
    const r = runs.get(runId);
    if (!r) return;
    if (on && r.status === 'running') { r.pausePending = true; r._pauseSeq = (r._pauseSeq || 0) + 1; r.status = 'pausing'; repaintPending(r); }
    else if (!on && r.pausePending) { r.pausePending = false; if (r.status === 'pausing') r.status = 'running'; repaintPending(r); }
  }

  function endPauseHold(runId) {
    const r = runs.get(runId);
    if (!r || !r.pausePending) return;
    const seq = r._pauseSeq;
    setTimeout(() => { if (r.pausePending && r._pauseSeq === seq) r.pausePending = false; }, PAUSE_HOLD_MS).unref?.();
  }

  function showResumePending(pipelineId, on) {
    for (const r of runs.values()) {
      if (r.pipelineId !== pipelineId || !!r.resumePending === on) continue;
      if (on && !isPaused(r) && r.status !== 'interrupted') continue;
      r.resumePending = on;
      repaintPending(r);
    }
  }

  async function seedResumedLog(newRunId, prevLines, logUrl) {
    const nr = runs.get(newRunId);
    if (!nr) return;
    let head = Array.isArray(prevLines) ? prevLines.slice() : [];
    if (!head.length && logUrl) {
      try {
        const res = await fetch(logTailUrl(logUrl, MAX_LOG_LINES));
        if (res.ok) head = parseLogRecs(await res.text());
      // Why: The run has already resumed: a log that cannot be read must not be told as a failed resume.
      } catch {}
    }
    if (!head.length) return;
    const sep = { ts: Date.now(), source: 'ui', level: 'info', text: '── resumed, continuing below ──' };
    // Why: The resumed run may already have streamed lines: without tail they vanish from its log.
    const tail = Array.isArray(nr.logLines) ? nr.logLines : [];
    nr.logLines = [...head, sep, ...tail];
    if (nr.logLines.length > MAX_LOG_LINES) nr.logLines = nr.logLines.slice(-MAX_LOG_LINES);
    nr.el = null;
    renderRunningView();
  }

  async function confirmCostOverride(runId, btn) {
    const ok = await confirmModal({ ...COST_OVERRIDE_CONFIRM });
    if (ok) resumeRunFromCard(runId, btn, { ignoreCostCap: true });
  }

  async function postResume(pipelineId, opts) {
    const answer = await postJson('/api/resume', resumeBody(pipelineId, opts));
    if (!answer.ok) showResumePending(pipelineId, false);
    return answer;
  }

  const resumeAsks = ({ idle, runEngine = () => null }) => [
    teamCapAsk,
    { when: isBaseRefusal, ask: async (data) => { idle(); return (await baseMovedConfirm(data)) ? { patch: { baseAck: true } } : { stop: null }; } },
    { when: isEngineRefusal, ask: async (data, _status, sent) => {
      idle();
      const go = !sent.allowUnguardedEngine && await engineRefusalRetry(data, sent.engine || runEngine());
      return go ? { patch: { allowUnguardedEngine: true } } : { stop: null };
    } },
    { when: (data, status, sent) => !!sent.costConfirm && status === 403 && !!data.needsOverride, ask: async () => {
      idle();
      const asked = confirmModal({ ...COST_OVERRIDE_CONFIRM });
      el.confirmCancel.focus();
      return (await asked) ? { patch: { costConfirm: false, ignoreCostCap: true } } : { stop: { focusBack: true } };
    } },
    { when: (data, status) => !!finishedResumeRefusal(data, status), ask: (data, status) => ({ stop: { finishedAs: finishedResumeRefusal(data, status) } }) },
  ];

  async function resumeRunFromCard(runId, btn, opts = {}) {
    const { navigate = true } = opts;
    let r = runs.get(runId);
    if (!r || !isPaused(r)) return;
    const pipelineId = r.pipelineId;
    if (!pipelineId) {
      onLog(r, { source: 'ui', level: 'error', text: 'resume failed: run has no pipelineId', ts: Date.now() });
      notify({ tone: 'err', title: 'Could not resume the run', detail: 'This run has no pipeline id, so Worca cannot find it to resume.', key: `resume-${runId}` });
      return;
    }
    const prevBtnHtml = btn ? btn.innerHTML : '';
    const giveBack = () => { if (btn) { btn.disabled = false; btn.innerHTML = prevBtnHtml; } };
    let prevLines = [];
    let sent = opts;
    try {
      const out = await postWithAsks({
        post: (o) => postResume(pipelineId, o), body: opts,
        beforeSend: () => {
          r = runs.get(runId);
          if (!r || !isPaused(r)) return false;
          prevLines = Array.isArray(r.logLines) ? r.logLines.slice() : [];
          if (btn) { btn.disabled = true; btn.textContent = ' Resuming…'; }
          showResumePending(pipelineId, true);
          return true;
        },
        handlers: resumeAsks({ idle: () => { if (btn) btn.innerHTML = prevBtnHtml; }, runEngine: () => r.runEngine }),
      });
      sent = out.sent;
      if (out.stopped) {
        giveBack();
        if (out.value?.focusBack && btn && btn.isConnected) btn.focus({ preventScroll: true });
        if (out.value?.finishedAs) settleFinishedParkedCopy(r, out.value.finishedAs, { navigate });
        return;
      }
      if (out.lost) throw Object.assign(new Error(NO_ANSWER.detail, { cause: out.lost }), { title: NO_ANSWER.title });
      const { data } = out;
      if (!out.ok) throw new Error(data.error || `HTTP ${out.status}`);
      upsertRun({
        runId: data.runId,
        title: r.title || pipelineId,
        projectDir: r.projectDir || '',
        status: 'starting',
        kind: r.kind || 'run',
        pipelineId,
        branchFeature: r.branchFeature,
        local: true,
      });
      await seedResumedLog(data.runId, prevLines, null);
      deps.alerts.onResolved(alertRun(r));
      runs.delete(runId);
      showResumePending(pipelineId, false);
      if (state.selectedRunId === runId) state.selectedRunId = '';
      updateNavCounts();
      landOnResumedRun(data.runId, { navigate });
      renderRunningView();
    } catch (err) {
      showResumePending(pipelineId, false);
      giveBack();
      const rr = runs.get(runId);
      if (rr) onLog(rr, { source: 'ui', level: 'error', text: `resume ${err.title ? 'got no answer' : 'failed'}: ${err.message}`, ts: Date.now() });
      notify({ tone: 'err', title: err.title || 'Could not resume the run', detail: err.message, key: `resume-${runId}`,
        action: { label: 'Retry', run: () => resumeRunFromCard(runId, btn && btn.isConnected ? btn : null, sent) } });
    }
  }

  let stopModalClose = null;

  function closeStopModal() { if (stopModalClose) stopModalClose(); }

  function openStopModal(target) {
    const modal = document.getElementById('stop-modal');
    const t = target || {};
    const r = t.runId ? runs.get(t.runId) : null;
    if (!modal || (t.runId ? !r : !t.pipelineId)) return;
    // Why: A second open adds a second click handler: one press on Stop could then stop another run too.
    if (!modal.classList.contains('hidden')) return;
    const q = (sel) => modal.querySelector(sel);
    if (t.runId) modal.dataset.runId = t.runId;
    else modal.dataset.pipelineId = t.pipelineId;
    const ident = q('.stop-ident-title');
    ident.textContent = (r ? r.title : t.title) || 'Untitled run';
    ident.title = (r ? r.branchFeature : t.branch) || '';
    const card = q('.stop-actions').parentElement;
    cardAlert(card, null);
    const ok = q('.stop-confirm');
    const cancel = q('.stop-cancel');
    ok.disabled = false; ok.textContent = 'Stop run';
    cancel.textContent = (r ? isPaused(r) : true) ? 'Keep paused' : 'Keep running';
    cancel.disabled = false;
    modal.classList.remove('hidden');
    cancel.focus();

    let inFlight = false;
    // Why: A late answer closing a newer dialog leaves its listeners on: the next Stop stops both runs.
    let closed = false;
    const done = () => {
      if (closed) return;
      closed = true;
      modal.classList.add('hidden');
      delete modal.dataset.runId;
      delete modal.dataset.pipelineId;
      if (stopModalClose === done) stopModalClose = null;
      ok.removeEventListener('click', onOk);
      cancel.removeEventListener('click', onCancel);
    };
    stopModalClose = done;
    const guard = guardModal(modal, { kind: 'decision', close: done, busy: () => inFlight });
    guard.opened();
    const onCancel = () => guard.cancel();
    const onOk = async () => {
      inFlight = true;
      ok.disabled = true;
      ok.textContent = 'Stopping…';
      cancel.disabled = true;
      cardAlert(card, null);
      const res = await stopRun(t.runId || '', ok, { pipelineId: t.pipelineId || '' });
      inFlight = false;
      // Why: The dialog may be open again for another run: this late answer must not change it.
      if (closed) return;
      if (res && res.ok) { done(); if (t.onStopped) t.onStopped(); return; }
      ok.disabled = false;
      ok.textContent = 'Stop run';
      cancel.disabled = false;
      cardAlert(card, { title: failedTitle(res?.status, 'Could not stop the run', 'The run may not have been stopped'), detail: (res && res.error) || 'unknown error' });
    };
    ok.addEventListener('click', onOk);
    cancel.addEventListener('click', onCancel);
  }

  function groupHomeOf(pipelineId) {
    if (!pipelineId) return null;
    const it = runsGroupItems().find((g) => g.members.some((m) => m.pipelineId === pipelineId) || (g.planning && g.planning.pipelineId === pipelineId));
    if (!it) return null;
    const row = groupRow(it, { now: Date.now() });
    const member = row.members.find((m) => m.pipelineId === pipelineId) || null;
    const planning = member ? !!member.plans : !!(row.planning && row.planning.pipelineId === pipelineId);
    const k = member && row.grow ? row.model.builds.indexOf(member.model) : -1;
    const position = !member || planning ? null : row.grow ? k + 1 : member.position;
    return { row, planning, member, position, total: row.model.count.total };
  }

  function fullRef(ref) {
    const h = ref.pipelineId ? (historyCache.historyAll || []).find((p) => p && p.id === ref.pipelineId) || null : null;
    if (!h) return ref;
    const given = Object.fromEntries(Object.entries(ref).filter(([, v]) => v != null && v !== ''));
    return { status: String(h.status || '').toLowerCase(), projectKey: h.projectKey || '', projectDir: h.projectDir || '',
      branch: h.branchFeature || h.branch || '', workspaceId: h.workspaceId || null, ...given };
  }

  function runAction(ref0, id, btn = null, m = null) {
    const ref = fullRef(ref0 || {});
    const r = chatLiveRun(ref);
    const pid = (r && r.pipelineId) || ref.pipelineId || '';
    switch (id) {
      case 'pause': return chatRunControls.pause(ref, btn);
      case 'resume': return chatRunControls.resume(ref, btn);
      case 'stop': return chatRunControls.stop(ref);
      case 'answer': return answerOrApprove(btn, ref);
      case 'report': return pid ? openReportModal(pid) : undefined;
      case 'archive': return runBulkAction('archive', [rowTarget({ key: pid, title: ref.title || pid, model: m || { state: 'stopped' }, run: r,
        status: ref.status, resumable: ref.resumable, pipelineId: pid, runId: r ? r.runId : null })]);
      case 'start-now': return ref.ticketId ? scheduleCall('POST', `/api/schedules/${encodeURIComponent(ref.ticketId)}/run-now`, 'Run started', 'start the run now', 'The run may have started') : undefined;
      case 'cancel': return ref.ticketId ? scheduleCall('DELETE', `/api/schedules/${encodeURIComponent(ref.ticketId)}`, 'Run cancelled', 'cancel the waiting run', 'The waiting run may not have been cancelled') : undefined;
      case 'ship': {
        const hist = (historyCache.historyAll || []).find((h) => h && h.id === pid) || null;
        const shipRef = { ...ref, pipelineId: pid, projectKey: ref.projectKey || (hist && hist.projectKey) || '',
          workspaceId: ref.workspaceId || (r && r.workspaceId) || null };
        return Promise.resolve(chatRunControls.openShipIt(shipRef)).then((res) => {
          if (res && res.error) notify({ tone: 'err', title: CREATE_PR_FAILED, detail: res.error });
        });
      }
      case 'open-pr': { const url = m && m.pr && m.pr.url; if (url) window.open(url, '_blank', 'noopener'); return undefined; }
      default: return undefined;
    }
  }

  return {
    pauseRun, showResumePending, seedResumedLog, confirmCostOverride, postResume, resumeAsks, resumeRunFromCard, closeStopModal, openStopModal,
    groupHomeOf, runAction,
  };
}
