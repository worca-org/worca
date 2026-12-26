// ui/public/runs/run-control.mjs — what a person can tell a live run: pause, resume, stop (with its dialog), answer, and move or cancel a
// scheduled one; and which group a run belongs to. The run page, the runs list, the group page and the chat all come through here.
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

// How long after a taken Pause a 'running' status is still read as sent before the server took it.
const PAUSE_HOLD_MS = 30000;

// Shared copy for the "continue without cap" confirmation, so the Running card
// and the History card ask the exact same question.
export const COST_OVERRIDE_CONFIRM = {
  title: 'Continue without cap?',
  message: 'This pipeline will ignore the per-pipeline cost limit from now on, ' +
    'including future resumes. The total budget limit still applies.',
  confirmLabel: 'Continue without cap',
};

/** POST /api/resume's body: every option a resume carries, resent as-is after each question. */
function resumeBody(pipelineId, { ignoreCostCap = false, pastTeamCap = false, policyReason = null, baseAck = false, engine = null, allowUnguardedEngine = false, model = null, confirmModel = null } = {}) {
  return {
    pipelineId, baseCheck: true,
    ...(baseAck ? { baseAck: true } : {}),
    ...(ignoreCostCap ? { ignoreCostCap: true } : {}),
    ...(pastTeamCap ? { pastTeamCap: true, ...(policyReason ? { policyReason } : {}) } : {}),
    ...(engine ? { engine } : {}),
    ...(allowUnguardedEngine ? { allowUnguardedEngine: true } : {}),
    ...(model ? { model } : {}),
    ...(confirmModel ? { confirmModel } : {}),   // #1450 "Continue on <model>"
  };
}

/** Run 4 (D3): a bar Answer that names the card's primary ("Approve 2 runs") is that primary: its click is the card's
 *  click (stepSender's busy guard stops a second post). Any other Answer takes the person to the question. */
function answerOrApprove(btn, ref = {}) {
  const root = (btn && btn.closest('.gpage, .rd')) || document;
  if (root !== document && root.matches('.gpage')) showCard(root);   // R-po-1 (D12): the question sits in Overview
  const own = root.querySelector('.qpanel:not(.hidden) .plan-actions:not([hidden]) .btn-primary:not([disabled])');
  if (own && btn && btn.textContent === own.textContent) { own.click(); return undefined; }
  return focusQuestionOf(btn, ref);
}

/** Answer: focus the first control of the nearest drawn question (card, run page or group page); with none drawn
 *  there (a group card that is not the current member's), open the run's page. */
