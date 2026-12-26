import { runElapsedMs } from '../../../src/shared/run-elapsed.mjs';
import { runModel } from '../../../src/shared/run-model.mjs';
import { openQuestion } from '../../../src/shared/run-status.mjs';
import { fmtUsd, fmtDuration } from '../../../src/shared/format.mjs';
import { runCostKnown } from '../../../src/shared/engine-switch.mjs';
import { runCostBreakdown } from '../../../src/shared/cost/breakdown.mjs';
import { hdChecks } from '../history/saved-tabs.mjs';
import { liveTotalMs, isTerminalStatus, RD_TERMINAL } from '../runs/step-model.mjs';
import { memberPrsOf } from '../runs/run-prs.mjs';
import { gitOn } from '../git-gate.mjs';
import { mergeBackFactsOf, modelWorkMode, runPrFor } from '../runs/run-items.mjs';
import { glanceState, preflightOpen, nodeLabel } from '../run-glance.mjs';
import { isFolderRun, workModeOf, isGitRun, isNoProjectRun } from '../run-kind.mjs';
import { syncFacts } from '../run-page-head.mjs';
import { paintRerunOf } from '../run-presets/run-to-preset.mjs';
import { changesCounts } from '../folder-changes.mjs';
import { paintRovNums, progressNums, nowModel, paintRovNow } from '../run-overview.mjs';
import { costSummaryText } from '../cost-breakdown.mjs';
import { glanceCostNote } from '../history/cost-popover.mjs';
import { hdCheckoutFor } from '../history/retained-work.mjs';
import { askKindOf } from '../ask/registry.mjs';
import { AGREEMENT_TITLE } from '../requirements-attach/agreement-card.mjs';
import { gateTitle } from '../ask/gate-card.mjs';
import { recoveryTitle } from '../ask/recovery-card.mjs';
import { ownHead } from '../ask/card-chrome.mjs';
import { prStatusKey } from './pr-status.mjs';
import { isDisplayableArtifact } from './open-artifact.mjs';
import { rdHash, scrollToQuestions } from './live-page.mjs';
import { paintResultCard, tasksDoneOf, resultFiles, rdCheckoutGroup } from './page-parts.mjs';

export function questionCount(pq) {
  if (!pq) return 0;
  if (Array.isArray(pq.questions)) return pq.questions.length;
  if (Array.isArray(pq.issues)) return pq.issues.length;
  return 1;
}

function rdChecksCount(r) {
  const d = r._rdData && r._rdData.data;
  if (!d || !d.results) return null;
  return hdChecks(d.results).length;
}

export function rdGlanceRun(r) {
  const st = r._rdData && r._rdData.data && r._rdData.data.state;
  if (!st || (Array.isArray(r.steps) && r.steps.length)) return r;
  const copy = {
    ...r,
    steps: Array.isArray(st.steps) ? st.steps : [],
    stepper: r.stepper && r.stepper.graph ? r.stepper : (st.stepper || r.stepper),
    totalCostUsd: r.totalCostUsd || st.totalCostUsd || 0,
    _savedActiveMs: typeof st.totalActiveMs === 'number' ? st.totalActiveMs : null,
    ...(runElapsedMs(r) == null ? { elapsedMs: st.elapsedMs ?? null, elapsedSince: null } : {}),
    progressFacts: st.progressFacts ?? null,
    wireDeliveries: st.wireDeliveries || {},
    tokens: st.tokens || {},
    warnings: Array.isArray(st.warnings) ? st.warnings : [],
    scopeNotices: Array.isArray(st.scopeNotices) ? st.scopeNotices : [],
  };
  delete copy._decorCache;
  delete copy._progressMemo;
  return copy;
}

function rdSummedMs(r, now = Date.now()) {
  return liveTotalMs(r.steps, now) || (typeof r._savedActiveMs === 'number' ? r._savedActiveMs : 0);
}

export function rdElapsedMs(r, now = Date.now()) {
  const live = (r.status === 'running' || r.status === 'starting') && r.pendingQuestion == null;
  const ms = runElapsedMs(r, { now, live });
  return ms != null ? ms : rdSummedMs(r, now);
}

