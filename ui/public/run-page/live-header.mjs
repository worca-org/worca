// ui/public/run-page/live-header.mjs — the head bar of a live run and the notices under it: status, buttons, more menu, cost, the kept
// worktree.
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

/** Run 4 (D2): the bar's Answer names the waiting card's own primary ("Approve 2 runs", "Approve and build"). Read from
 *  the card, so it follows the person's merges and removals; '' (→ "Answer") for a Clarify, gate or form ask. */
export function answerLabelOf(root) {
  const own = root && root.querySelector('.qpanel:not(.hidden) .plan-actions:not([hidden]) .btn-primary');
  return own ? own.textContent : '';
}

// A bold-mono '·' separator, the twin of hdDot().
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

  // Repaint the open cost-paused run against the current budget snapshot. Iterates
  // ALL runs, not liveRuns(): a paused run is _finished and excluded there.
  function repaintCostBanners() {
    for (const r of runs.values()) {
      if (isPaused(r) && typeof r.pauseReason === 'string' && r.pauseReason.startsWith('cost_')) {
        // A budget refresh is a fetch, not a ws frame, so nothing else repaints the
        // detail; without this the open screen keeps yesterday's figures — and its
        // Resume (the header) keeps a total-budget block that has since lifted.
        const screen = deps.runDetailState.screen;
        if (screen && deps.runDetailState.runId === r.runId) { paintRdBanners(screen, r); paintRdHeader(screen, r); }
      }
    }
    if (inRunsView()) refreshHistResumeGating();
  }

  /** `r` is the live run from `runs` (never paintRdGlance's rdGlanceRun display copy), so the memo and the PR lookup
   *  key on the real run. Returns the model, which paintRdGlance's is-link toggle reads. */
  function paintRdStatus(screen, r, m = rdPageModel(r)) {
    // Where its agents run: the Details strip's Sandbox cell (run page restyle C9).
    paintSandboxCell(screen.querySelector('.rd-glance .rd-kv [data-fact="sandbox"]'),
      runExecEnvSeg(r, { label: execEnvLabel, titleWithArticle: execEnvTitleWithArticle }));
    paintRdHead(screen, r, m);                                 // slice 3: the card head (status line, head buttons, route)
    const home = groupHomeOf(r.pipelineId || '');
    paintGroupLine(screen.querySelector('.rd-kv .rd-group-line'), r.pipelineId || '', r.title || '', home);
    paintRunPlace(screen, home);
    paintRdActions(screen, r, m);
    return m;
  }

  /** Slice 2: offer and gate the live ⋯'s Report this run, Archive and Save as preset. A finished run only (a live one
   *  can be neither archived nor reported), and Archive for an interrupted run. Archive does not wait for the History row (rdArchiveRecord); the gate reads
   *  what the Actions row reads (paintRdResult): a local copy, or kept work. */
  function paintRdMenuCarriers(screen, r) {
    const finished = ENDED_SET.has(String(r.status || ''));
    const rec = r.pipelineId ? rdHistoryRecord(r) : null;
    const report = screen.querySelector('.rd-report');
    if (report) report.hidden = !(finished && r.pipelineId);
    const archive = screen.querySelector('.rd-archive');
    if (archive) {
      // An interrupted run always archives too (the run model's ['resume', 'archive'] / ['archive']).
      archive.hidden = !((finished || String(r.status || '') === 'interrupted') && r.pipelineId && !(rec && rec.archivedAt));
      const kept = !(r._retainedDiscarded || r._retainedApplied) && !!((rec && rec.retainedWork) || rdRetainedFor(r));
      hdSetArchiveGate(archive, kept, hdCheckoutFor(rec));
    }
    const preset = screen.querySelector('.rd-save-preset');
    if (preset) void paintRunSavePreset(preset, r.pipelineId ? { ...(rec || {}), id: r.pipelineId } : null,
      () => screen.isConnected && runs.get(r.runId) === r);
    paintRerunCarrier(screen.querySelector('.rd-rerun'), { id: r.pipelineId, title: r.title, status: r.status, live: !finished });
  }

  /** D4 on the run page: the model decides which bar buttons show. Called last by every painter that used to write
   *  their `hidden` (paintRdStatus, and the ends of paintRdHeader, paintRdTerminal and paintRdPrCta). */
  function paintRdActions(screen, r, m = rdPageModel(r)) {
    const bar = screen.querySelector('.rd-bar-end');
    const slot = bar && bar.querySelector('.rd-actions');
    if (!slot) return;
    const pause = bar.querySelector('.rd-pause');           // the one Pause / Resume button inside .rd-resume-split
    const stop = bar.querySelector('.rd-stop');
    const split = bar.querySelector('.rd-resume-split');
    const st = String(r.status || '');
    syncActions(slot, m, {
      // paintRdHeader has set .rd-pause's dataset.action and label (isPaused is only `paused`), so an interrupted,
      // pausing or stopped-resumable run, whose button still reads "Pause", gets a made "Resume" instead.
      own: { ...pauseResumeOwn(pause, st), stop },
      pool: [pause, stop],                                  // a "Pause" left from a run that has ended is hidden
      // Slice 2: Archive and Report live in the ⋯ (runMoreItems); slice 3: the head actions in the card head (run-head.mjs).
      // Run page restyle 09 (D23): the waiting question's card, above the tabs on every tab, holds the view's one primary,
      // so the bar has no Answer.
      skip: [...MENU_ACTIONS, ...HEAD_ACTIONS, 'answer'],
      // The model reads pausing as paused, but chatRunControls.resume does nothing while the run is still live.
      disable: { 'ask-changes': "Ask for changes from the run's chat", ...(st === 'pausing' ? { resume: 'Pausing…' } : {}) },
      onAction: (id, b) => runAction({ runId: r.runId, pipelineId: r.pipelineId, title: r.title, status: st, workspaceId: r.workspaceId || null }, id, b, m),
    });
    if (split) split.hidden = !!pause && pause.hidden;      // the split wrapper follows its button
  }

  /** Slice 3: the live page's card head (paintRunHead), from History's row once a finished run has one. Create PR hands
   *  over to History's ship-it modal (pendingShipIt), which owns the remotes picker and the push. */
  function paintRdHead(screen, r, m = rdPageModel(r)) {
    const terminal = RD_TERMINAL.includes(r.status);
    const rec = terminal && r.pipelineId ? rdHistoryRecord(r) : null;
    const kept = screen._headKept || null;
    const mode = workModeOf(r);
    const changes = terminal && mode === 'folder' && r.kind !== 'workspace-run' ? (rdFolderChanges(r) || { state: 'pending' }) : null;
    const bar = changes ? applyBarModel({ status: r.status, changes }) : null;   // P5: a workspace applies per member
    const repaint = () => { if (screen.isConnected) paintRdHead(screen, r); };
    const f = headFactsOf(screen, rec, {
      m: pageModel(m), mode, gitChrome: gitOn() && isGitRun(r), kept, repaint,
      // A live run has no History row yet: the state frame keeps its branch record and the sticky source (onState).
      liveSource: r.branchSource || (r.branch && typeof r.branch === 'object' && r.branch.source) || '',
      // 07-3 C14: a run that changed nothing keeps its feature name, but its branch was dropped at teardown.
      liveBranch: (r.branch && typeof r.branch === 'object' && !r.branch.branchDeleted && r.branch.feature) || (r.branch && r.branch.branchDeleted ? '' : r.branchFeature) || '',
      pipelineId: r.pipelineId || '',
      run: terminal ? rdGlanceRun(r) : r,                 // S15: an ended run seen only through hello reads its saved ledger
      // Run page restyle 09 (C4): the state line names the project and when the run started.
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
    // Run 07 (C3/C4): the row reads the run fresh (a later frame may have replaced the object this paint got).
    h.needFacts = (ff) => rovNeedFacts(screen, ff, { run: runs.get(r.runId) || r });
    h.needHandlers = (ff) => rovNeedHandlers(screen, ff, h);
    paintRunHead(screen, f, h);
    paintRunTagLine(screen, { pipelineId: r.pipelineId || '', projectDir: r.projectDir, workspace: !!r.workspaceId,
      get: () => runs.get(r.runId) || r, patch: (p) => Object.assign(runs.get(r.runId) || r, p) });
  }

  /** The live page's kept work and Actions row (paintRdWorktreeNotice, which paints the card head and with it the row
   *  that needs you). The banners it once drew are the row's cases (run 07, C5); it keeps its name and callers. */
  function paintRdBanners(screen, r, m) {
    paintRdWorktreeNotice(screen, r, m);
  }

  /** The scope the notice's routes need (runScopeQuery): History's row once it has one, else from the run. */
  function rdNoticeCarrier(r) {
    const rec = rdHistoryRecord(r);
    if (rec) return rec;
    const ws = workspaceIdOf(r);
    return { id: r.pipelineId || '', projectDir: r.projectDir || '', projectKey: ws ? `workspaces/${ws}` : (r.projectKey || null),
      ...(ws ? { target: 'workspace' } : {}), retainedWork: rdRetainedFor(r) };
  }

  // The run page's kept work (retained work, the card head's since slice 3) and the Actions row. Retained work comes from History's row when it
  // lists some (every member, existsSync-gated), else from the live run's branch.commitFailed (a run whose row has not
  // landed yet). A checkout comes from History's row only: a Check out is a DB write the run's own frames never carry, and
  // `pipelines-changed` reloads the rows on this view (rdRepaintOpenGlance then repaints here). The clears
  // live on the run, outside `branch`, because every later `state` frame replaces `r.branch` wholesale.
  function paintRdWorktreeNotice(screen, r, m) {
    const rec = r.pipelineId ? rdHistoryRecord(r) : null;
    const cleared = r._retainedDiscarded || r._retainedApplied;
    const retained = cleared ? null : ((rec && rec.retainedWork) || rdRetainedFor(r));
    const checkout = RD_TERMINAL.includes(r.status) ? hdCheckoutFor(rec) : null;
    const model = worktreeNoticeModel({
      retained, checkout: null, provisional: !r.pipelineId,   // a checkout lives in the Actions row and tab
      workspace: !!(r.workspaceId || (rec && rec.target === 'workspace')), names: memberNamesOf(rec),
      recoveryPatch: recoveryPatchKind(r.artifacts),
    });
    const repaint = () => {
      const open = deps.runDetailState.screen;
      if (open && deps.runDetailState.runId === r.runId) paintRdBanners(open, r);
    };
    // Slice 3 (D13): the card head carries Discard · Apply to branch, the route the patch and the commands.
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

    // Status pill: statusPill's family + word (spec §4.3 pins it as the source).
    const { family, text } = statusPill(r);
    const pill = screen.querySelector('.rd-status');
    // RD_TERMINAL, deliberately NOT isTerminalStatus: that predicate also matches
    // `interrupted`, `aborted`, `failed`, `complete` and `completed`, and
    // `isPaused(r)` is `r.status === 'paused'` ONLY — so `isTerminalStatus &&
    // !isPaused` would hide Pause/Stop on an interrupted run while rdStateCopy
    // calls it "Paused by you" and paintRdTerminal leaves it un-parked, un-settled
    // and link-less. One screen, two contradictory definitions of "over". See C14.
    const terminal = RD_TERMINAL.includes(r.status);
    // `parked` = nothing is executing, so the status dot must stop pulsing. Wider
    // than `terminal`: a paused/pausing/interrupted run is parked but not over.
    const parked = terminal || isPaused(r) || r.status === 'pausing' || r.status === 'interrupted';
    pill.className = `rd-status pill-run ${family}` + (parked ? ' parked' : '');
    pill.querySelector('.rd-status-word').textContent = text;

    // Who started it (shared deployments only): the person chip, with the full name — the one place that never says "you".
    // Run page restyle 09 (C4, I18): it leads the header state line's chips (prepended; the kind chip is appended after it).
    const chips = stateLineChips(screen);
    chips?.querySelector(':scope > .person-chip')?.remove();
    const starter = personShown(r.startedBy);
    if (starter && chips) chips.prepend(personChip(starter));
    // Run page restyle run 08 (C8): the route's PR stop reads the run's PR policy; a new answer repaints the head while this
    // run is still the one shown.
    const rdPrAuto = JSON.stringify(knownPrAuto(r.pipelineId));
    void loadRunPrAuto(r.pipelineId, r.status).then((a) => {
      if (a !== undefined && JSON.stringify(a) !== rdPrAuto && screen.isConnected && runs.get(r.runId) === r) paintRdHead(screen, r);
    });
    paintRunKindChip(chips, workModeOf(r));
    syncFacts(screen.querySelector('.rd-glance .rd-kv'));

    // Meta: project · started · elapsed · cost · step n/m · step name.
    const meta = screen.querySelector('.rd-meta');
    const costFocus = costTriggerFocused(meta);
    const step = runStepLabel(r);
    // Guard on `name`, not on `n`: runStepLabel always returns n >= 1, so `step.n`
    // can never be falsy and an unresolvable node would render `step 1/7 · ` with a
    // dangling separator.
    const prog = isGraphRun(r) ? runDecorFor(r).stageProgress : null;
    const stepText = isGraphRun(r) && step
      ? (RD_TERMINAL.includes(r.status) || isPaused(r) ? '' : (prog && prog.text ? prog.text : (nowRows(r).map((x) => x.label).join(' · ') || (preflightOpen(r) ? 'Preflight' : '') || step.name || '')))   // the P5 line; names what runs, never a count (graphs loop and branch)
      : (step && step.name ? `step ${step.n}/${step.m} · ${step.name}` : '');
    const segs = [
      ['rd-project', isNoProjectRun(r) ? '' : projectName(r.projectDir), false],   // P3-D10: its folder is not a project
      ['rd-clock', r.startedAt ? `started ${whenLabel(r.startedAt)}` : '', false],
      // `run-time` is load-bearing, not decorative: the existing 1 s interval finds
      // its tick targets with `querySelectorAll('.run-time')`. Without this class
      // the header elapsed freezes at its paint value and only the Overview stat
      // card ticks.
      ['rd-dur run-time', fmtDuration(rdElapsedMs(r)), true],
      // Model bridge (model-bridge-design.md §8.6): a run that went through the
      // bridge shows its request count beside the dollars, so a "$0" reads as a
      // unit mismatch (Copilot bills requests), not as free.
      ['rd-cost', runCostText(r, r.totalCostUsd).text + (freeRequestsSuffix(r.steps) || bridgeRequestsSuffix(r.steps)), true],
      ['rd-step', stepText, false],
    ];
    // Where its agents execute (run-sandbox-note.mjs): a backend, its slot wait or first-use image build (none for Local).
    const execSeg = runExecEnvSeg(r, { label: execEnvLabel, titleWithArticle: execEnvTitleWithArticle });
    if (execSeg) segs.push(execSeg);
    // Rebuilt only when what it says changed. Every frame of every run repaints this header, and a
    // <button> rebuilt between a press and its release loses the click (the two land on different
    // nodes). The elapsed segment changes on every frame, so it is written in place instead (the
    // 1 s ticker writes it too).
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
      if (cls === 'rd-cost' && runCostKnown(r.runEngine, r.runEngines) !== 'all') seg.title = runCostText(r, r.totalCostUsd).title;   // the unknown cost wins
      meta.appendChild(seg);
    });
    paintCostBreakdown(screen.querySelector('.rd-header'), meta.querySelector('.rd-cost'), runCostBreakdown(r.steps, r.totalCostUsd), costFocus,
      { agentsUnknown: runCostKnown(r.runEngine, r.runEngines) !== 'all' });

    // Branch row.
    if (gitOn() && isGitRun(r)) {
    const br = r.branch && typeof r.branch === 'object' ? r.branch : {};
    const feature = br.feature || r.branchFeature || '';
    const source = br.source || '';
    const base = screen.querySelector('.rd-base');
    // #527: the start commit rides inside the existing span (no new themed element).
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

    // Actions. A terminal run offers neither (D8); a later task adds the History
    // link here.
    const paused = isPaused(r);
    const pauseBtn = screen.querySelector('.rd-pause');
    const stopBtn = screen.querySelector('.rd-stop');
    // Which of them shows is the run model's (paintRdActions, runs redesign slice 4 D4): Pause only while running (a
    // shaped run waiting on the person is Needs you, D30), Stop for every live or parked run. An interrupted one keeps
    // Stop, disabled: it is only ever resumed (stop-paused.mjs refuses it).
    const STOP_INTERRUPTED = 'An interrupted run cannot be stopped';
    if (r.status === 'interrupted') { stopBtn.disabled = true; stopBtn.title = STOP_INTERRUPTED; }
    else if (stopBtn.title === STOP_INTERRUPTED) { stopBtn.disabled = false; stopBtn.title = ''; }
    // Run 3 (D13): every run page's bar is the primary action, Run after, Stop and ⋯ (D31's fold, for every run now; CSS
    // hides Away mode, and ⋯ drives it). Run after stays in the bar on every run, a shaped one's too (run page restyle 09).
    const barMore = screen.querySelector('.rd-bar-more');
    if (barMore) barMore.hidden = false;
    paintRdMenuCarriers(screen, r);
    // Run after this one (the list card's old schedule-after button): a pipeline run with a pipeline
    // id, in every state. A finished run is followed up, as on the saved run's bar (paintHdAfter).
    const afterBtn = screen.querySelector('.rd-after');
    if (afterBtn) {
      afterBtn.hidden = !r.pipelineId || !isPipelineRun(r) || isNoProjectRun(r);
      const afterTitle = runAfterTitle(r.status);
      afterBtn.title = afterTitle;
      afterBtn.setAttribute('aria-label', afterTitle);
    }
    // C16: read the PREVIOUS action before overwriting it. The disabled rule below
    // needs to tell "the run genuinely changed state" from "another frame landed
    // while a request was in flight".
    const nextAction = paused ? 'resume' : 'pause';
    const actionChanged = pauseBtn.dataset.action !== nextAction;
    pauseBtn.dataset.action = nextAction;

    // BUSY GUARD — load-bearing, not defensive padding.
    // `resumeRunFromCard` writes `btn.textContent = ' Resuming…'`, and the
    // textContent setter DELETES every child: both inline SVGs and the
    // `.rd-btn-label` span. This screen repaints on every WS frame, and the resume
    // path awaits a fetch plus seedResumedLog, so a frame landing inside that
    // window would hit `pauseBtn.querySelector('.rd-btn-label').textContent` on
    // `null` -> TypeError, which resumeRunFromCard's own catch swallows as "resume
    // failed: Cannot read properties of null" — the run never resumes and the user
    // sees a bogus error. (resumeRunFromCard snapshots prevBtnHtml and restores it
    // via innerHTML only on the ERROR path.)
    // A missing label span therefore MEANS "request in flight": leave the button's
    // label and disabled state exactly as the busy path set them.
    const lbl = pauseBtn.querySelector('.rd-btn-label');
    const busy = !lbl;
    if (lbl) lbl.textContent = paused ? 'Resume' : 'Pause';
    // A total-budget pause is 403'd by the server until the window resets or the
    // limit is raised, so Resume is disabled up front.
    const totalBlocked = paused && r.pauseReason === 'cost_total' && deps.budgetState.budget?.blocked;
    // C16 — NEVER re-enable a control this painter did not disable.
    // `pauseRun` disables the button and re-enables it ONLY on failure; the server
    // then flips the status to `pausing` some frames later. This screen repaints on
    // EVERY non-`log` frame, and a `phase` / `subagent` / `cost` frame routinely
    // lands inside that window — while `r.status` is still `'running'`. So
    // `disabled = !!totalBlocked || r.status === 'pausing'` written unconditionally
    // re-arms Pause mid-request and a second click POSTs /api/pause twice, which is
    // precisely what the disable exists to prevent.
    // Rule: widen freely, narrow only when the control's ACTION flipped (the run
    // really did park or resume, at which point pauseRun's disable is meaningless),
    // when the button is already enabled (nothing is in flight), or when the disable
    // is this painter's own budget gate (a gated button cannot have been clicked), or when pauseRun's refusal left it
    // waiting on the server's status (awaitStatus: nothing in flight).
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
    // The split's caret: paused, live runs only (as on the run card); caps keep the
    // caret but disable "Resume at…" (a cap is a live decision).
    const resumeMore = screen.querySelector('.rd-resume-more');
    const resumeAt = screen.querySelector('.rd-resume-at');
    // Run page restyle 09 (D5): Resume is the view's primary wherever it shows (its caret joins it); Pause is plain. After
    // the guard above and the class only: it touches neither `disabled` nor the label (I1).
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

    // Away mode switch: any run that is not over (a paused run stores it in its resume point).
    const ns = screen.querySelector('.rd-night');
    if (ns) {
      ns.closest('.rd-night-wrap').hidden = terminal;
      if (!ns.options.length) {                // fill once, BEFORE the value: a value on an empty select is a no-op
        for (const o of RUN_SWITCH_OPTIONS) {
          const opt = document.createElement('option');
          opt.value = o.value; opt.textContent = o.label; opt.title = o.tip;
          ns.append(opt);
        }
        ns.closest('.rd-night-wrap').title = RUN_SWITCH_TIP;
      }
      // A ⋯ menu pick leaves focus on ⋯: the change handler disables the select for its whole POST (D31).
      if (document.activeElement !== ns && !ns.disabled) ns.value = (r.night && r.night.override) || 'auto';
      paintRdAwayPill(screen, r);
    }
    paintRdActions(screen, r, m);                    // last: the model decides which bar buttons show (D4)
  }

  return { repaintCostBanners, paintRdStatus, paintRdMenuCarriers, paintRdActions, paintRdHead, paintRdBanners, rdNoticeCarrier, paintRdHeader };
}