function focusQuestionOf(btn, ref = {}) {
  // `.rd` is the run template's root, so the run page's question is found from any of its controls.
  const root = (btn && btn.closest('.gpage, .rd')) || document;
  if (root !== document && root.matches('.gpage')) showCard(root);   // R-po-1 (D12)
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

  // ---------------------------------------------------------------------------
  // Per-card Stop. POST /api/stop; on success the server emits state(stopped) +
  // done, which finishRun handles (card drops out + History refresh). On failure
  // re-enable the button and log to that card.
  // ---------------------------------------------------------------------------
  // Returns {ok:true} | {ok:false,error} so a caller with its own error surface
  // (the stop modal) can render the failure inline. The card log write below is
  // unchanged, so the run's own log still records every failure.
  // A PAUSED run also sends its pipeline id — and a paused saved run no run in this tab
  // stands for sends only that (runId ''): the server settles it from its saved row, even
  // when this tab's runId is from before a server restart. When the server drove no run of
  // ours (it answers another runId, or none), no frame will settle our copy: finish it here,
  // as done(stopped) would — and every other paused copy of the pipeline (one from before a
  // server restart). A paused run already went through finishRun(r, 'paused') (it is
  // _finished), so re-arm it first or finishRun returns at its guard.
  // On the run page the server's done(stopped) frame can hand the page off to the saved run
  // (closing the dialog) before this response lands — the teardown commits and removes the
  // worktree after the frames. That is the success path, not a bug: the dialog's `closed`
  // guard drops the late response.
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
      // Every paused copy of this pipeline in this tab that the server's frames will not reach — this
      // run, or a copy from before a server restart — is finished here.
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

  // Per-card Pause. POST /api/pause; on success the server flips the run to
  // 'pausing' (state event keeps the card visible via liveRuns) and the eventual
  // done(paused) routes through finishRun — the record resurfaces in History
  // with a Resume button. On failure re-enable the button and log to that card.
  // Resolves to the failure's reason (a page that does not show the log says it), or null.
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
        // CANNOT_PAUSE because the run is pausing or paused already (another tab, the CLI, chat): not a failure. The
        // refusal carries the server's status: show it now (no flash of Running, and a run that is paused already says
        // so even when its frame never reaches this tab). Any other status reverts.
        // awaitStatus tells the painters nothing is in flight any more, so the next status past pausing re-enables
        // Pause (C16 would otherwise keep it disabled if that status is 'running' again).
        if (err && err.code === 'CANNOT_PAUSE' && (err.status === 'pausing' || err.status === 'paused')) {
          const r0 = runs.get(runId);
          // The refusal can trail the frames that ended the run: an ended status is final (#1659).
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
      // Taken. While the run reads Pausing… nothing is in flight, so the next status past pausing re-arms Pause. The
      // server's pausing frame follows any stale running one on the socket; should it never arrive, stop holding a later
      // running back after a while.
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

  // A Pause or Resume click shows at once (Pausing… / Resuming…). Under load the request and the server's state frame can
  // take seconds, and until then the run still read Running / Paused. The server's next state frame takes over.
  function repaintPending(r) {
    r._decorSeq = (r._decorSeq || 0) + 1;   // the memoised decor and progress line re-read the status
    updateNavCounts();                  // a refused Pause can say the run is paused already, with no frame to follow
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
    // unref: a no-op in browsers (number); under Node (the jsdom tests) a 30 s hold would keep the process alive.
    setTimeout(() => { if (r.pausePending && r._pauseSeq === seq) r.pausePending = false; }, PAUSE_HOLD_MS).unref?.();
  }

  /** Every parked copy of the pipeline (a run page and a History resume address it by pipeline id). */
  function showResumePending(pipelineId, on) {
    for (const r of runs.values()) {
      if (r.pipelineId !== pipelineId || !!r.resumePending === on) continue;
      if (on && !isPaused(r) && r.status !== 'interrupted') continue;
      r.resumePending = on;
      repaintPending(r);
    }
  }

  // Per-card Resume for a PAUSED run parked in Running. POST /api/resume with the
  // run's pipelineId; the server starts a fresh live run (new runId) that announces
  // itself over the WS. Drop the old paused run object so the pipeline doesn't
  // double-show (paused card + new live card share a pipelineId), then land on the
  // live Overview. Mirrors the detail screen's Resume path.
  // Carry the paused run's log into the resumed run so the live card shows ALL
  // logs continuously. Resume mints a NEW runId with a fresh buffer, so without
  // this the pre-pause lines (on the old run object, or only on disk) would be
  // split off from the post-resume stream — the symptom was "only the logs before
  // pause are visible". `prevLines` is the in-memory pre-pause log when available;
  // otherwise pass null + a `logUrl` and the persisted NDJSON is fetched (by the
  // shared pipelineId) so resume from History / after a reload still seeds.
  // Lines already streamed onto the new run are kept AFTER the seed (prepend), so
  // nothing in-flight is lost.
  async function seedResumedLog(newRunId, prevLines, logUrl) {
    const nr = runs.get(newRunId);
    if (!nr) return;
    let head = Array.isArray(prevLines) ? prevLines.slice() : [];
    if (!head.length && logUrl) {
      try {
        // The pane keeps MAX_LOG_LINES lines, so only that many are read from the saved log's end.
        const res = await fetch(logTailUrl(logUrl, MAX_LOG_LINES));
        if (res.ok) head = parseLogRecs(await res.text());
      // Why: The run has already resumed: a log that cannot be read must not be told as a failed resume.
      } catch { /* best-effort seed */ }
    }
    if (!head.length) return;
    const sep = { ts: Date.now(), source: 'ui', level: 'info', text: '── resumed, continuing below ──' };
    // Why: The resumed run may already have streamed lines: without tail they vanish from its log.
    const tail = Array.isArray(nr.logLines) ? nr.logLines : [];
    nr.logLines = [...head, sep, ...tail];
    if (nr.logLines.length > MAX_LOG_LINES) nr.logLines = nr.logLines.slice(-MAX_LOG_LINES);
    nr.el = null;            // no list card to reuse: the run page repaints from the seeded log
    renderRunningView();
  }

  /** Continue without cap (the row that needs you, case 3, on the live page): confirm, then resume with the persistent cap
   *  override. */
  async function confirmCostOverride(runId, btn) {
    const ok = await confirmModal({ ...COST_OVERRIDE_CONFIRM });
    if (ok) resumeRunFromCard(runId, btn, { ignoreCostCap: true });
  }

  /** POST /api/resume. A refusal ends "Resuming…" on every copy of the run: the question it asks may stay open for long. */
  async function postResume(pipelineId, opts) {
    const answer = await postJson('/api/resume', resumeBody(pipelineId, opts));
    if (!answer.ok) showResumePending(pipelineId, false);
    return answer;
  }

  /** What a refused resume asks, in order. A yes sends every option again. `idle`: the button reads "Resume" again (still
   *  disabled) while the question is open, since nothing is resuming yet. `runEngine`: the run's own engine, when known. */
  const resumeAsks = ({ idle, runEngine = () => null }) => [
    teamCapAsk,
    // #527: the base moved (or vanished) since this run started.
    { when: isBaseRefusal, ask: async (data) => { idle(); return (await baseMovedConfirm(data)) ? { patch: { baseAck: true } } : { stop: null }; } },
    // The engine gate refused: say why, and resend with the consent when it lifts the refusal.
    { when: isEngineRefusal, ask: async (data, _status, sent) => {
      idle();
      const go = !sent.allowUnguardedEngine && await engineRefusalRetry(data, sent.engine || runEngine());
      return go ? { patch: { allowUnguardedEngine: true } } : { stop: null };
    } },
    // Chat P3 (INDEX R8, lead call 6): the chat run card has no cost banner, so its Resume asks the banner's own
    // "Continue without cap?" (confirmCostOverride) when the run is still past its own cost limit.
    { when: (data, status, sent) => !!sent.costConfirm && status === 403 && !!data.needsOverride, ask: async () => {
      idle();
      const asked = confirmModal({ ...COST_OVERRIDE_CONFIRM });
      el.confirmCancel.focus();   // the card's Resume never named the cap: a second Enter or Space must not confirm it
      return (await asked) ? { patch: { costConfirm: false, ignoreCostCap: true } } : { stop: { focusBack: true } };
    } },
    // #792: the run already FINISHED (its scheduled resume ran while this tab was away, or a server restart lost
    // the resumed copy): nothing is left to resume, and nothing failed.
    { when: (data, status) => !!finishedResumeRefusal(data, status), ask: (data, status) => ({ stop: { finishedAs: finishedResumeRefusal(data, status) } }) },
  ];

  async function resumeRunFromCard(runId, btn, opts = {}) {
    // `navigate:false` (the chat run card): resume in place — no hop to the new run's page.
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
          if (!r || !isPaused(r)) return false;   // resumed or stopped elsewhere while a question was open
          // Snapshot the pre-pause log BEFORE the old run is dropped, to seed the resumed run for a continuous log.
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
        if (out.value?.focusBack && btn && btn.isConnected) btn.focus({ preventScroll: true });   // Cancel: back to the Resume the user pressed
        // Settle this stale copy as the finished run and show it — no error toast, no Retry.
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
        branchFeature: r.branchFeature,   // carry branch so the resumed card keeps its label
        local: true,
      });
      await seedResumedLog(data.runId, prevLines, null);  // in-memory pre-pause log → continuous
      // Old paused run is superseded by the resumed live run — drop it so Running
      // shows only the new card (same pipelineId would otherwise render twice).
      deps.alerts.onResolved(alertRun(r));
      runs.delete(runId);
      showResumePending(pipelineId, false);   // any other parked copy of it
      if (state.selectedRunId === runId) state.selectedRunId = '';
      updateNavCounts();
      // The continuous live card: the Runs page when `navigate` (P3); Chat never leaves for a resume.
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

  // ---------------------------------------------------------------------------
  // Stop confirmation modal (design §6 / D5). A dedicated overlay, not confirmModal:
  // confirmModal is a SHARED singleton whose whole API is six plain
  // strings written into seven fixed nodes. It has no slot for this dialog's --field
  // identity block (run title + branch, mono, two lines), no inline error slot, and
  // no busy state — it hides and resolves on the first click. Teaching it those
  // three things would change the node set every one of its callers shares. Same
  // reasoning as History's #shipit-modal, whose structure this follows.
  // ---------------------------------------------------------------------------

  // Teardown handle for the OPEN stop modal (null when closed). closeRunDetail calls
  // through it: the modal is a TOP-LEVEL overlay, not a child of the detail screen,
  // so emptying #run-detail would otherwise leave a full-screen overlay (still the
  // pop-up on top, owning Escape) over the LIST — after which the double-open guard
  // below makes Stop permanently dead. Exact analogue of shipItClose.
  let stopModalClose = null;

  function closeStopModal() { if (stopModalClose) stopModalClose(); }

  // `target`: { runId } — a run this tab holds (the run page; the saved run's live run) — or
  // { pipelineId, title, branch, onStopped } — a paused saved run no run in this tab stands for.
  function openStopModal(target) {
    const modal = document.getElementById('stop-modal');
    const t = target || {};
    const r = t.runId ? runs.get(t.runId) : null;
    if (!modal || (t.runId ? !r : !t.pipelineId)) return;
    // Why: A second open adds a second click handler: one press on Stop could then stop another run too.
    if (!modal.classList.contains('hidden')) return;   // double-open guard: a second
                                                       // open would stack a second
                                                       // onOk -> two POST /api/stop
    const q = (sel) => modal.querySelector(sel);
    if (t.runId) modal.dataset.runId = t.runId;        // both openers stamp the target
    else modal.dataset.pipelineId = t.pipelineId;
    const ident = q('.stop-ident-title');
    ident.textContent = (r ? r.title : t.title) || 'Untitled run';     // never an id in visible text
    ident.title = (r ? r.branchFeature : t.branch) || '';               // run 4 (D11): the branch is a tooltip
    const card = q('.stop-actions').parentElement;
    cardAlert(card, null);
    const ok = q('.stop-confirm');
    const cancel = q('.stop-cancel');
    ok.disabled = false; ok.textContent = 'Stop run';
    // A paused run is not running: the way out of the dialog keeps it paused.
    cancel.textContent = (r ? isPaused(r) : true) ? 'Keep paused' : 'Keep running';
    cancel.disabled = false;                           // a prior generation may have parked it
    modal.classList.remove('hidden');
    cancel.focus();                                    // run 4 (D11): a destructive dialog opens on the safe choice

    // Nothing aborts the POST, so once it has left the browser a "cancel" can only
    // suppress the UI feedback while the orchestrator stops the run anyway — the
    // exact outcome this confirmation exists to prevent. So the cancel affordance
    // is withdrawn for the duration instead of being offered and ignored.
    let inFlight = false;
    // Why: A late answer closing a newer dialog leaves its listeners on: the next Stop stops both runs.
    let closed = false;
    const done = () => {
      if (closed) return;
      closed = true;
      modal.classList.add('hidden');
      delete modal.dataset.runId;
      delete modal.dataset.pipelineId;
      if (stopModalClose === done) stopModalClose = null;  // never clobber a newer handle
      ok.removeEventListener('click', onOk);
      cancel.removeEventListener('click', onCancel);
    };
    stopModalClose = done;
    // A decision: a backdrop click or Escape is the safe "Keep running/paused" — and, like Cancel, does
    // nothing while the stop is under way (modal-guard `busy`: the button is also disabled, but Escape
    // and the backdrop have no disabled state).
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
      if (closed) return;                 // torn down from outside while in flight
      if (res && res.ok) { done(); if (t.onStopped) t.onStopped(); return; }
      ok.disabled = false;                // stopRun already re-enabled it; be explicit
      ok.textContent = 'Stop run';
      cancel.disabled = false;            // the run is still live — retry or keep it
      cardAlert(card, { title: failedTitle(res?.status, 'Could not stop the run', 'The run may not have been stopped'), detail: (res && res.error) || 'unknown error' });
    };
    ok.addEventListener('click', onOk);
    cancel.addEventListener('click', onCancel);
  }

  // ---- Runs redesign slice 4: the one model's actions (D5, D6) and a run's group (D7), for the chat card and the pages.
  /** D7: the group a pipeline belongs to, as the list's group row, with its place in it. */
  function groupHomeOf(pipelineId) {
    if (!pipelineId) return null;
    const it = runsGroupItems().find((g) => g.members.some((m) => m.pipelineId === pipelineId) || (g.planning && g.planning.pipelineId === pipelineId));
    if (!it) return null;
    const row = groupRow(it, { now: Date.now() });
    const member = row.members.find((m) => m.pipelineId === pipelineId) || null;
    // A member first: only a separate planning run (D8) reads "planning". Chat flow C15: so does a growing sequence's
    // planning member, and its build runs are numbered among themselves ("Run 1 of 2"), as the group's count is.
    const planning = member ? !!member.plans : !!(row.planning && row.planning.pipelineId === pipelineId);
    const k = member && row.grow ? row.model.builds.indexOf(member.model) : -1;
    const position = !member || planning ? null : row.grow ? k + 1 : member.position;
    return { row, planning, member, position, total: row.model.count.total };
  }

  /** D5: a thin ref (a group member, a card) completed from the run's History row. chatRunControls.stop stops a paused
   *  run it holds no live copy of only when ref.status is 'paused'; resume's fallback needs the project dir and key. */
  function fullRef(ref) {
    const h = ref.pipelineId ? (historyCache.historyAll || []).find((p) => p && p.id === ref.pipelineId) || null : null;
    if (!h) return ref;
    const given = Object.fromEntries(Object.entries(ref).filter(([, v]) => v != null && v !== ''));
    return { status: String(h.status || '').toLowerCase(), projectKey: h.projectKey || '', projectDir: h.projectDir || '',
      branch: h.branchFeature || h.branch || '', workspaceId: h.workspaceId || null, ...given };
  }

  /** D5: one handler per model action id, for the card and both pages.
   *  `ref` is { runId?, pipelineId?, ticketId?, title?, status?, projectKey?, workspaceId?, href? }. */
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
      // status / resumable: an interrupted run that could still resume asks before it archives (src/shared/run-bulk.mjs).
      case 'archive': return runBulkAction('archive', [rowTarget({ key: pid, title: ref.title || pid, model: m || { state: 'stopped' }, run: r,
        status: ref.status, resumable: ref.resumable, pipelineId: pid, runId: r ? r.runId : null })]);
      case 'start-now': return ref.ticketId ? scheduleCall('POST', `/api/schedules/${encodeURIComponent(ref.ticketId)}/run-now`, 'Run started', 'start the run now', 'The run may have started') : undefined;
      case 'cancel': return ref.ticketId ? scheduleCall('DELETE', `/api/schedules/${encodeURIComponent(ref.ticketId)}`, 'Run cancelled', 'cancel the waiting run', 'The waiting run may not have been cancelled') : undefined;
      case 'ship': {
        // openShipItFor needs projectKey or workspaceId, and answers { opened:false, error } without one. A live run
        // object (makeRun) has no projectKey: a finished run's History row does.
        const hist = (historyCache.historyAll || []).find((h) => h && h.id === pid) || null;
        const shipRef = { ...ref, pipelineId: pid, projectKey: ref.projectKey || (hist && hist.projectKey) || '',
          workspaceId: ref.workspaceId || (r && r.workspaceId) || null };
        return Promise.resolve(chatRunControls.openShipIt(shipRef)).then((res) => {
          if (res && res.error) notify({ tone: 'err', title: CREATE_PR_FAILED, detail: res.error });
        });
      }
      case 'open-pr': { const url = m && m.pr && m.pr.url; if (url) window.open(url, '_blank', 'noopener'); return undefined; }
      default: return undefined;                    // retry, ask-changes: their buttons are disabled (D5, D24)
    }
  }

  return {
    pauseRun, showResumePending, seedResumedLog, confirmCostOverride, postResume, resumeAsks, resumeRunFromCard, closeStopModal, openStopModal,
    groupHomeOf, runAction,
  };
}
