import { ENDED_SET } from '../../../src/shared/run-status.mjs';
import { HEAD_ACTIONS, MENU_ACTIONS } from '../../../src/shared/run-model.mjs';
import { fmtDuration } from '../../../src/shared/format.mjs';
import { SYNC_EXECUTION_ID } from '../../../src/shared/graph/constants.mjs';
import { runCostKnown } from '../../../src/shared/engine-switch.mjs';
import { RUN_SWITCH_OPTIONS, RUN_SWITCH_TIP } from '../../../src/shared/away-mode/labels.mjs';
import { runCostBreakdown } from '../../../src/shared/cost/breakdown.mjs';
import { isPaused, RD_TERMINAL, isGraphRun, isPipelineRun } from '../runs/step-model.mjs';
import { execEnvLabel, execEnvTitleWithArticle } from '../exec-envs.mjs';
import { paintSandboxCell, runExecEnvSeg, execEnvSegNode } from '../run-sandbox-note.mjs';
import { hdSetArchiveGate, pauseNeedsModelMenu, SCHEDULE_REFUSED_PAUSE } from '../history/saved-actions.mjs';
import { hdCheckoutFor, memberNamesOf, recoveryLinkOf } from '../history/retained-work.mjs';
import { syncActions, pauseResumeOwn } from '../run-status-card.mjs';
import { workModeOf, isGitRun, isNoProjectRun } from '../run-kind.mjs';
import { changesCounts, applyBarModel } from '../folder-changes.mjs';
import { hasOwnBranch, worktreeNoticeModel, retainedCommands, recoveryPatchKind } from '../worktree-notice.mjs';
import { whenLabel } from '../runs-list.mjs';
import { pageModel, syncFacts } from '../run-page-head.mjs';
import { gitOn } from '../git-gate.mjs';
import { projectName, workspaceIdOf, estTitle } from '../page-util.mjs';
import { nowRows, preflightOpen } from '../run-glance.mjs';
import { freeRequestsSuffix } from '../openrouter-free-view.mjs';
import { fmtResetAt } from '../stats-view.mjs';
import { syncStageLabel, syncStageTitle } from '../branch-sync.mjs';
import { loadRunPrAuto, knownPrAuto } from '../pr-auto-view.mjs';
import { keepVisible } from '../ui-level.mjs';
import { runAfterTitle } from '../history/detail-head.mjs';
import { costTriggerFocused, paintCostBreakdown, runCostText } from '../history/cost-popover.mjs';
import { bridgeRequestsSuffix } from '../runs/run-events.mjs';
import { paintRunPlace, paintPageHead, stateLineChips, paintRunKindChip } from './page-parts.mjs';
import { rdRetainedFor, rdGlanceRun, rdElapsedMs } from './live-glance.mjs';
import { paintAutoBadge } from './run-graph.mjs';

export function answerLabelOf(root) {
  const own = root && root.querySelector('.qpanel:not(.hidden) .plan-actions:not([hidden]) .btn-primary');
  return own ? own.textContent : '';
}

function rdDot() {
  const s = document.createElement('span');
  s.className = 'rd-dot';
  s.textContent = '·';
  return s;
}

