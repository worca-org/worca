// ui/public/history/saved-actions.mjs — what a person can do with a saved run: resume it now or at a time, archive it, fetch its patch,
// and the menu with the rest.
import { RUN_ICON } from '../icons.mjs';
import { failedTitle } from '../action-errors.mjs';
import { jsonFetch, refusalText, safeJson } from '../http.mjs';
import { hasUnappliedCopy, ONLY_COPY_LOST, UNAPPLIED_COPY_LOST } from '../folder-changes.mjs';
import { dialogOpen } from '../modal-guard.mjs';
import { isNoProjectRun } from '../run-kind.mjs';
import { ENDED_SET, LIVE_SET, PARKED_SET } from '../../../src/shared/run-status.mjs';
import { hasOwnBranch, uncommittedPatchName } from '../worktree-notice.mjs';
import { syncActions } from '../run-status-card.mjs';
import { HEAD_ACTIONS, MENU_ACTIONS, runModel } from '../../../src/shared/run-model.mjs';
import { deletedBranches, leftBehindText } from '../../../src/shared/run-bulk.mjs';
import { notify } from '../feedback.mjs';
import { fmtResetAt } from '../stats-view.mjs';
import { engineLabel, usageLimitSwitches } from '../../../src/shared/engine-switch.mjs';
import { openScheduleSheet } from '../schedule-sheet.mjs';
import { scheduleHref } from '../scheduled-runs/schedule-links.mjs';
import { keepVisible } from '../ui-level.mjs';
import { NO_ANSWER, postJson, postWithAsks } from '../runs/refusal-retry.mjs';
import { btnLabelEl, paintHdAfter } from './detail-head.mjs';
import { afterDependentsNote } from '../projects/project-page.mjs';
import { menuPause } from '../runs/resume-engine.mjs';
import { runScopeQuery } from '../page-util.mjs';
import { isPaused, RD_TERMINAL } from '../runs/step-model.mjs';

// A history entry is deletable only when finished (never while live/running/
// created/pausing — the server 409s a pausing delete; this hides the button).
function isDeletableEntry(p) {
  if (!p || p.live) return false;
  const s = String(p.status || '').toLowerCase();
  return !LIVE_SET.has(s);
}

// Download patch (the Actions tab): a read-only patch of the checkout's uncommitted changes against its own HEAD
// (GET …/checkout/diff, built in a temporary git index), downloaded as a file. 204 = nothing uncommitted.
export async function downloadPatch({ url, branch, btn }) {
  const hadFocus = !!btn && document.activeElement === btn;
  if (btn) btn.disabled = true;
  let res = null;
  let blob = null;
  let error = '';
  let leftOut = '';
  try {
    res = await fetch(url);
    if (res.ok && res.status !== 204) {
      blob = await res.blob();
      leftOut = decodeURIComponent(res.headers?.get?.('X-Diff-Left-Out') || '');
    } else if (!res.ok) error = refusalText(res.status, await safeJson(res));
  } catch {
    error = refusalText(0, null, 'GET');
  } finally {
    if (btn && btn.isConnected) {
      btn.disabled = false;
      if (hadFocus && document.activeElement !== btn) btn.focus();   // disabling a focused button drops its focus
    }
  }
  if (error) { notify({ tone: 'err', title: 'Could not get the diff', detail: error, key: 'wt-diff' }); return; }
  if (!blob) { notify({ tone: 'info', title: 'Nothing uncommitted', detail: 'The folder has no uncommitted changes.', key: 'wt-diff' }); return; }
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = uncommittedPatchName(branch);
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Why: Firefox can cancel a download whose URL is revoked at once.
  setTimeout(() => URL.revokeObjectURL(href), 1000);   // not 0: Firefox can cancel a download whose URL is revoked at once
  if (leftOut) notify({ tone: 'warn', title: 'The patch is not whole', detail: leftOut, key: 'wt-diff' });
}

// Resume a paused pipeline from its history card. POST /api/resume returns the
// new live runId; the run announces itself over the WS — mirror beginRun's
// post-launch block so the user lands on the live card immediately.
// Statuses that count as "parked, resumable" for the cost-pause note.
export const PAUSED_STATUSES = ['paused', 'pausing', 'interrupted'];

// What the bar's Resume is gated on: the live run's pause reason when the pipeline has one (it
// paused after this screen loaded), else the one paintHdBanners stamped on the screen.
export function hdResumeReason(screen, live) {
  return live
    ? { reason: live.pauseReason || '', detail: live.pauseDetail || '' }
    : { reason: screen.dataset.pauseReason || '', detail: screen.dataset.pauseDetail || '' };
}

