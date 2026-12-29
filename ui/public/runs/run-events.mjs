import { isBrowsableKind } from '../../../src/shared/artifact-kinds.mjs';
import { addNightDecisions } from '../run-page/away-answers.mjs';
import { stepGraphifyFromSteps, stepSkillsFromSteps, execIdOf, execKey } from '../run-page/agent-groups.mjs';
import { BULK_KIND_THRESHOLD } from '../artifacts/render.mjs';
import { closestArtifactIndex } from '../run-page/open-artifact.mjs';
import { costByNode, manifestSig, isPipelineRun, RD_TERMINAL } from './step-model.mjs';

export function bridgeRequestsSuffix(steps) {
  const n = (Array.isArray(steps) ? steps : []).reduce((sum, s) => sum + (Number.isFinite(s?.bridgeCalls) ? s.bridgeCalls : 0), 0);
  return n > 0 ? ` · ${n} request${n === 1 ? '' : 's'}` : '';
}

export function onNightDecision(r, msg) {
  if (!msg || !msg.record || typeof msg.record !== 'object') return;
  addNightDecisions(r, [msg.record]);
  r._decorSeq = (r._decorSeq || 0) + 1;
}

export function applyServerStatus(r, status) {
  if (!status || (r.pausePending && status === 'running') || (status === 'starting' && r.status && r.status !== 'starting')) return;
  r.status = status;
  r.pausePending = false;
}

export function onSubagent(r, msg) {
  if (!msg || !msg.id) return;
  let rec = r.subAgents.find((s) => s.id === msg.id);
  if (!rec) {
    rec = { id: msg.id };
    r.subAgents.push(rec);
  }
  for (const k of ['label', 'nodeId', 'uiPhase', 'stepIndex', 'cycle', 'stepKey', 'status', 'startedAt', 'durationMs', 'tokens', 'costUsd', 'skills', 'subagentType', 'graphifyCount', 'runModel']) {
    if (msg[k] !== undefined) rec[k] = msg[k];
  }
  if (msg.transition === 'finish') {
    if (msg.status === undefined) rec.status = rec.status === 'running' || rec.status == null ? 'finished' : rec.status;
    rec.finishedAt = msg.finishedAt !== undefined ? msg.finishedAt
      : (msg.ts != null ? new Date(msg.ts).toISOString() : new Date().toISOString());
  }
  r._decorSeq = (r._decorSeq || 0) + 1;
}

export function onStepSkills(r, msg) {
  if (!msg || msg.nodeId == null) return;
  if (!r.stepSkills) r.stepSkills = {};
  r.stepSkills[execKey(msg.nodeId, execIdOf(msg), msg.cycle)] = Array.isArray(msg.skills) ? msg.skills : [];
}

export function onStepGraphify(r, msg) {
  if (!msg || msg.nodeId == null) return;
  if (!r.stepGraphify) r.stepGraphify = {};
  r.stepGraphify[execKey(msg.nodeId, execIdOf(msg), msg.cycle)] = Number(msg.graphifyCount) || 0;
}