export function createLiveHeader({ deps }) {
  const {
    inRunsView, runs, refreshHistResumeGating, groupHomeOf, rdPageModel, paintGroupLine, paintRunSavePreset, paintRerunCarrier, rdHistoryRecord,
    runAction, shipIt, historyKeyForRun, rdGoDetails, paintRunTagLine, headFactsOf, paintRunHead, headHandlers, rovNeedFacts, rovNeedHandlers,
    tryFactsOf, rdFolderChanges, discardRetainedWorktree, applyRetainedFlow, paintActionsRowValue, paintRdLimitItem, paintResumeEngineItems,
    focusLogExecution, runDecorFor, statusPill, runStepLabel, personShown, personChip, paintRdAwayPill,
  } = deps;

  function repaintCostBanners() {
    for (const r of runs.values()) {
      if (isPaused(r) && typeof r.pauseReason === 'string' && r.pauseReason.startsWith('cost_')) {
        const screen = deps.runDetailState.screen;
        if (screen && deps.runDetailState.runId === r.runId) { paintRdBanners(screen, r); paintRdHeader(screen, r); }
      }
    }
    if (inRunsView()) refreshHistResumeGating();
  }

  function paintRdStatus(screen, r, m = rdPageModel(r)) {
    paintSandboxCell(screen.querySelector('.rd-glance .rd-kv [data-fact="sandbox"]'),
      runExecEnvSeg(r, { label: execEnvLabel, titleWithArticle: execEnvTitleWithArticle }));
    paintRdHead(screen, r, m);
    const home = groupHomeOf(r.pipelineId || '');
    paintGroupLine(screen.querySelector('.rd-kv .rd-group-line'), r.pipelineId || '', r.title || '', home);
    paintRunPlace(screen, home);
    paintRdActions(screen, r, m);
    return m;
  }

  function paintRdMenuCarriers(screen, r) {
    const finished = ENDED_SET.has(String(r.status || ''));
    const rec = r.pipelineId ? rdHistoryRecord(r) : null;
    const report = screen.querySelector('.rd-report');
    if (report) report.hidden = !(finished && r.pipelineId);
    const archive = screen.querySelector('.rd-archive');
    if (archive) {
      archive.hidden = !((finished || String(r.status || '') === 'interrupted') && r.pipelineId && !(rec && rec.archivedAt));
      const kept = !(r._retainedDiscarded || r._retainedApplied) && !!((rec && rec.retainedWork) || rdRetainedFor(r));
      hdSetArchiveGate(archive, kept, hdCheckoutFor(rec));
    }
    const preset = screen.querySelector('.rd-save-preset');
    if (preset) void paintRunSavePreset(preset, r.pipelineId ? { ...(rec || {}), id: r.pipelineId } : null,
      () => screen.isConnected && runs.get(r.runId) === r);
    paintRerunCarrier(screen.querySelector('.rd-rerun'), { id: r.pipelineId, title: r.title, status: r.status, live: !finished });
  }

  function paintRdActions(screen, r, m = rdPageModel(r)) {
    const bar = screen.querySelector('.rd-bar-end');
    const slot = bar && bar.querySelector('.rd-actions');
    if (!slot) return;
    const pause = bar.querySelector('.rd-pause');
    const stop = bar.querySelector('.rd-stop');
    const split = bar.querySelector('.rd-resume-split');
    const st = String(r.status || '');
    syncActions(slot, m, {
      own: { ...pauseResumeOwn(pause, st), stop },
      pool: [pause, stop],
      skip: [...MENU_ACTIONS, ...HEAD_ACTIONS, 'answer'],
      disable: { 'ask-changes': "Ask for changes from the run's chat", ...(st === 'pausing' ? { resume: 'Pausing…' } : {}) },
      onAction: (id, b) => runAction({ runId: r.runId, pipelineId: r.pipelineId, title: r.title, status: st, workspaceId: r.workspaceId || null }, id, b, m),
    });
    if (split) split.hidden = !!pause && pause.hidden;
  }

  function paintRdHead(screen, r, m = rdPageModel(r)) {
    const terminal = RD_TERMINAL.includes(r.status);
    const rec = terminal && r.pipelineId ? rdHistoryRecord(r) : null;
    const kept = screen._headKept || null;
    const mode = workModeOf(r);
    const changes = terminal && mode === 'folder' && r.kind !== 'workspace-run' ? (rdFolderChanges(r) || { state: 'pending' }) : null;
    const bar = changes ? applyBarModel({ status: r.status, changes }) : null;
    const repaint = () => { if (screen.isConnected) paintRdHead(screen, r); };
    const f = headFactsOf(screen, rec, {
      m: pageModel(m), mode, gitChrome: gitOn() && isGitRun(r), kept, repaint,
      liveSource: r.branchSource || (r.branch && typeof r.branch === 'object' && r.branch.source) || '',
      liveBranch: (r.branch && typeof r.branch === 'object' && !r.branch.branchDeleted && r.branch.feature) || (r.branch && r.branch.branchDeleted ? '' : r.branchFeature) || '',
      pipelineId: r.pipelineId || '',
      run: terminal ? rdGlanceRun(r) : r,
      lineFacts: [isNoProjectRun(r) ? '' : projectName(r.projectDir), r.startedAt ? `started ${whenLabel(r.startedAt)}` : ''],
      folder: bar ? { state: bar.state, total: changesCounts(changes).total, dir: r.projectDir || '' } : null,
      canTry: hasOwnBranch(rec) && terminal && !kept && !!r.pipelineId,
      tryIt: terminal && r.pipelineId ? tryFactsOf(rec) : null,
      branchGone: !!(r.branch && typeof r.branch === 'object' && r.branch.branchDeleted),
    });
    const h = headHandlers(screen, () => rdNoticeCarrier(r), { kept, ctaCls: 'rd-create-pr', folderTotal: f.folder ? f.folder.total : 0, onActions: () => rdGoDetails('actions'), onCreate: () => {
      const key = historyKeyForRun(r);
      shipIt.pendingShipIt = { id: r.pipelineId, projectKey: key };
      location.hash = `history/${key}/${r.pipelineId}`;
    } });
    h.needFacts = (ff) => rovNeedFacts(screen, ff, { run: runs.get(r.runId) || r });
    h.needHandlers = (ff) => rovNeedHandlers(screen, ff, h);
    paintRunHead(screen, f, h);
    paintRunTagLine(screen, { pipelineId: r.pipelineId || '', projectDir: r.projectDir, workspace: !!r.workspaceId,
      get: () => runs.get(r.runId) || r, patch: (p) => Object.assign(runs.get(r.runId) || r, p) });
  }

  function paintRdBanners(screen, r, m) {
    paintRdWorktreeNotice(screen, r, m);
  }

  function rdNoticeCarrier(r) {
    const rec = rdHistoryRecord(r);
    if (rec) return rec;
    const ws = workspaceIdOf(r);
    return { id: r.pipelineId || '', projectDir: r.projectDir || '', projectKey: ws ? `workspaces/${ws}` : (r.projectKey || null),
      ...(ws ? { target: 'workspace' } : {}), retainedWork: rdRetainedFor(r) };
  }

  function paintRdWorktreeNotice(screen, r, m) {
    const rec = r.pipelineId ? rdHistoryRecord(r) : null;
    const cleared = r._retainedDiscarded || r._retainedApplied;
    const retained = cleared ? null : ((rec && rec.retainedWork) || rdRetainedFor(r));
    const checkout = RD_TERMINAL.includes(r.status) ? hdCheckoutFor(rec) : null;
    const model = worktreeNoticeModel({
      retained, checkout: null, provisional: !r.pipelineId,
      workspace: !!(r.workspaceId || (rec && rec.target === 'workspace')), names: memberNamesOf(rec),
      recoveryPatch: recoveryPatchKind(r.artifacts),
    });
    const repaint = () => {
      const open = deps.runDetailState.screen;
      if (open && deps.runDetailState.runId === r.runId) paintRdBanners(open, r);
    };
    screen._headKept = model && model.kind === 'retained' ? { provisional: !!model.provisional, notWritten: model.members.every((m) => m.code === 'not_written'),
      recovery: r.pipelineId ? recoveryLinkOf(rdNoticeCarrier(r), model) : null, commands: retainedCommands(model),
      onApply: (btn) => applyRetainedFlow(btn, rdNoticeCarrier(r), model, () => { r._retainedApplied = true; repaint(); }),
      onDiscard: (btn) => discardRetainedWorktree(btn, rdNoticeCarrier(r), () => { r._retainedDiscarded = true; repaint(); }) } : null;
    paintRdHead(screen, r, m);
    const canTry = hasOwnBranch(rec) && RD_TERMINAL.includes(r.status) && !retained && !!r.pipelineId;
    paintActionsRowValue(screen, checkout, canTry, () => rdNoticeCarrier(r));
  }

  function paintRdHeader(screen, r, m) {
    screen.querySelector('.rd-title').textContent = r.title || r.runId;
    screen.querySelector('.rd-bar-title').textContent = r.title || r.runId;
    paintPageHead(screen.querySelector('.rd-glance'), r.title || r.runId);
    paintAutoBadge(screen.querySelector('.rd-row1 .auto-badge'), r.stepper);

    const { family, text } = statusPill(r);
    const pill = screen.querySelector('.rd-status');
    const terminal = RD_TERMINAL.includes(r.status);
    const parked = terminal || isPaused(r) || r.status === 'pausing' || r.status === 'interrupted';
    pill.className = `rd-status pill-run ${family}` + (parked ? ' parked' : '');
    pill.querySelector('.rd-status-word').textContent = text;

    const chips = stateLineChips(screen);
    chips?.querySelector(':scope > .person-chip')?.remove();
    const starter = personShown(r.startedBy);
    if (starter && chips) chips.prepend(personChip(starter));
    const rdPrAuto = JSON.stringify(knownPrAuto(r.pipelineId));
    void loadRunPrAuto(r.pipelineId, r.status).then((a) => {
      if (a !== undefined && JSON.stringify(a) !== rdPrAuto && screen.isConnected && runs.get(r.runId) === r) paintRdHead(screen, r);
    });
    paintRunKindChip(chips, workModeOf(r));
    syncFacts(screen.querySelector('.rd-glance .rd-kv'));

    const meta = screen.querySelector('.rd-meta');
    const costFocus = costTriggerFocused(meta);
    const step = runStepLabel(r);
    const prog = isGraphRun(r) ? runDecorFor(r).stageProgress : null;
    const stepText = isGraphRun(r) && step
      ? (RD_TERMINAL.includes(r.status) || isPaused(r) ? '' : (prog && prog.text ? prog.text : (nowRows(r).map((x) => x.label).join(' · ') || (preflightOpen(r) ? 'Preflight' : '') || step.name || '')))
      : (step && step.name ? `step ${step.n}/${step.m} · ${step.name}` : '');
    const segs = [
      ['rd-project', isNoProjectRun(r) ? '' : projectName(r.projectDir), false],
      ['rd-clock', r.startedAt ? `started ${whenLabel(r.startedAt)}` : '', false],
      ['rd-dur run-time', fmtDuration(rdElapsedMs(r)), true],
      ['rd-cost', runCostText(r, r.totalCostUsd).text + (freeRequestsSuffix(r.steps) || bridgeRequestsSuffix(r.steps)), true],
      ['rd-step', stepText, false],
    ];
    const execSeg = runExecEnvSeg(r, { label: execEnvLabel, titleWithArticle: execEnvTitleWithArticle });
    if (execSeg) segs.push(execSeg);
    // Why: A button rebuilt between press and release loses the click; every frame repaints this header.
    const metaSig = JSON.stringify([r.runId, r.totalCostUsd || 0,
      segs.map(([cls, txt]) => (cls.includes('run-time') ? [cls, !!txt] : [cls, txt]))]);
    const rebuild = meta.dataset.sig !== metaSig;
    if (rebuild) {
      meta.dataset.sig = metaSig;
      meta.innerHTML = '';
    } else {
      const dur = meta.querySelector('.run-time');
      const durText = segs.find(([cls]) => cls.includes('run-time'))[1];
      if (dur && dur.textContent !== durText) dur.textContent = durText;
    }
    if (rebuild) segs.forEach(([cls, txt, strong]) => {
      if (!txt) return;
      if (meta.childNodes.length) meta.appendChild(rdDot());
      const seg = cls.startsWith('rd-exec-env') ? execEnvSegNode(document, execSeg) : document.createElement('span');
      seg.className = cls + (strong ? ' strong' : '');
      seg.textContent = txt;
      if (cls === 'rd-cost' && freeRequestsSuffix(r.steps)) seg.title = estTitle(r.totalCostUsd || 0) + ' Free requests: calls this run made to OpenRouter :free models (every call, tool-loop continuations too), out of the day\'s free allowance.';
      else if (cls === 'rd-cost') seg.title = estTitle(r.totalCostUsd || 0) + (bridgeRequestsSuffix(r.steps) ? ' Requests: calls this run initiated through the model bridge (Copilot bills premium requests, not tokens); tool-loop continuations are not counted.' : '');
      if (cls === 'rd-cost' && runCostKnown(r.runEngine, r.runEngines) !== 'all') seg.title = runCostText(r, r.totalCostUsd).title;
      meta.appendChild(seg);
    });
    paintCostBreakdown(screen.querySelector('.rd-header'), meta.querySelector('.rd-cost'), runCostBreakdown(r.steps, r.totalCostUsd), costFocus,
      { agentsUnknown: runCostKnown(r.runEngine, r.runEngines) !== 'all' });

    if (gitOn() && isGitRun(r)) {
    const br = r.branch && typeof r.branch === 'object' ? r.branch : {};
    const feature = br.feature || r.branchFeature || '';
    const source = br.source || '';
    const base = screen.querySelector('.rd-base');
    base.textContent = source ? `${source}${br.baseSha ? ` @ ${String(br.baseSha).slice(0, 7)}` : ''} ${br.sameAsSource && br.mergeBack?.merged !== false ? '←' : '→'}` : '';
    base.title = br.baseSha ? `Started from ${br.baseSha}${br.startRef ? ' (the remote tip; the local branch was left untouched)' : ''}` : '';
    base.hidden = !source;
    const syncBtn = screen.querySelector('.rd-sync');
    if (syncBtn) {
      const hasStage = Array.isArray(r.steps) && r.steps.some((s) => s && s.executionId === SYNC_EXECUTION_ID);
      syncBtn.hidden = !hasStage;
      syncBtn.textContent = hasStage ? syncStageLabel(br.sync) : '';
      syncBtn.title = syncStageTitle(hasStage ? br.sync : null, source);
      syncBtn.setAttribute('aria-label', syncBtn.title);
      syncBtn.onclick = hasStage ? () => focusLogExecution({ run: r }, SYNC_EXECUTION_ID, 'sync') : null;
    }
    const copyBtn = screen.querySelector('.rd-branch-copy');
    copyBtn.hidden = !feature;
    if (feature) screen.querySelector('.rd-branch-name').textContent = feature;
    } else { for (const sel of ['.rd-base', '.rd-branch-copy', '.rd-sync']) { const n = screen.querySelector(sel); if (n) n.hidden = true; } }

    const paused = isPaused(r);
    const pauseBtn = screen.querySelector('.rd-pause');
    const stopBtn = screen.querySelector('.rd-stop');
    const STOP_INTERRUPTED = 'An interrupted run cannot be stopped';
    if (r.status === 'interrupted') { stopBtn.disabled = true; stopBtn.title = STOP_INTERRUPTED; }
    else if (stopBtn.title === STOP_INTERRUPTED) { stopBtn.disabled = false; stopBtn.title = ''; }
    const barMore = screen.querySelector('.rd-bar-more');
    if (barMore) barMore.hidden = false;
    paintRdMenuCarriers(screen, r);
    const afterBtn = screen.querySelector('.rd-after');
    if (afterBtn) {
      afterBtn.hidden = !r.pipelineId || !isPipelineRun(r) || isNoProjectRun(r);
      const afterTitle = runAfterTitle(r.status);
      afterBtn.title = afterTitle;
      afterBtn.setAttribute('aria-label', afterTitle);
    }
    const nextAction = paused ? 'resume' : 'pause';
    const actionChanged = pauseBtn.dataset.action !== nextAction;
    pauseBtn.dataset.action = nextAction;

    const lbl = pauseBtn.querySelector('.rd-btn-label');
    const busy = !lbl;
    if (lbl) lbl.textContent = paused ? 'Resume' : 'Pause';
    const totalBlocked = paused && r.pauseReason === 'cost_total' && deps.budgetState.budget?.blocked;
    const gated = pauseBtn.dataset.gated === '1';
    if (!busy && (actionChanged || !pauseBtn.disabled || gated || pauseBtn.dataset.awaitStatus)) {
      pauseBtn.disabled = !!totalBlocked || r.status === 'pausing';
      if (r.status !== 'pausing') delete pauseBtn.dataset.awaitStatus;
    }
    pauseBtn.dataset.gated = totalBlocked ? '1' : '';
    pauseBtn.title = totalBlocked
      ? `Total budget reached: blocked until ${fmtResetAt(deps.budgetState.budget.windowEndMs)} or a higher total limit`
      : (paused ? 'Resume: restart this paused pipeline where it left off'
                : 'Pause: gracefully stop the session so it can be resumed');
    const resumeMore = screen.querySelector('.rd-resume-more');
    const resumeAt = screen.querySelector('.rd-resume-at');
    pauseBtn.classList.toggle('btn-primary', paused);
    resumeMore?.classList.toggle('btn-primary', paused);
    if (resumeMore) {
      resumeMore.hidden = terminal || !paused || !r.pipelineId;
      keepVisible(resumeMore, !resumeMore.hidden && pauseNeedsModelMenu({ reason: r.pauseReason, limitScope: r.limitScope }));
      if (resumeMore.hidden) {
        const menu = screen.querySelector('.rd-resume-menu');
        if (menu) menu.hidden = true;
        resumeMore.setAttribute('aria-expanded', 'false');
      }
    }
    if (resumeAt) {
      const refused = typeof r.pauseReason === 'string' && SCHEDULE_REFUSED_PAUSE.has(r.pauseReason);
      resumeAt.disabled = refused;
      resumeAt.title = refused ? 'This run paused on a cost cap. Continuing past it is a live decision and cannot be scheduled.' : '';
    }
    paintResumeEngineItems(screen.querySelector('.rd-resume-menu'), r.runEngine, { reason: r.pauseReason, limitEngine: r.limitEngine,
      modelConfirm: r.modelConfirm, limitScope: r.limitScope, limitModel: r.limitModel, mixed: Array.isArray(r.runEngines) });
    paintRdLimitItem(screen, r);

    const ns = screen.querySelector('.rd-night');
    if (ns) {
      ns.closest('.rd-night-wrap').hidden = terminal;
      if (!ns.options.length) {
        for (const o of RUN_SWITCH_OPTIONS) {
          const opt = document.createElement('option');
          opt.value = o.value; opt.textContent = o.label; opt.title = o.tip;
          ns.append(opt);
        }
        ns.closest('.rd-night-wrap').title = RUN_SWITCH_TIP;
      }
      if (document.activeElement !== ns && !ns.disabled) ns.value = (r.night && r.night.override) || 'auto';
      paintRdAwayPill(screen, r);
    }
    paintRdActions(screen, r, m);
  }

  return { repaintCostBanners, paintRdStatus, paintRdMenuCarriers, paintRdActions, paintRdHead, paintRdBanners, rdNoticeCarrier, paintRdHeader };
}
