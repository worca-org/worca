import { RUN_ICON } from '../icons.mjs';
import { pauseNoteOf, pauseDetailLine } from '../../../src/shared/cli-finding.mjs';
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

function isDeletableEntry(p) {
  if (!p || p.live) return false;
  const s = String(p.status || '').toLowerCase();
  return !LIVE_SET.has(s);
}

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
      if (hadFocus && document.activeElement !== btn) btn.focus();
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
  setTimeout(() => URL.revokeObjectURL(href), 1000);
  if (leftOut) notify({ tone: 'warn', title: 'The patch is not whole', detail: leftOut, key: 'wt-diff' });
}

export const PAUSED_STATUSES = ['paused', 'pausing', 'interrupted'];

export function hdResumeReason(screen, live) {
  return live
    ? { reason: live.pauseReason || '', detail: live.pauseDetail || '' }
    : { reason: screen.dataset.pauseReason || '', detail: screen.dataset.pauseDetail || '' };
}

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
export function paintHdResumeSwitch(screen, record, data, live, resumable, ready = null) {
  const pause = hdPauseOf(live, screen, data, record);
  const offers = resumable ? usageLimitSwitches(pause, ready) : [];
  keepVisible(screen.querySelector('.hd-resume-more'), offers.length > 0 || (resumable && pauseNeedsModelMenu(pause)));
}
export function pauseNeedsModelMenu(pause) {
  return pause?.reason === 'model_confirm' || (pause?.reason === 'usage_limit' && pause?.limitScope === 'model');
}

export function hdLimitPauseOf(screen, data, record, pause) {
  return { pipelineId: record.id, pauseDetail: screen.dataset.pauseDetail || data.state?.pauseDetail || '',
    limitEngine: pause.limitEngine, limitResetAt: pause.limitResetAt };
}

export const HD_RESUMABLE = PARKED_SET;

export const SCHEDULE_REFUSED_PAUSE = new Set(['cost_pipeline', 'cost_total', 'cost_pipeline_policy', 'cost_total_policy']);

export async function scheduleResumeAt({ pipelineId, title, projectDir = null, workspaceId = null, runEngine = null, pause = null }, btn) {
  const saved = runEngine || 'claude';
  const others = usageLimitSwitches(pause || {});
  const q = workspaceId ? `workspaceId=${encodeURIComponent(workspaceId)}` : (projectDir ? `projectDir=${encodeURIComponent(projectDir)}` : '');
  const candidates = q ? async () => {
    const c = await jsonFetch('GET', `/api/schedules/after-candidates?${q}`);
    return { runs: (c.runs || []).filter((x) => x.pipelineId !== pipelineId), tickets: c.tickets || [] };
  } : null;
  const res = await openScheduleSheet({
    engine: others.length ? { choices: [saved, ...others].map((e) => [e, engineLabel(e)]), value: saved } : null,
    candidates,
    initial: { ifMissed: 'skip' },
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
    ...(res.engine && res.engine !== saved ? { engine: res.engine } : {}),
  });
  if (btn) btn.disabled = false;
  if (!failed) { location.hash = scheduleHref({ ticketId: data.runId }); return; }
  notify({ ...failed, action: { label: 'Open Schedules', run: () => { location.hash = 'schedules'; } } });
}

export async function postResumeTicket(body) {
  const { ok, lost, status, data } = await postWithAsks({ post: (b) => postJson('/api/schedules/resume', b), body });
  if (ok) return { data };
  return { failed: { tone: 'err', ...(lost ? NO_ANSWER : { title: 'Could not schedule the resume', detail: refusalText(status, data) }) } };
}