export function createRunEvents({ deps }) {
  const {
    clearQpanel, alertRun, runStartedAts, dropSupersededPaused, historyCache, historyRowsEdited, onLog, rdOpenRun, rdUpdateSections, inRunsView,
    markLingering, scheduleOnboardingRefresh, loadHistoryView, reloadParkedHistory, parkedInHistory, renderRunningView, renderPipelineTabs,
    updateNavCounts, refreshBudget, refreshReadinessAfterRun,
  } = deps;

  function maybeResume(r) {
    if (!r._answering) return;
    dropPendingQuestion(r);
  }

  function dropPendingQuestion(r) {
    r._answering = false;
    r.pendingQuestion = null;
    for (const k of Object.keys(r.nodeStatus)) {
      if (r.nodeStatus[k] === 'pause') r.nodeStatus[k] = 'now';
    }
    clearQpanel(r);
  }

  function onQuestionResolved(r, msg) {
    deps.alerts.onResolved(alertRun(r), msg);
    if (!r.pendingQuestion) return;
    if (msg && msg.id && r.pendingQuestion.id !== msg.id) return;
    dropPendingQuestion(r);
    r._decorSeq = (r._decorSeq || 0) + 1;
  }

  function onState(r, msg) {
    applyServerStatus(r, msg.status);
    if (!r.projectDir && typeof msg.projectDir === 'string' && msg.projectDir) r.projectDir = msg.projectDir;
    if (msg.startedAt) { r.startedAt = msg.startedAt; runStartedAts.set(r.runId, msg.startedAt); }
    if (typeof msg.startedBy === 'string' && msg.startedBy) r.startedBy = msg.startedBy;
    if (msg.lastAction === null || (msg.lastAction && typeof msg.lastAction.by === 'string')) r.lastAction = msg.lastAction;
    if (msg.reviewStop === null || (msg.reviewStop && typeof msg.reviewStop.reason === 'string')) r.reviewStop = msg.reviewStop;
    if (typeof msg.id === 'string' && msg.id) r.pipelineId = msg.id;
    if (msg.rerunOf && typeof msg.rerunOf === 'object') r._rerunOf = msg.rerunOf;
    if (msg.planRef && typeof msg.planRef === 'object') r._planRef = msg.planRef;
    dropSupersededPaused(r);
    if (msg && msg.branch && typeof msg.branch === 'object') {
      r.branch = msg.branch;
      if (msg.branch.feature) r.branchFeature = msg.branch.feature;
      if (msg.branch.source) r.branchSource = msg.branch.source;
      if (msg.branch.worktreeDir) r.worktreeDir = msg.branch.worktreeDir;
      if (msg.branch.worktreeRemoved !== undefined) r.worktreeRemoved = msg.branch.worktreeRemoved;
    }
    if (msg.workMode === 'git' || msg.workMode === 'folder' || msg.workMode === 'none') r.workMode = msg.workMode;
    if (msg.target === 'workspace') { if (Array.isArray(msg.projects)) r.projects = msg.projects; if (msg.branches && typeof msg.branches === 'object') r.branches = msg.branches; }
    if (typeof msg.prompt === 'string' && msg.prompt) r.prompt = msg.prompt;
    if (typeof msg.runEngine === 'string' && msg.runEngine) r.runEngine = msg.runEngine;
    if (Array.isArray(msg.runEngines) && msg.runEngines.every((e) => typeof e === 'string')) r.runEngines = msg.runEngines;
    else delete r.runEngines;
    if (typeof msg.execEnv === 'string') r.execEnv = msg.execEnv;
    r.execEnvWaiting = !!msg.execEnvWaiting;
    r.execEnvPreparing = typeof msg.execEnvPreparing === 'string' ? msg.execEnvPreparing : undefined;
    r.execEnvWaitUntil = typeof msg.execEnvWaitUntil === 'string' ? msg.execEnvWaitUntil : undefined;
    if (Array.isArray(msg.execEnvReview)) r.execEnvReview = msg.execEnvReview;
    if (msg.stepper && (r.stepper == null || manifestSig(msg.stepper) !== manifestSig(r.stepper))) {
      r.stepper = msg.stepper;
    }
    if (Array.isArray(msg.steps)) {
      r.steps = msg.steps;
      r.costByNode = costByNode(msg.steps);
      r.stepSkills = stepSkillsFromSteps(msg.steps);
      r.stepGraphify = stepGraphifyFromSteps(msg.steps);
    }
    if (typeof msg.totalCostUsd === 'number') r.totalCostUsd = msg.totalCostUsd;
    if (typeof msg.elapsedMs === 'number') {
      r.elapsedMs = msg.elapsedMs;
      r.elapsedSince = typeof msg.elapsedSince === 'number' ? msg.elapsedSince : null;
    }
    if (msg.setupStage !== undefined) r.setupStage = msg.setupStage;
    if (msg.night && typeof msg.night === 'object') r.night = msg.night;
    if (r.status === 'paused' && typeof msg.pauseDetail === 'string') r.pauseDetail = msg.pauseDetail;
    if (msg.networkWait !== undefined) r.networkWait = msg.networkWait || null;
    r.subAgents = msg.subAgents || r.subAgents;
    for (const k of ['active', 'endReached', 'result', 'warnings', 'scopeNotices', 'wireDeliveries', 'tokens', 'gate', 'progressFacts', 'roleReviews', 'sessionHosts']) {
      if (msg[k] !== undefined) r[k] = msg[k];
    }
    if (msg.skillMount !== undefined) r.skillMount = msg.skillMount;
    r._decorSeq = (r._decorSeq || 0) + 1;
    if (msg.title && msg.title !== r.title) r.title = msg.title;
    maybeResume(r);
  }

  function onTitle(r, msg) {
    if (!msg || typeof msg.title !== 'string' || !msg.title) return;
    r.title = msg.title;
    r.titleProvisional = !!msg.provisional;
    patchHistoryTitle(msg.pipelineId, r.title);
  }

  function patchHistoryTitle(pipelineId, title) {
    if (!pipelineId || !title) return;
    const row = (historyCache.historyAll || []).find((p) => p && p.id === pipelineId);
    if (row) { row.title = title; historyRowsEdited(); }
  }

  function onArtifact(r, msg) {
    if (msg && msg.kind) {
      if (!Array.isArray(r.artifacts)) r.artifacts = [];
      const rec = {
        kind: msg.kind,
        path: msg.path || '',
        nodeId: msg.nodeId ?? null,
        stepKey: msg.executionId ?? null,
        cycle: msg.cycle ?? null,
      };
      const at = closestArtifactIndex(r.artifacts, rec.path, (a) => a.kind === rec.kind);
      if (at >= 0) r.artifacts[at] = { ...(r.artifacts[at].bytes != null ? { bytes: r.artifacts[at].bytes } : {}), ...rec };
      else r.artifacts.push(rec);
    }
    if (!isBrowsableKind(msg.kind)) return;
    const key = `${msg.kind || ''}\u0000${msg.executionId ?? ''}\u0000${msg.nodeId ?? ''}`;
    if (!r._artifactRuns) r._artifactRuns = new Map();
    const seen = (r._artifactRuns.get(key) || 0) + 1;
    r._artifactRuns.set(key, seen);
    if (seen > BULK_KIND_THRESHOLD) return;
    onLog(r, {
      source: 'artifact',
      level: 'artifact',
      text: `${msg.kind || 'file'}: ${msg.path || ''}`,
      ts: Date.now(),
      path: msg.path || '',
      kind: msg.kind || '',
    });
  }

  function onArtifactGone(r, msg) {
    const paths = msg && Array.isArray(msg.paths) ? msg.paths : [];
    if (!paths.length || !Array.isArray(r.artifacts) || !r.artifacts.length) return;
    let removed = 0;
    for (const p of paths) {
      for (let at = closestArtifactIndex(r.artifacts, p); at >= 0; at = closestArtifactIndex(r.artifacts, p)) {
        r.artifacts.splice(at, 1);
        removed += 1;
      }
    }
    if (removed && rdOpenRun() === r) rdUpdateSections(r);
  }

  function finishRun(r, status, frame, { reload = true } = {}) {
    if (r._finished) return;
    r._finished = true;
    r._finishedAs = status;
    scheduleOnboardingRefresh();
    r._decorSeq = (r._decorSeq || 0) + 1;
    applyServerStatus(r, status);
    r.pendingQuestion = null;
    r._answering = false;
    r.finishedAtMs = Date.now();

    if (r.el) clearQpanel(r);

    const paused = status === 'paused';

    const willLinger = !paused && isPipelineRun(r);
    if (willLinger) markLingering(r.runId);

    renderRunningView();
    updateNavCounts();
    renderPipelineTabs();
    if (reload && inRunsView()) loadHistoryView({ force: true });
    else if (reload && status !== 'paused' && parkedInHistory(r.pipelineId)) reloadParkedHistory();

    if (!willLinger && !paused) { r.logLines = []; r.el = null; }
  }

  function onDone(r, msg) {
    r.pauseReason = msg.reason || null;
    r.pauseDetail = msg.detail || null;
    r.limitEngine = msg.limitEngine || null;
    r.limitResetAt = msg.limitResetAt || null;
    r.modelConfirm = msg.modelConfirm || null;
    r.limitScope = msg.limitScope || null;
    r.limitModel = msg.limitModel || null;
    if (r._finished && r._finishedAs === 'paused' && RD_TERMINAL.includes(msg.status)) {
      r._finished = false;
      deps.alerts.onResolved(alertRun(r));
    }
    finishRun(r, msg.status || 'done', msg);
    if (msg.status !== 'paused') refreshReadinessAfterRun(r);
    if (msg.status === 'paused') deps.alerts.onPaused(alertRun(r), r.pauseReason);
    refreshBudget();
  }

  function onError(r, msg) {
    const why = msg && msg.message != null ? String(msg.message).split('\n')[0] : '';
    if (why) { r.error = why.slice(0, 200); r.failReason = why.slice(0, 600); }
    finishRun(r, 'error');
    refreshReadinessAfterRun(r);
  }

  return { onQuestionResolved, onState, onTitle, onArtifact, onArtifactGone, finishRun, onDone, onError };
}