// The bar's run controls that follow the pipeline's live run, by paintRdHeader's rules: Pause
// while it is not paused, Stop while it is not over, the Resume split while it is paused (with no
// live run, a paused saved run offers Stop too: it is stopped through its row). With
// no live run, Resume keeps the saved state's rule (paused + interrupted only, and only while
// a resume point exists — v1 points were retired by the v2 upgrade; a LIVE snapshot has no
// `resumable` field, so `!== false` keeps the live path untouched).
// Idempotent: runs on load, when the row lands and on every run frame (renderRunningView).
/** The pause the history bar reads: the live run's when this tab has one, else the saved state's. */
export function hdPauseOf(live, screen, data, record) {
  const st = data?.state || {};
  return live
    ? { reason: live.pauseReason, limitEngine: live.limitEngine, limitResetAt: live.limitResetAt,
      modelConfirm: live.modelConfirm || null, limitScope: live.limitScope || null, limitModel: live.limitModel || null,
      mixed: Array.isArray(live.runEngines) }
    : { reason: screen.dataset.pauseReason || st.pauseReason, limitEngine: st.limitEngine ?? record.limitEngine,
        limitResetAt: st.limitResetAt ?? record.limitResetAt ?? null,
        modelConfirm: st.modelConfirm ?? record.modelConfirm ?? null, limitScope: st.limitScope ?? record.limitScope ?? null,
        limitModel: st.limitModel ?? record.limitModel ?? null, mixed: Array.isArray(st.runEngines) };
}
/** A usage limit the run's own engine hit offers "Resume on <engine>" in the Resume split's menu
 *  (paintResumeEngineItems), never as buttons of its own. The caret is Advanced and up; while the menu holds
 *  such an offer it shows at every mode, so Simple can switch too. `ready`: the ready engines, null = all. */
export function paintHdResumeSwitch(screen, record, data, live, resumable, ready = null) {
  const pause = hdPauseOf(live, screen, data, record);
  const offers = resumable ? usageLimitSwitches(pause, ready) : [];
  keepVisible(screen.querySelector('.hd-resume-more'), offers.length > 0 || (resumable && pauseNeedsModelMenu(pause)));
}
/** A pause whose way on lives in the Resume menu only ("Continue on <model>", "Switch model and continue…"):
 *  a model_confirm pause, or a usage limit spent on one model family. A plain Resume would pause again, so the caret
 *  shows at every mode. */
export function pauseNeedsModelMenu(pause) {
  return pause?.reason === 'model_confirm' || (pause?.reason === 'usage_limit' && pause?.limitScope === 'model');
}

/** The usage-limit pause the History detail's notice and menu item read: this run's id, the cause and the reset. */
export function hdLimitPauseOf(screen, data, record, pause) {
  return { pipelineId: record.id, pauseDetail: screen.dataset.pauseDetail || data.state?.pauseDetail || '',
    limitEngine: pause.limitEngine, limitResetAt: pause.limitResetAt };
}

export const HD_RESUMABLE = PARKED_SET;

/** Pause reasons that never get a scheduled resume (clarify: caps are live decisions). */
export const SCHEDULE_REFUSED_PAUSE = new Set(['cost_pipeline', 'cost_total', 'cost_pipeline_policy', 'cost_total_policy']);

/**
 * "Resume at…" — schedule a one-off resume of a paused run. Uses the schedule sheet
 * (one-off time; missed-slot policy pre-selected to Skip per the clarify answer — the
 * user may still pick "Start it late" — or "After a run": when another run of the same
 * target ends), then POSTs the ticket. A resume continues on its own branch, so it never
 * sends sourceFromPrevious (the sheet has no such control; the server refuses it).
 */
export async function scheduleResumeAt({ pipelineId, title, projectDir = null, workspaceId = null, runEngine = null, pause = null }, btn) {
  // After a usage limit the run's engine hit, the resume may go to another engine (each has its own allowance).
  const saved = runEngine || 'claude';
  const others = usageLimitSwitches(pause || {});
  const q = workspaceId ? `workspaceId=${encodeURIComponent(workspaceId)}` : (projectDir ? `projectDir=${encodeURIComponent(projectDir)}` : '');
  // The run being resumed is paused, so after-candidates lists it: it can never wait on itself.
  const candidates = q ? async () => {
    const c = await jsonFetch('GET', `/api/schedules/after-candidates?${q}`);
    return { runs: (c.runs || []).filter((x) => x.pipelineId !== pipelineId), tickets: c.tickets || [] };
  } : null;
  const res = await openScheduleSheet({
    engine: others.length ? { choices: [saved, ...others].map((e) => [e, engineLabel(e)]), value: saved } : null,
    candidates,
    initial: { ifMissed: 'skip' },        // pre-selected, not locked — "Start it late" stays available
    runTitle: `Resume ‘${title || pipelineId}’`,
    heading: 'Schedule the resume',
    confirmLabel: 'Schedule resume',
  });
  if (!res || !(res.scheduledFor || res.after)) return;
  if (btn) btn.disabled = true;
  const when = res.after
    ? { after: { kind: res.after.kind, id: res.after.id }, afterPolicy: res.afterPolicy || 'done' }
    : { scheduledFor: res.scheduledFor, ifMissed: res.ifMissed, ...(res.ifMissed === 'run' && res.graceMin != null ? { graceMin: res.graceMin } : {}) };
  const { data, failed } = await postResumeTicket({
    pipelineId, ...when,
    // Why: Naming the saved engine would move every step of a run with several engines onto it.
    ...(res.engine && res.engine !== saved ? { engine: res.engine } : {}),
  });
  if (btn) btn.disabled = false;
  if (!failed) { location.hash = scheduleHref({ ticketId: data.runId }); return; }   // the new one-off ticket, opened
  // The menu has closed by now, so the reason needs a surface of its own.
  notify({ ...failed, action: { label: 'Open Schedules', run: () => { location.hash = 'schedules'; } } });
}

/** Schedule a paused run's resume: the ticket as `data`, or `failed`, the toast that says why there is none (or that
 *  nobody knows). */