const ARCHIVE_GATE_KEPT = 'Recover or discard the kept work first';
const ARCHIVE_GATE_CHECKOUT = 'Close the local copy in Actions first';
export function hdSetArchiveGate(btn, retained, checkout = null) {
  if (!btn) return;
  if (btn.dataset.archiveState === 'busy') return;
  btn.disabled = !!(retained || checkout);
  btn.title = retained ? ARCHIVE_GATE_KEPT : checkout ? ARCHIVE_GATE_CHECKOUT : '';
}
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

  function applyHistResumeGate(btn, pauseReason, budget, pauseDetail = '') {
    const totalBlocked = pauseReason === 'cost_total' && !!(budget && budget.blocked);
    btn.disabled = totalBlocked;
    if (totalBlocked) {
      btn.title = `Total budget reached: blocked until ${fmtResetAt(budget.windowEndMs)} or a higher total limit`;
    } else if (pauseReason === 'error' || pauseReason === 'recoverable') {
      btn.title = pauseNoteOf(pauseDetail) ? `Paused: ${pauseDetailLine(pauseDetail)}`
        : pauseReason === 'recoverable'
        ? `Paused on a recoverable error${pauseDetail ? `: ${pauseDetail}` : ''}. Resume once it clears`
        : `Paused after an error${pauseDetail ? `: ${pauseDetail}` : ''}. Fix the cause, then resume`;
    } else {
      btn.title = '';
    }
  }

  function refreshHistResumeGating() {
    const roots = [el.histDetail].filter(Boolean).flatMap((h) => [...h.querySelectorAll('.hd')]);
    for (const root of roots) {
      const btn = root.querySelector('.hd-resume');
      if (!btn || btn.hidden) continue;
      if (btn.dataset.resumeState === 'busy') continue;
      const live = deps.histDetailState && deps.histDetailState.screen === root ? hdLiveRun(deps.histDetailState.record) : null;
      gateHdResume(btn, hdResumeReason(root, live));
    }
  }

  async function histCostOverride(projectDir, id, record, btn) {
    const ok = await confirmModal({ ...deps.COST_OVERRIDE_CONFIRM });
    if (!ok) return;
    await resumePipeline({ ...(record || {}), id }, projectDir, btn, { ignoreCostCap: true });
  }

  function hdPipelineRun(record) {
    return record && record.id ? latestPipelineRun(record.id, { currentBoot: true }) : null;
  }

  function hdLiveRun(record) {
    const r = hdPipelineRun(record);
    return r && !RD_TERMINAL.includes(r.status) ? r : null;
  }

  function gateHdResume(btn, { reason, detail }) {
    applyHistResumeGate(btn, reason, deps.budgetState.budget, detail);
    if (btn.dataset.resumeState === 'error' && btn.dataset.resumeError && !btn.disabled) {
      btn.title = btn.dataset.resumeError;
    }
  }

  function hdRunEngine(record, data) {
    const live = hdLiveRun(record);
    return (live && live.runEngine) || data?.state?.runEngine || 'claude';
  }

  const hdModelRun = (record, data) => {
    const r = hdPipelineRun(record);
    return withPrWatch(r ? rdModelRun(r) : histRun(record, data && data.state), record && record.id ? { id: record.id, projectKey: record.projectKey } : null);
  };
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
        ...(resumable ? { resume: resumeBtn } : {}),
        ...(live && String(live.status || '') === 'running' ? { pause } : {}),
        stop,
      },
      pool: [resumeBtn, pause, stop],
      skip: [...MENU_ACTIONS, ...HEAD_ACTIONS, ...(resumable || pausing ? [] : ['resume'])],
      disable: { 'ask-changes': "Ask for changes from the run's chat", ...(pausing && !resumable ? { resume: 'Pausing…' } : {}) },
      onAction: (id, b) => runAction({ runId: live ? live.runId : null, pipelineId: record.id, title: record.title, status: mr.status,
        ...(mr.resumable === false ? { resumable: false } : {}), projectKey: record.projectKey || '', workspaceId: record.workspaceId || null }, id, b, m),
    });
    if (split && resumeBtn) split.hidden = resumeBtn.hidden;
  }

  async function resumePipeline(p, projectDir, btn, opts = {}) {
    const { navigate = true } = opts;
    const labelEl = btnLabelEl(btn);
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
        if (out.value?.focusBack && btn.isConnected) btn.focus({ preventScroll: true });
        if (out.value?.finishedAs) {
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
      const prior = [...deps.runs.values()].find(
        (x) => x.runId !== data.runId && x.pipelineId === p.id && !x.logsLazy && Array.isArray(x.logLines) && x.logLines.length
      );
      await seedResumedLog(data.runId, prior ? prior.logLines : null, prior ? null : historyRunUrl(p.id, p, '/log'));
      const nr = deps.runs.get(data.runId);
      if (nr) {
        const feat = (prior && prior.branchFeature)
          || (p.branch && typeof p.branch === 'object' ? p.branch.feature : null)
          || (typeof p.branch === 'string' ? p.branch : null);
        if (feat) nr.branchFeature = feat;
      }
      if (prior) { deps.alerts.onResolved(alertRun(prior)); deps.runs.delete(prior.runId); }
      showResumePending(p.id, false);
      hideViewer();
      updateNavCounts();
      landOnResumedRun(data.runId, { navigate });
      renderRunningView();
    } catch (err) {
      showResumePending(p.id, false);
      btn.dataset.resumeState = 'error';
      btn.dataset.resumeError = `${err.title ? `${err.title}.` : 'Could not resume:'} ${err.message}`;
      btn.disabled = false;
      labelEl.textContent = label;
      btn.title = btn.dataset.resumeError;
      notify({ tone: 'err', title: err.title || 'Could not resume the run', detail: err.message, key: `resume-${p.id}`,
        action: { label: 'Retry', run: () => resumePipeline(p, projectDir, btn, sent) } });
    }
  }
  async function archiveRunFlow({ btn, rec: r, run, screen, onGone, told = null }) {
    if (!btn || btn.disabled || !r) return;
    btn.dataset.archiveState = 'busy'; btn.disabled = true;
    const st = run || r;
    const row = (deps.historyCache.historyAll || []).find((p) => p && p.id === r.id);
    const lost = told ? told.lost : hasUnappliedCopy(row, st) ? ['unapplied'] : [];
    const yes = [...(told?.yes || []), ...lost];
    const parked = String(st.status || '').toLowerCase() === 'interrupted' && st.resumable !== false;
    const chainNote = (lost.length ? `\n\n${told ? told.said : (isNoProjectRun(r) ? ONLY_COPY_LOST : UNAPPLIED_COPY_LOST)}` : '')
      + await afterDependentsNote(`pipelineId=${encodeURIComponent(r.id)}`)
      + (parked ? "\n\nIt is interrupted and can't be resumed afterwards." : '');
    delete btn.dataset.archiveState; btn.disabled = false;
    const ok = await confirmModal({
      title: 'Archive this run?',
      message: isNoProjectRun(r)
        ? `${r.title || r.id}\n\nIt moves out of Runs. The files it made and its run artifacts (logs, results) are removed.${chainNote}`
        : `${r.title || r.id}\n\nIt moves out of Runs. The local branch, worktree, and run artifacts (logs, results, diff) are removed. The remote branch and any open PR stay untouched.${chainNote}`,
      confirmLabel: 'Archive',
      danger: true,
      ...(lost.length || parked ? { focus: 'cancel' } : {}),
    });
    if (!ok) return;
    const label = btnLabelEl(btn);
    btn.dataset.archiveState = 'busy';
    btn.disabled = true;
    label.textContent = 'Archiving…';
    try {
      const qs = runScopeQuery(r);
      const { warnings = [] } = await jsonFetch('DELETE', `/api/runs/${encodeURIComponent(r.id)}?${qs}${yes.map((kind) => `&${kind}=1`).join('')}`);
      dropHistoryRun(r);
      deps.toolPanel?.closeScope({ type: 'run', id: r.id });
      if (deps.historyCache.historyArchived) paintRunsList();
      const m = readLastRun();
      if (m && m.pipelineId === r.id && (!m.projectKey || m.projectKey === r.projectKey)) forgetLastRun();
      paintHistory();
      onGone();
      notify({ tone: warnings.length ? 'warn' : 'ok', title: 'Run archived', detail: leftBehindText([{ title: r.title || r.id, warnings }]) });
    } catch (err) {
      delete btn.dataset.archiveState;
      btn.disabled = false;
      label.textContent = 'Archive';
      const more = (err.data?.lost || []).filter((kind) => !yes.includes(kind));
      if (more.length && btn.isConnected && !dialogOpen()) return archiveRunFlow({ btn, rec: r, run, screen, onGone, told: { lost: more, said: err.message, yes } });
      notify({ tone: 'err', title: failedTitle(err, 'Could not archive the run', 'The run may not have been archived'), detail: err.message, key: `archive-${r.id}`,
        action: btn.isConnected ? { label: 'Retry', run: () => btn.isConnected && btn.click() } : null });
    }
  }

  function setupHdActions(screen, record, data) {
    const st = data.state;
    const held = paintHdBanners(screen, record, data);

    const resumeBtn = screen.querySelector('.hd-resume');
    resumeBtn.addEventListener('click', () => {
      const r = hdCurrentRecord(record);
      resumePipeline(r, r.projectDir || null, resumeBtn);
    });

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
        const r = hdCurrentRecord(record);
        scheduleResumeAt({ pipelineId: r.id, title: r.title, projectDir: r.projectDir || null, workspaceId: r.workspaceId || null,
          runEngine: hdRunEngine(r, data), pause: hdPauseOf(hdLiveRun(r), screen, data, r) }, resumeAtItem);
      });
      resumeMenu.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); closeResumeMenu(); resumeMore.focus(); }
      });
    }

    const pauseBtn = screen.querySelector('.hd-pause');
    pauseBtn.addEventListener('click', async () => {
      if (pauseBtn.disabled) return;
      const live = hdLiveRun(hdCurrentRecord(record));
      if (!live) return;
      const failed = await pauseRun(live.runId, pauseBtn);
      const errEl = screen.querySelector('.hd-error');
      if (failed && errEl) { errEl.hidden = false; errEl.textContent = `${failedTitle(failed, 'Could not pause', 'The run may not have been paused')}: ${failed}`; }
      else if (errEl && /^(Could not pause|The run may not have been paused): /.test(errEl.textContent)) { errEl.hidden = true; errEl.textContent = ''; }
    });
    screen.querySelector('.hd-stop').addEventListener('click', () => {
      const rec = hdCurrentRecord(record);
      const live = hdLiveRun(rec);
      if (live) { openStopModal({ runId: live.runId }); return; }
      const st = deps.histDetailState && deps.histDetailState.data ? deps.histDetailState.data.state : null;
      if (!st || String((rec && rec.status) || st.status || '').toLowerCase() !== 'paused') return;
      openStopModal({
        pipelineId: rec.id, title: st.title || rec.title || rec.id,
        branch: (st.branch && st.branch.feature) || '',
        onStopped: () => {
          const row = (deps.historyCache.historyAll || []).find((p) => p && p.id === rec.id && p.projectKey === rec.projectKey);
          if (row) { row.status = 'stopped'; historyRowsEdited(); paintHistory(); }
          else reloadHistDetail();
        },
      });
    });
    paintHdLive(screen, record, data);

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

    if (archived && restoreBtn) {
      restoreBtn.hidden = false;
      restoreBtn.addEventListener('click', async () => {
        if (restoreBtn.disabled) return;
        const r = hdCurrentRecord(record);
        const gone = deletedBranches(st.target === 'workspace' ? Object.values(st.branches || {}) : [st.branch])
          .map((b) => `\n\nThe local branch ${b.name} was at ${b.tip}.`).join('');
        const ok = await confirmModal({
          title: 'Restore this run?',
          message: isNoProjectRun(r)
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
          dropArchivedRun(r);
          loadHistoryView({ force: true });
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
    if (isDeletableEntry({ ...record, status: st.status })) {
      reportBtn.hidden = false;
      reportBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openReportModal(hdCurrentRecord(record).id);
      });
    }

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