export function askHeading(r, pq) {
  const who = pq.nodeId ? nodeLabel(r.stepper, pq.nodeId) : '';
  if (ownHead(pq)) {
    const k = askKindOf(pq);
    return k === 'gate' ? gateTitle(who) : k === 'recovery' ? recoveryTitle(who) : AGREEMENT_TITLE;
  }
  const n = Array.isArray(pq.questions) ? pq.questions.length : (Array.isArray(pq.issues) ? pq.issues.length : 1);
  switch (pq.kind) {
    case 'workflow': return 'Review the workflow';
    case 'form': return pq.title ? String(pq.title) : (who ? `${who} needs your input` : 'Your input is needed');
    default:
      if (!who) return n > 1 ? `${n} questions` : 'A question';
      return n > 1 ? `${n} questions from ${who}` : `A question from ${who}`;
  }
}

export function rdRetainedFor(r) {
  if (r._retainedDiscarded || r._retainedApplied) return null;
  const br = r.branch && typeof r.branch === 'object' ? r.branch : {};
  if (!br.commitFailed || !br.worktreeDir || br.worktreeRemoved === true) return null;
  return {
    reason: br.commitFailed.code || 'unknown',
    members: [{
      projectKey: null,
      worktreeDir: br.worktreeDir,
      branch: br.feature || null,
      code: br.commitFailed.code || null,
      step: br.commitFailed.step || null,
      message: br.commitFailed.message || '',
      at: br.commitFailed.at || null,
    }],
  };
}