export async function postResumeTicket(body) {
  const { ok, lost, status, data } = await postWithAsks({ post: (b) => postJson('/api/schedules/resume', b), body });
  if (ok) return { data };
  return { failed: { tone: 'err', ...(lost ? NO_ANSWER : { title: 'Could not schedule the resume', detail: refusalText(status, data) }) } };
}

const ARCHIVE_GATE_KEPT = 'Recover or discard the kept work first';
const ARCHIVE_GATE_CHECKOUT = 'Close the local copy in Actions first';
export function hdSetArchiveGate(btn, retained, checkout = null) {
  if (!btn) return;
  // An IN-FLIGHT archive owns its button outright — the mirror of
  // refreshHistResumeGating's `resumeState === 'busy'` guard. The DELETE removes a
  // worktree and a branch (seconds, not milliseconds), and any repaint inside that
  // window — a `pipelines-changed` broadcast for ANOTHER pipeline reaches here
  // through refreshHdFromRow — would otherwise re-enable a button still reading
  // "Archiving…" (second click = second DELETE, whose 404 stamps an error for an
  // archive that in fact succeeded).
  if (btn.dataset.archiveState === 'busy') return;
  btn.disabled = !!(retained || checkout);
  btn.title = retained ? ARCHIVE_GATE_KEPT : checkout ? ARCHIVE_GATE_CHECKOUT : '';
}
/** The run page's one ⋯, live and saved, every level. Its groups, in the canvas's
 *  order, a separator only between two groups that both have items: Save as preset, Rerun and `extra` (the saved page's
 *  Use as test example); `away` (the live page's Away mode header and options, while the run goes); then Report this
 *  run, and Archive (danger) or Restore. The tools are never items: the bar's tool group shows at every width. */
export function runMoreItems(screen, { away = [], extra = [] } = {}) {
  const offered = (sel) => { const b = screen.querySelector(sel); return b && !b.hidden ? b : null; };
  const own = [];
  const preset = offered('.hd-save-preset, .rd-save-preset');
  if (preset) own.push({ label: 'Save as preset', title: preset.title, onSelect: () => preset.click() });
  const rerun = offered('.hd-rerun, .rd-rerun');
  if (rerun) own.push({ label: 'Rerun', icon: RUN_ICON, disabled: rerun.disabled, title: rerun.title, ...(rerun.dataset.hint ? { hint: rerun.dataset.hint } : {}), onSelect: () => rerun.click() });
  own.push(...extra);
  const report = offered('.hd-report, .rd-report');
  const archive = offered('.hd-archive, .rd-archive');
  const restore = offered('.hd-restore');
  const run = [];
  if (report) run.push({ label: 'Report this run', onSelect: () => report.click() });
  if (archive) run.push({ label: 'Archive', danger: true, disabled: archive.disabled, title: archive.title, onSelect: () => archive.click() });
  else if (restore) run.push({ label: 'Restore', onSelect: () => restore.click() });
  return [own, away, run].filter((g) => g.length).flatMap((g, i) => (i ? [{ sep: true }, ...g] : g));
}

// Base conflicts: one line per branch from the loaded detail (data.state), Re-check / Update branch /
// Resolve in a pipeline / Resolve in a terminal. Idempotent (re-run by refreshHdFromRow); handlers are properties.

// The Actions row offers "Try it on this machine" only when Check out would be accepted: finished, a branch of its own, no kept work.
export function hdCanTry(record, st, retained, provisional) {
  return hasOwnBranch(record) && ENDED_SET.has(st && st.status) && !retained && !provisional;
}