export function createLiveGlance({ deps }) {
  const {
    rdOpenRun, paintRdBanners, storedPrOf, memoFor, prStatusCache, paintFolderBars, rdLoadData, loadHistoryView, rdCtx, rdFolderMembers,
    paintMemberBars, rdPaintTabBadges, paintRdStatus, nowModelLabels, prHostAvailable, histPrEligible, historyCache, paintRdMenuCarriers,
    paintActionsRowValue, rdNoticeCarrier, renderQpanel, paintQpanelDeadline, setPanelBusy,
  } = deps;

  function rdRepaintOpenGlance(pipelineId = null) {
    const r = typeof rdOpenRun === 'function' ? rdOpenRun() : null;
    if (!r || !deps.runDetailState || !deps.runDetailState.screen) return;
    if (pipelineId && r.pipelineId !== pipelineId) return;
    paintRdBanners(deps.runDetailState.screen, r);
    paintRdGlance(deps.runDetailState.screen, r);
  }

  function rdModelRun(r) {
    if (!r) return r;
    const mode = modelWorkMode(r);
    const kind = { ...(mode !== 'git' ? { workMode: mode } : {}), ...(mode === 'folder' ? { changes: (isTerminalStatus(r.status) && rdFolderChanges(r)) || null } : {}),
      ...(gitOn() ? {} : { gitChrome: false }) };
    const base = Object.keys(kind).length ? { ...r, ...kind } : r;
    if (!isTerminalStatus(r.status)) return base;
    const h = rdHistoryRecord(r);
    const pr = runPrFor(h, storedPrOf(r.pipelineId));
    const watch = (h && h.watch) || r.watch || null;
    const memberPrs = memberPrsOf(h);
    const inBase = (h && h.inBase) || null;
    const prUnknown = !!(h && h.prUnknown);
    const merge = mergeBackFactsOf(h);
    const nothingChanged = !!(h && h.nothingChanged);
    return pr || watch || memberPrs.length || inBase || prUnknown || merge.sameAsSource || nothingChanged
      ? { ...base, ...(pr ? { pr } : {}), ...(watch ? { watch } : {}), ...(memberPrs.length ? { memberPrs } : {}), ...(inBase ? { inBase } : {}),
        ...(prUnknown ? { prUnknown } : {}), ...(nothingChanged ? { nothingChanged } : {}), ...merge } : base;
  }

  const rdModel = (r) => runModel(rdModelRun(r), { memo: memoFor(r.pipelineId || r.runId) });

  function withPrWatch(run, scope) {
    if (!run || run.watch || !scope || !scope.id) return run;
    const hit = prStatusCache.get(prStatusKey(scope));
    return hit && hit.watch ? { ...run, watch: hit.watch } : run;
  }

  function rdPageModel(r) {
    const rec = r && r.pipelineId && isTerminalStatus(r.status) ? rdHistoryRecord(r) : null;
    return runModel(withPrWatch(rdModelRun(r), rec ? { id: rec.id, projectKey: rec.projectKey } : null), { memo: memoFor(r.pipelineId || r.runId) });
  }

  function paintRdGlance(screen, r, model) {
    const glance = screen.querySelector('.rd-glance');
    if (!glance) return;
    const terminal = RD_TERMINAL.includes(r.status);
    if (terminal) void rdLoadData(r);
    paintRerunOf(glance.querySelector('.rd-kv [data-fact="rerun"]'), (r._rdData && r._rdData.data && r._rdData.data.state && r._rdData.data.state.rerunOf) || r._rerunOf);
    syncFacts(glance.querySelector('.rd-kv'));
    // Why: Ask once: each answer repaints this card, so a run with no row would reload History without end.
    if (terminal && r.pipelineId && !r._histAsked && !rdHistoryRecord(r)) {
      r._histAsked = true;
      void loadHistoryView({ force: true });
    }
    const live = r;
    r = terminal ? rdGlanceRun(r) : r;
    const folder = isFolderRun(live); const fchanges = folder ? (rdFolderChanges(live) || { state: 'pending' }) : null;
    screen.dataset.glance = glanceState(r);

    const m = paintRdStatus(screen, live, model);
    const asking = m.state === 'needs-you' && !m.prNeeds;
    for (const link of screen.querySelectorAll('.rd-header > .run-state-line')) {
      if (link.classList.contains('is-link') !== asking) {
        link.classList.toggle('is-link', asking);
        if (asking) {
          link.setAttribute('role', 'button');
          link.tabIndex = 0;
        } else {
          link.removeAttribute('role');
          link.removeAttribute('tabindex');
          link.removeAttribute('aria-label');
        }
      }
      if (asking) link.setAttribute('aria-label', [link.dataset.text, 'Go to the questions'].filter(Boolean).join('. '));
    }

    paintRdCards(screen, live, m);
    const rdFm = rdFolderMembers(live);
    paintFolderBars(screen, { pipelineId: live.pipelineId, status: live.status, changes: live.kind === 'workspace-run' ? null : fchanges });
    paintMemberBars(screen, { pipelineId: live.pipelineId, status: live.status, members: rdFm });
    if ((folder || rdFm.length) && terminal) rdPaintTabBadges(screen, rdCtx(live));

    paintRdResult(screen, r);
  }

  function paintRdCards(screen, r, m = null) {
    const g = RD_TERMINAL.includes(r.status) ? rdGlanceRun(r) : r;
    let changes = null;
    if (r.status === 'done') {
      if (isFolderRun(r)) {
        const fc = changesCounts(rdFolderChanges(r) || { state: 'pending' });
        changes = fc ? { files: fc.total, href: `#${rdHash(r.runId, 'details', 'changes')}` } : null;
      } else {
        const s = r._rdData?.data?.results?.summary;
        changes = s ? { files: (s.filesNew || 0) + (s.filesChanged || 0), href: `#${rdHash(r.runId, 'details', 'diff')}` } : null;
      }
    }
    paintRovNums(screen.querySelector('.rov-lead'), progressNums({
      activeMs: rdElapsedMs(g),
      cost: runCostKnown(g.runEngine, g.runEngines) !== 'none' ? (g.totalCostUsd || 0) : null,
      costNote: glanceCostNote(g, costSummaryText(runCostBreakdown(g.steps, g.totalCostUsd), fmtUsd)),
      ticking: (g.status === 'running' || g.status === 'starting') && g.pendingQuestion == null,
      changes,
    }, { duration: fmtDuration, usd: fmtUsd }));
    paintRovNow(screen.querySelector('.rov-pair > .rov-now'), nowModel(
      { steps: g.steps, stepper: g.stepper, active: g.active, pendingQuestion: openQuestion(g), status: g.status },
      { state: m ? m.state : '', models: nowModelLabels(g.stepper, g.runEngine, g.steps), now: Date.now(), roles: m ? m.roles : null,
        setup: { workMode: workModeOf(r), preflight: preflightOpen(g), stage: g.setupStage } }), { duration: fmtDuration });
    const results = r._rdData?.data?.results || null;
    const fcR = isFolderRun(r) ? changesCounts(rdFolderChanges(r) || { state: 'pending' }) : null;
    paintResultCard(screen.querySelector('.rov-pair > .rov-result'), {
      done: r.status === 'done', checks: rdChecksCount(r), tasksDone: tasksDoneOf(g.steps),
      files: gitOn() && isGitRun(r) ? resultFiles(results, rdFolderMembers(r)) : null, folderFiles: fcR ? fcR.total : null,
      artifacts: Array.isArray(r.artifacts) ? r.artifacts.filter(isDisplayableArtifact).length : 0,
      artifactsLevel: isNoProjectRun(r) ? '' : 'advanced',
    });
  }

  function glancePrInput(record) {
    const pr = record && record.pr;
    if (pr && typeof pr === 'object') return String(pr.state || '').toUpperCase() || 'UNAVAILABLE';
    if (!record) return 'PENDING';
    if (record.inBase) return 'IN_BASE';
    if (record.sameAsSource && record.mergeBack?.merged !== false) return 'UNAVAILABLE';
    if (!prHostAvailable()) return 'UNAVAILABLE';
    if (record.prUnknown) return 'UNKNOWN';
    if (pr === undefined) return 'PENDING';
    return histPrEligible(record) ? 'NONE' : 'UNAVAILABLE';
  }

  function rdHistoryRecord(r) {
    return (historyCache.historyAll || []).find((p) => p && p.id === r.pipelineId) || null;
  }

  function rdFolderChanges(r) {
    const rec = rdHistoryRecord(r); const d = r._rdData && r._rdData.data; return (rec && rec.changes) || (d && d.state && d.state.changes) || (r.kind !== 'workspace-run' && r.branch && typeof r.branch === 'object' && r.branch.changes) || null;
  }

  function paintRdResult(screen, r) {
    const host = screen.querySelector('.rd-result');
    if (!host) return;
    paintRdMenuCarriers(screen, r);
    if (!RD_TERMINAL.includes(r.status)) { host.hidden = true; return; }
    host.hidden = false;
    if (!host.querySelector('.rd-slist')) host.replaceChildren(rdCheckoutGroup());
    const rec = r.pipelineId ? rdHistoryRecord(r) : null;
    const kept = !(r._retainedDiscarded || r._retainedApplied) && ((rec && rec.retainedWork) || rdRetainedFor(r));
    paintActionsRowValue(screen, hdCheckoutFor(rec), !!(rec && rec.branch) && !kept, () => rdNoticeCarrier(r));
  }

  function paintRdQuestions(screen, r) {
    const host = screen.querySelector('.rd-questions');
    if (!host) return;
    const panel = host.querySelector('.qpanel');
    const pq = openQuestion(r);
    const key = pq
      ? [pq.id || 'pending', pq.kind || '', pq.form || '', pq.version == null ? '' : pq.version,
        Array.isArray(pq.questions) ? pq.questions.length
          : (Array.isArray(pq.issues) ? pq.issues.length : 0)].join('|')
      : '';
    host.hidden = pq == null;
    const head = host.querySelector('.rd-ask-head');
    if (head) head.textContent = pq && !ownHead(pq) ? askHeading(r, pq) : '';
    if (panel && panel.dataset.qid !== key) {
      renderQpanel(r, host);
      panel.dataset.qid = key || '';
      if (pq && deps.wantQuestionsFor && deps.wantQuestionsFor.runId === r.runId) {
        const fresh = Date.now() - deps.wantQuestionsFor.at < 4000;
        deps.wantQuestionsFor = null;
        if (fresh) requestAnimationFrame(() => scrollToQuestions(screen));
      }
      if (r._answering) setPanelBusy(r, true);
    }
    paintQpanelDeadline(r, host);
  }

  return {
    rdRepaintOpenGlance, rdModelRun, rdModel, withPrWatch, rdPageModel, paintRdGlance, glancePrInput, rdHistoryRecord, rdFolderChanges,
    paintRdQuestions,
  };
}