export function createSavedActions({ host: el, deps }) {
  const {
    confirmModal, latestPipelineRun, histRun, rdModelRun, withPrWatch, memoFor, runAction, upsertRun,
    loadHistoryView, alertRun, showResumePending, seedResumedLog, postResume, resumeAsks, settleFinishedParkedCopy,
    historyRunUrl, hideViewer, renderRunningView, landOnResumedRun, updateNavCounts, paintRunsList, readLastRun,
    forgetLastRun, dropHistoryRun, historyRowsEdited, paintHistory, paintHdLive, paintHdSavePreset, paintHdBase, paintHdPr,
    paintHdBanners, paintHdPublish, scheduleLimitResume, repaintLimitNotices, pickResumeModel, resumePipelineOnEngine,
    dropArchivedRun, pauseRun, openStopModal, hdCurrentRecord, reloadHistDetail, openReportModal, leaveSavedRun,
  } = deps;

  // Disable a history Resume button while a total-budget pause is still blocked by
  // the current window. Shared by setupHdActions (first paint) and
  // refreshHistResumeGating (every later budget change).
  function applyHistResumeGate(btn, pauseReason, budget, pauseDetail = '') {
    const totalBlocked = pauseReason === 'cost_total' && !!(budget && budget.blocked);
    btn.disabled = totalBlocked;
    if (totalBlocked) {
      btn.title = `Total budget reached: blocked until ${fmtResetAt(budget.windowEndMs)} or a higher total limit`;
    } else if (pauseReason === 'error' || pauseReason === 'recoverable') {
      // An error pause is never gated — the tooltip carries the cause instead.
      btn.title = pauseReason === 'recoverable'
        ? `Paused on a recoverable error${pauseDetail ? `: ${pauseDetail}` : ''}. Resume once it clears`
        : `Paused after an error${pauseDetail ? `: ${pauseDetail}` : ''}. Fix the cause, then resume`;
    } else {
      btn.title = '';
    }
  }

  // Re-gate the mounted history Resume button from its pause reason (the live run's,
  // else the dataset.pauseReason stamp paintHdBanners left behind), so a budget change
  // unblocks it without a refetch. Detail-screen roots ONLY: Resume left the list card
  // with the accordion.
  function refreshHistResumeGating() {
    // The Runs page's saved screen.
    const roots = [el.histDetail].filter(Boolean).flatMap((h) => [...h.querySelectorAll('.hd')]);
    for (const root of roots) {
      const btn = root.querySelector('.hd-resume');
      if (!btn || btn.hidden) continue;
      if (btn.dataset.resumeState === 'busy') continue;   // an in-flight resume (gateHdResume)
      const live = deps.histDetailState && deps.histDetailState.screen === root ? hdLiveRun(deps.histDetailState.record) : null;
      gateHdResume(btn, hdResumeReason(root, live));
    }
  }

  // Continue without cap from the saved run's row that needs you: same confirmation as the live
  // page, then resumePipeline's POST -> upsert -> land-on-the-live-card recipe
  // with the persistent per-pipeline cap override.
  async function histCostOverride(projectDir, id, record, btn) {
    const ok = await confirmModal({ ...deps.COST_OVERRIDE_CONFIRM });
    if (!ok) return;
    // `id` is spread ON TOP of the record, not used as a fallback: resumePipeline
    // POSTs `p.id`, so `resumePipeline(record || { id }, …)` would silently ignore
    // the explicit parameter whenever `record` is truthy and make the signature lie.
    await resumePipeline({ ...(record || {}), id }, projectDir, btn, { ignoreCostCap: true });
  }

  // The pipeline's newest run in this tab's runs map (latestPipelineRun: never a superseded
  // lineage) that the current server knows. An entry from before a server restart died with the
  // old process: its run is neither live nor the end of the pipeline (the saved state rules).
  function hdPipelineRun(record) {
    return record && record.id ? latestPipelineRun(record.id, { currentBoot: true }) : null;
  }

  // That run while it is not over. POST /api/pause and /api/stop take a live runId, which the
  // saved run does not have (a PAUSED saved run is stopped by its pipeline id instead).
  function hdLiveRun(record) {
    const r = hdPipelineRun(record);
    return r && !RD_TERMINAL.includes(r.status) ? r : null;
  }

  // Budget-gate the bar's Resume. Callers skip an IN-FLIGHT resume: it owns its button outright,
  // and applyHistResumeGate would re-enable it mid-POST (second click = second POST /api/resume).
  // A FAILED one does not get to opt out of budget gating for the life of the screen (the detail
  // screen is never rebuilt, and nothing clears the flag) — otherwise a `cost_total` block that
  // lands later leaves the button enabled and the user clicks into a guaranteed 403. Re-gate,
  // then restore the error title when gating did not take the button away.
  function gateHdResume(btn, { reason, detail }) {
    applyHistResumeGate(btn, reason, deps.budgetState.budget, detail);
    if (btn.dataset.resumeState === 'error' && btn.dataset.resumeError && !btn.disabled) {
      btn.title = btn.dataset.resumeError;
    }
  }

  /** The engine a saved run resumes on by default: its live run's, else the saved state's. */
  function hdRunEngine(record, data) {
    const live = hdLiveRun(record);
    return (live && live.runEngine) || data?.state?.runEngine || 'claude';
  }

  /** The pipeline's run in this tab that stands for the record (hdPipelineRun: its live run, else the newest one that
   *  ended, which a History row still reading `running` or `paused` has not caught up with), else the saved row. */
  const hdModelRun = (record, data) => {
    const r = hdPipelineRun(record);
    // The run page's model reads Needs you from a stopped watch too (the PR status cache's).
    return withPrWatch(r ? rdModelRun(r) : histRun(record, data && data.state), record && record.id ? { id: record.id, projectKey: record.projectKey } : null);
  };
  /** The finished page's bar buttons, decided by the run model. */
  function paintHdActions(screen, record, data) {
    const bar = screen.querySelector('.rd-bar-end');
    const slot = bar && bar.querySelector('.rd-actions');
    if (!slot) return;
    const mr = hdModelRun(record, data);
    const m = runModel(mr, { memo: memoFor(record.id) });
    const resumeBtn = bar.querySelector('.hd-resume');
    const split = bar.querySelector('.hd-resume-split');
    const pause = bar.querySelector('.hd-pause');
    const stop = bar.querySelector('.hd-stop');
    const live = hdLiveRun(record);
    const resumable = !!resumeBtn && resumeBtn.dataset.resumable === '1';
    const pausing = !!live && String(live.status || '') === 'pausing';
    syncActions(slot, m, {
      own: {
        // paintHdLive keeps its resumable rule (archived, over, st.resumable) and records it here.
        ...(resumable ? { resume: resumeBtn } : {}),
        // .hd-pause never carries dataset.action (only .rd-pause does), so pauseResumeOwn cannot be used here: it is
        // the Pause of a running live run, and keeps its own handler (its "Could not pause" error).
        ...(live && String(live.status || '') === 'running' ? { pause } : {}),
        stop,
      },
      pool: [resumeBtn, pause, stop],                       // the template's hidden states never linger
      // Archive and Report live in the ⋯; ship, View PR, Retry and Ask for changes in the card head.
      // Resume shows only when paintHdLive's rule (HD_RESUMABLE, not archived or over) holds, or disabled while a live
      // run is still pausing; never as a button that cannot work.
      skip: [...MENU_ACTIONS, ...HEAD_ACTIONS, ...(resumable || pausing ? [] : ['resume'])],
      disable: { 'ask-changes': "Ask for changes from the run's chat", ...(pausing && !resumable ? { resume: 'Pausing…' } : {}) },
      onAction: (id, b) => runAction({ runId: live ? live.runId : null, pipelineId: record.id, title: record.title, status: mr.status,
        ...(mr.resumable === false ? { resumable: false } : {}), projectKey: record.projectKey || '', workspaceId: record.workspaceId || null }, id, b, m),
    });
    // .hd-resume starts hidden in the template; the split follows it (as .rd-resume-split follows .rd-pause).
    if (split && resumeBtn) split.hidden = resumeBtn.hidden;
  }

  // The POST /api/resume -> upsert -> seed-log -> land-on-running recipe, shared by
  // the detail header and the cost-override path.
  async function resumePipeline(p, projectDir, btn, opts = {}) {
    // `navigate:false` (the chat run card): resume in place — no hop to the new run's page.
    const { navigate = true } = opts;
    const labelEl = btnLabelEl(btn);
    // Claim the button for the duration of the round-trip (and keep the failure
    // message afterwards). `applyHistResumeGate` writes `btn.disabled` and
    // `btn.title = ''` UNCONDITIONALLY, and refreshHistResumeGating now runs from
    // every paintHistory() while a detail screen with data is open — including the
    // `pipelines-changed` force-reload this very resume triggers. Without the claim
    // that broadcast re-enables `.hd-resume` mid-POST (a second click = a second
    // POST /api/resume) and wipes the `Could not resume: …` title the row relies on. The
    // detail screen is never rebuilt, so the dataset flag really does survive there.
    // It does NOT protect the LIST button, and the claim is not what makes that
    // safe: renderHistory() rebuilds every card, destroying flag, label and title
    // alike — the status quo, unchanged here. Precedent: startSubmitInFlight.
    const claim = () => { btn.disabled = true; btn.dataset.resumeState = 'busy'; labelEl.textContent = 'Resuming…'; };
    const label = labelEl.textContent;
    const giveBack = () => { btn.disabled = false; labelEl.textContent = label; delete btn.dataset.resumeState; };
    let sent = opts;
    try {
      const out = await postWithAsks({
        post: (o) => postResume(p.id, o), body: opts,
        beforeSend: () => { claim(); showResumePending(p.id, true); },
        handlers: resumeAsks({ idle: () => { labelEl.textContent = label; } }),
      });
      sent = out.sent;
      if (out.stopped) {
        giveBack();
        if (out.value?.focusBack && btn.isConnected) btn.focus({ preventScroll: true });   // Cancel: back to the Resume the user pressed
        if (out.value?.finishedAs) {
          // The person stays where they are: every parked copy ends, and the fresh row says the run finished.
          for (const r of [...deps.runs.values()]) if (r.pipelineId === p.id && isPaused(r)) settleFinishedParkedCopy(r, out.value.finishedAs, { navigate: false });
          loadHistoryView({ force: true });
        }
        return;
      }
      if (out.lost) throw Object.assign(new Error(NO_ANSWER.detail, { cause: out.lost }), { title: NO_ANSWER.title });
      const { data } = out;
      if (!out.ok) throw new Error(refusalText(out.status, data));
      upsertRun({
        runId: data.runId, title: p.title || p.id, projectDir: p.projectDir || projectDir || '',
        status: 'starting', pipelineId: p.id, local: true,
      });
      // Seed the resumed run with the pre-pause log so the live card is continuous.
      // Prefer an in-memory paused run sharing this pipelineId (exact, no fetch);
      // otherwise fall back to the persisted NDJSON (resume from History / reload).
      const prior = [...deps.runs.values()].find(
        (x) => x.runId !== data.runId && x.pipelineId === p.id && Array.isArray(x.logLines) && x.logLines.length
      );
      await seedResumedLog(data.runId, prior ? prior.logLines : null, prior ? null : historyRunUrl(p.id, p, '/log'));
      // Carry the branch label onto the resumed card so it doesn't blank until the
      // first state event lands. History LIST entries carry `branch` as a STRING,
      // which the old object-only read missed.
      const nr = deps.runs.get(data.runId);
      if (nr) {
        const feat = (prior && prior.branchFeature)
          || (p.branch && typeof p.branch === 'object' ? p.branch.feature : null)
          || (typeof p.branch === 'string' ? p.branch : null);
        if (feat) nr.branchFeature = feat;
      }
      if (prior) { deps.alerts.onResolved(alertRun(prior)); deps.runs.delete(prior.runId); }   // drop the superseded paused run (no split/dup)
      showResumePending(p.id, false);   // any other parked copy of it
      hideViewer();
      updateNavCounts();
      // The continuous live card: the Runs page when `navigate`; Chat never leaves for a resume.
      landOnResumedRun(data.runId, { navigate });
      renderRunningView();
    } catch (err) {
      showResumePending(p.id, false);
      // Survives later repaints ON THE DETAIL SCREEN (it is never rebuilt). A LIST
      // card is rebuilt wholesale by renderHistory(), which drops flag, label and
      // title together — status quo, unchanged here.
      btn.dataset.resumeState = 'error';
      btn.dataset.resumeError = `${err.title ? `${err.title}.` : 'Could not resume:'} ${err.message}`;
      btn.disabled = false;
      labelEl.textContent = label;
      btn.title = btn.dataset.resumeError;             // the server's 400 surfaces here
      notify({ tone: 'err', title: err.title || 'Could not resume the run', detail: err.message, key: `resume-${p.id}`,
        action: { label: 'Retry', run: () => resumePipeline(p, projectDir, btn, sent) } });
    }
  }
  /** The run page's one Archive: confirm, DELETE, toast. `btn` is the hidden carrier the ⋯ item clicks; it
   *  holds the gate and the busy label. `rec` is the History row (id, projectKey, projectDir, title); `run` is the
   *  authoritative status/resumable carrier (the detail state, or the live run), the row when absent. `told`: the server
   *  refused, and the person is asked again. `lost` (LOST_KINDS) is what it found and no question named, `said` its words for
   *  it, `yes` what the person let go before. */
  async function archiveRunFlow({ btn, rec: r, run, screen, onGone, told = null }) {
    if (!btn || btn.disabled || !r) return;
    // The dependents read is async and no modal is up yet: hold the button under the house 'busy' flag
    // (hdSetArchiveGate leaves a busy button alone) so a second click cannot run this flow — and its
    // DELETE — twice. Released before the modal opens; the scrim covers the button from there on.
    btn.dataset.archiveState = 'busy'; btn.disabled = true;
    const st = run || r;
    const row = (deps.historyCache.historyAll || []).find((p) => p && p.id === r.id);
    const lost = told ? told.lost : hasUnappliedCopy(row, st) ? ['unapplied'] : [];
    const yes = [...(told?.yes || []), ...lost];   // the server lets nothing else go
    // An interrupted run that could still resume loses its resume point (Restore never brings it back).
    const parked = String(st.status || '').toLowerCase() === 'interrupted' && st.resumable !== false;
    const chainNote = (lost.length ? `\n\n${told ? told.said : (isNoProjectRun(r) ? ONLY_COPY_LOST : UNAPPLIED_COPY_LOST)}` : '')
      + await afterDependentsNote(`pipelineId=${encodeURIComponent(r.id)}`)
      + (parked ? "\n\nIt is interrupted and can't be resumed afterwards." : '');
    delete btn.dataset.archiveState; btn.disabled = false;
    // This copy is fixed VERBATIM — do not paraphrase (only the
    // run-title context line above it is ours; only the page name changed when
    // History merged into Runs). The title says "run", matching the Runs page's
    // own naming; the message body below is the spec's, untouched.
    // `.confirm-message` already
    // declares white-space:pre-line, so the blank line renders as a paragraph.
    const ok = await confirmModal({
      title: 'Archive this run?',
      message: isNoProjectRun(r)   // no branch, worktree or PR; its files live only in the run folder Archive removes
        ? `${r.title || r.id}\n\nIt moves out of Runs. The files it made and its run artifacts (logs, results) are removed.${chainNote}`
        : `${r.title || r.id}\n\nIt moves out of Runs. The local branch, worktree, and run artifacts (logs, results, diff) are removed. The remote branch and any open PR stay untouched.${chainNote}`,
      confirmLabel: 'Archive',
      danger: true,
      ...(lost.length || parked ? { focus: 'cancel' } : {}),
    });
    if (!ok) return;
    const label = btnLabelEl(btn);
    btn.dataset.archiveState = 'busy';   // read by hdSetArchiveGate
    btn.disabled = true;
    label.textContent = 'Archiving…';
    try {
      const qs = runScopeQuery(r);
      const { warnings = [] } = await jsonFetch('DELETE', `/api/runs/${encodeURIComponent(r.id)}?${qs}${yes.map((kind) => `&${kind}=1`).join('')}`);
      dropHistoryRun(r);
      deps.toolPanel?.closeScope({ type: 'run', id: r.id });   // its tabs go (the server closed its shells)
      if (deps.historyCache.historyArchived) paintRunsList();
      const m = readLastRun();
      if (m && m.pipelineId === r.id && (!m.projectKey || m.projectKey === r.projectKey)) forgetLastRun();
      paintHistory();
      onGone();                                     // the archived run is gone: back to the list
      notify({ tone: warnings.length ? 'warn' : 'ok', title: 'Run archived', detail: leftBehindText([{ title: r.title || r.id, warnings }]) });
    } catch (err) {
      // Cleared only on failure: the success path leaves the page and the screen
      // (button included) is discarded.
      delete btn.dataset.archiveState;
      btn.disabled = false;
      label.textContent = 'Archive';
      // Only while the person is still on this run: a late answer must not take the place of another question.
      const more = (err.data?.lost || []).filter((kind) => !yes.includes(kind));
      if (more.length && btn.isConnected && !dialogOpen()) return archiveRunFlow({ btn, rec: r, run, screen, onGone, told: { lost: more, said: err.message, yes } });
      notify({ tone: 'err', title: failedTitle(err, 'Could not archive the run', 'The run may not have been archived'), detail: err.message, key: `archive-${r.id}`,
        action: btn.isConnected ? { label: 'Retry', run: () => btn.isConnected && btn.click() } : null });   // a page that was drawn anew has another button
    }
  }

  function setupHdActions(screen, record, data) {
    const st = data.state;
    const held = paintHdBanners(screen, record, data);

    // The bar's run controls. Bound unconditionally, once: their visibility follows the
    // pipeline's live run (paintHdLive, every frame), so a pipeline that pauses after the
    // screen loaded offers a working Resume. Every handler resolves the record at CLICK time.
    const resumeBtn = screen.querySelector('.hd-resume');
    resumeBtn.addEventListener('click', () => {
      const r = hdCurrentRecord(record);              // never the load-time object
      resumePipeline(r, r.projectDir || null, resumeBtn);
    });

    // Scheduled resume ("Resume at…" in the split's menu); paintHdLive gates the item.
    const resumeMore = screen.querySelector('.hd-resume-more');
    const resumeMenu = screen.querySelector('.hd-resume-menu');
    const resumeAtItem = screen.querySelector('.hd-resume-at-item');
    if (resumeMore && resumeMenu && resumeAtItem) {
      const closeResumeMenu = () => {
        if (!resumeMenu.hidden) { resumeMenu.hidden = true; resumeMore.setAttribute('aria-expanded', 'false'); }
      };
      resumeMore.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = resumeMenu.hidden;
        resumeMenu.hidden = !open;
        resumeMore.setAttribute('aria-expanded', open ? 'true' : 'false');
        (open ? resumeMenu.querySelector('[role="menuitem"]:not([hidden])') || resumeAtItem : resumeMore).focus();
      });
      // The engine items (paintResumeEngineItems), read at CLICK time like Resume itself. Their clones are
      // painted after setup, so one delegated listener on the menu.
      resumeMenu.addEventListener('click', (e) => {
        const item = e.target.closest('.resume-on-saved, .resume-on-other:not([data-template]), .resume-with-model, .resume-confirm-model');
        if (!item || !resumeMenu.contains(item)) return;
        e.stopPropagation();
        closeResumeMenu();
        if (resumeBtn.disabled || resumeBtn.dataset.resumeState === 'busy') return;
        const r = hdCurrentRecord(record);
        const saved = hdRunEngine(r, data);
        if (item.classList.contains('resume-confirm-model')) { resumePipeline(r, r.projectDir || null, resumeBtn, { confirmModel: item.dataset.model }); return; }
        if (item.classList.contains('resume-with-model')) {
          pickResumeModel(saved, menuPause(resumeMenu))
            .then((model) => { if (model) resumePipeline(r, r.projectDir || null, resumeBtn, { model }); });
          return;
        }
        resumePipelineOnEngine(r, saved, resumeBtn, item.classList.contains('resume-on-other') ? item.dataset.engine : saved,
          { offer: item.classList.contains('resume-on-other'), mixed: Array.isArray(data?.state?.runEngines) });
      });
      const resumeLimitItem = screen.querySelector('.hd-resume-limit-item');
      resumeLimitItem.addEventListener('click', (e) => {
        e.stopPropagation();
        const at = Number(resumeLimitItem.dataset.at);
        closeResumeMenu();
        if (at) scheduleLimitResume(hdCurrentRecord(record).id, at, resumeLimitItem, repaintLimitNotices);
      });
      resumeAtItem.addEventListener('click', (e) => {
        e.stopPropagation();
        if (resumeAtItem.disabled) return;
        closeResumeMenu();
        const r = hdCurrentRecord(record);   // never the load-time object (record-identity rule)
        scheduleResumeAt({ pipelineId: r.id, title: r.title, projectDir: r.projectDir || null, workspaceId: r.workspaceId || null,
          runEngine: hdRunEngine(r, data), pause: hdPauseOf(hdLiveRun(r), screen, data, r) }, resumeAtItem);
      });
      resumeMenu.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); closeResumeMenu(); resumeMore.focus(); }
      });
    }

    // Pause / Stop: the pipeline's live run, resolved at CLICK time (record-identity rule; a
    // resume mints a new live run), never the one painted at bind time.
    const pauseBtn = screen.querySelector('.hd-pause');
    pauseBtn.addEventListener('click', async () => {
      if (pauseBtn.disabled) return;   // a pause request is in flight
      const live = hdLiveRun(hdCurrentRecord(record));
      if (!live) return;
      // pauseRun logs a failure to the run's log, which this page does not show: say it inline, and
      // take it away once a retry goes through (only our own line: the slot is shared).
      const failed = await pauseRun(live.runId, pauseBtn);
      const errEl = screen.querySelector('.hd-error');
      if (failed && errEl) { errEl.hidden = false; errEl.textContent = `${failedTitle(failed, 'Could not pause', 'The run may not have been paused')}: ${failed}`; }
      else if (errEl && /^(Could not pause|The run may not have been paused): /.test(errEl.textContent)) { errEl.hidden = true; errEl.textContent = ''; }
    });
    screen.querySelector('.hd-stop').addEventListener('click', () => {
      const rec = hdCurrentRecord(record);
      const live = hdLiveRun(rec);
      if (live) { openStopModal({ runId: live.runId }); return; }
      // A paused saved run: stopped through its row, then this page re-reads what it became.
      const st = deps.histDetailState && deps.histDetailState.data ? deps.histDetailState.data.state : null;
      if (!st || String((rec && rec.status) || st.status || '').toLowerCase() !== 'paused') return;
      openStopModal({
        pipelineId: rec.id, title: st.title || rec.title || rec.id,
        branch: (st.branch && st.branch.feature) || '',
        onStopped: () => {
          // The list row says so at once (Needs you drops it) and its repaint re-reads this page
          // (refreshHdFromRow) — once, whichever lands first, this or the `pipelines-changed` reload.
          const row = (deps.historyCache.historyAll || []).find((p) => p && p.id === rec.id && p.projectKey === rec.projectKey);
          if (row) { row.status = 'stopped'; historyRowsEdited(); paintHistory(); }
          else reloadHistDetail();
        },
      });
    });
    paintHdLive(screen, record, data);

    // Archive: honest copy, confirmModal (not window.confirm). Deletability is
    // judged on the AUTHORITATIVE detail status (a deep link's minimal record has none).
    // An ARCHIVED run flips the menu to Restore instead: Archive must not re-run over a
    // row whose FS was already reclaimed (the server would only stamp a second archive).
    const archiveBtn = screen.querySelector('.hd-archive');
    const restoreBtn = screen.querySelector('.hd-restore');
    const archived = !!st.archivedAt;
    if (!archived && isDeletableEntry({ ...record, status: st.status })) {
      archiveBtn.hidden = false;
      hdSetArchiveGate(archiveBtn, held.retained, held.checkout);
      archiveBtn.addEventListener('click', () => {
        void archiveRunFlow({ btn: archiveBtn, rec: hdCurrentRecord(record), run: st, screen, onGone: () => leaveSavedRun() });
      });
    }

    // Restore (the Archived list's inverse): shown only when the AUTHORITATIVE detail says
    // the run is archived. Same confirmModal pattern as Archive; the server clears
    // archived_at, and nothing on disk comes back — the restored run is a read-only record
    // with a working PR link, its audit timeline and its Statistics cost.
    if (archived && restoreBtn) {
      restoreBtn.hidden = false;
      restoreBtn.addEventListener('click', async () => {
        if (restoreBtn.disabled) return;
        const r = hdCurrentRecord(record);              // never the load-time object
        const gone = deletedBranches(st.target === 'workspace' ? Object.values(st.branches || {}) : [st.branch])
          .map((b) => `\n\nThe local branch ${b.name} was at ${b.tip}.`).join('');
        const ok = await confirmModal({
          title: 'Restore this run?',
          message: isNoProjectRun(r)   // no PR, branch or worktree, and the files it made went with the archive
            ? `${r.title || r.id}\n\nIt moves back into Runs with its Q&A, review verdicts and audit timeline. The files it made and its run artifacts (logs, results) were removed by the archive and are not rebuilt.`
            : `${r.title || r.id}\n\nIt moves back into Runs with its PR link, Q&A, review verdicts and audit timeline. The run artifacts (logs, results, diff), branch and worktree were reclaimed by the archive and are not rebuilt.${gone}`,
          confirmLabel: 'Restore',
        });
        if (!ok) return;
        const label = btnLabelEl(restoreBtn);
        restoreBtn.disabled = true;
        label.textContent = 'Restoring…';
        try {
          const qs = runScopeQuery(r);
          await jsonFetch('POST', `/api/runs/${encodeURIComponent(r.id)}/restore?${qs}`);
          // The archived feed loses the row, and the plain list refreshes so the run
          // re-enters Finished (its status is terminal).
          dropArchivedRun(r);
          loadHistoryView({ force: true });
          // Back to the list under the SAME chip: from Archived, that is the rest of the
          // archive (restoring several in a row), so the toast carries the way to the run.
          leaveSavedRun();
          notify({ tone: 'ok', title: 'Run restored', key: `restore-${r.id}`,
            action: { label: 'Open', run: () => { location.hash = `history/${r.projectKey}/${r.id}`; } } });
        } catch (err) {
          restoreBtn.disabled = false;
          label.textContent = 'Restore';
          notify({ tone: 'err', title: failedTitle(err, 'Could not restore the run', 'The run may not have been restored'), detail: err.message, key: `restore-${r.id}`,
            action: { label: 'Retry', run: () => restoreBtn.isConnected && restoreBtn.click() } });
        }
      });
    }

    const reportBtn = screen.querySelector('.hd-report');
    // `{ ...record, status: st.status }`, exactly like the .hd-archive gate above —
    // NOT isDeletableEntry(record). That predicate is a DENY-list, so a deep link's
    // minimal {id, projectKey} stub, which carries neither `status` nor `live`, reads
    // as DELETABLE and would offer "Report this run" on a pipeline that is still
    // going. `st` is the AUTHORITATIVE detail status.
    if (isDeletableEntry({ ...record, status: st.status })) {
      reportBtn.hidden = false;
      reportBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        // refreshHdFromRow REPLACES histDetailState.record, so resolve at CLICK time.
        openReportModal(hdCurrentRecord(record).id);
      });
    }
    // else: the template ships it `hidden`, and this screen is never re-set-up — a run
    // that goes terminal while the screen is open offers the button on the next visit,
    // exactly like Archive.

    paintHdPr(screen, record, data);
    paintHdAfter(screen, record, data);
    void paintHdSavePreset(screen, data);
    paintHdPublish(screen, record, data);
    deps.baseCheckItem.hdBaseAutoFor = record.id;
    paintHdBase(screen, record, data);
  }

  return {
    refreshHistResumeGating, histCostOverride, hdPipelineRun, hdLiveRun, gateHdResume, hdRunEngine, hdModelRun,
    paintHdActions, resumePipeline, archiveRunFlow, setupHdActions,
  };
}
