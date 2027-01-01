import { decorFromState, isGraphManifest } from './graph/run-decor.mjs';
import { runCostKnown } from '../../src/shared/engine-switch.mjs';
import { runProgress } from '../../src/shared/run-progress.mjs';
import { runHeadlineMs } from '../../src/shared/run-elapsed.mjs';
import { TERMINAL_SET } from '../../src/shared/run-status.mjs';
import { pauseWord } from '../../src/shared/pause-words.mjs';
import { workModeOf } from './run-kind.mjs';

export const PROGRESS_CARD_TYPE = 'progress';
export const TERMINAL_RUN_STATUS = TERMINAL_SET;
const LIVE_STATUS = new Set(['starting', 'running', 'pausing']);
const NODE_COLORS = new Set(['violet', 'blue', 'green', 'red', 'peach', 'amber']);

export function activeAgents(decor, stepper, { modelLabel = null } = {}) {
  if (!decor || !Array.isArray(decor.activeNodes)) return [];
  const byId = new Map((isGraphManifest(stepper) ? stepper.graph.nodes : []).filter(Boolean).map((n) => [n.id, n]));
  return decor.activeNodes.map((a) => {
    const n = byId.get(a.nodeId);
    const rows = (decor.footers && decor.footers[a.nodeId] && decor.footers[a.nodeId].rows) || [];
    const row = rows.find((x) => x.executionId === a.executionId) || rows[rows.length - 1] || null;
    const model = a.model || (n && n.model) || '';
    const named = model && typeof modelLabel === 'function' ? modelLabel(model) : null;
    return { ...a, model, effort: a.effort || (n && n.effort) || '', modelLabel: model ? (named || model) : '', cycle: row ? (Number(row.ordinal) || 1) : 1 };
  });
}

const LIVE_FACTS = ['activity', 'error', 'setupStage', 'execEnvWaiting', 'lastAction', 'pauseReason', 'limitResetAt', 'elapsedMs', 'elapsedSince'];
function liveFacts(live) {
  if (!live || typeof live !== 'object') return {};
  const out = live.asking != null ? { pendingQuestion: live.asking } : {};
  for (const k of LIVE_FACTS) if (live[k] != null) out[k] = live[k];
  return out;
}

export function snapshotFromState(state, { now = Date.now(), extras = null, live: held = null } = {}) {
  if (!state || typeof state !== 'object') return null;
  const status = String(state.status || '').toLowerCase();
  const graph = isGraphManifest(state.stepper);
  const live = LIVE_STATUS.has(status);
  const decor = graph ? decorFromState(state, { live, now }) : null;
  const ws = state.target === 'workspace';
  const x = extras && typeof extras === 'object' ? extras : null;
  const pr = x && x.pr && typeof x.pr.url === 'string' && x.pr.url ? x.pr : null;
  const prUnknown = !pr && !!x && x.prUnknown === true;
  const inBase = !pr && x && x.inBase && x.inBase.base ? { base: x.inBase.base } : null;
  return {
    source: 'rest',
    runId: null,
    pipelineId: state.id || null,
    kind: ws ? 'workspace-run' : 'run',
    title: state.title || '',
    projectKey: ws ? null : (state.projectKey || null),
    workspaceId: ws ? (state.workspaceId || null) : null,
    projectDir: state.projectDir || '',
    projectNames: ws && Array.isArray(state.projects) ? state.projects.map((p) => p && p.projectName).filter(Boolean) : null,
    status,
    pauseReason: state.pauseReason || null,
    pendingQuestion: null,
    labels: Array.isArray(state.labels) ? state.labels : [],
    live,
    terminal: TERMINAL_RUN_STATUS.has(status),
    startedAt: state.startedAt || null,
    elapsedMs: runHeadlineMs(state) || 0,
    costUsd: runCostKnown(state.runEngine, state.runEngines) !== 'none' ? (Number(state.totalCostUsd) || 0) : null,
    progress: decor ? decor.progress : null,
    stageProgress: graph ? runProgress(state) : null,
    active: decor ? activeAgents(decor, state.stepper) : [],
    stepper: graph ? state.stepper : null,
    decor,
    auto: (state.stepper && typeof state.stepper === 'object' && state.stepper.auto) || null,
    branch: state.branch && typeof state.branch === 'object' && typeof state.branch.feature === 'string' ? state.branch.feature : '',
    results: x && x.results && typeof x.results === 'object' ? x.results : null,
    artifacts: x && Array.isArray(x.artifacts) ? x.artifacts : null,
    moreArtifacts: !!(x && x.moreArtifacts),
    artifactsTotal: x && Number.isInteger(x.artifactsTotal) ? x.artifactsTotal : null,
    pr,
    ...(prUnknown ? { prUnknown } : {}),
    ...(x && x.source && x.source.sameAsSource === true ? { sameAsSource: true, sourceBranch: x.source.sourceBranch || null, mergeBack: x.source.mergeBack || null, push: x.source.push || null } : {}),
    rounds: x && Array.isArray(x.rounds) ? x.rounds : [],
    watch: x && x.watch && typeof x.watch === 'object' ? x.watch : null,
    archived: !!state.archivedAt,
    ...(workModeOf(state) !== 'git' ? { workMode: workModeOf(state), changes: x && x.changes && typeof x.changes === 'object' ? x.changes : null } : {}),
    run: { stepper: state.stepper || null, status, steps: state.steps || [], active: state.active || [],
      endReached: !!state.endReached, tokens: state.tokens || {}, progressFacts: state.progressFacts || null,
      pendingQuestion: null, pauseReason: state.pauseReason || '', pr, ...(prUnknown ? { prUnknown } : {}), ...(inBase ? { inBase } : {}),
      ...(typeof state.resumable === 'boolean' ? { resumable: state.resumable } : {}),
      branch: state.branch && typeof state.branch === 'object' ? state.branch : null, round: state.round || null,
      target: state.target || null, branches: state.branches && typeof state.branches === 'object' ? state.branches : null,
      watch: (x && x.watch) || null,
      roleReviews: state.roleReviews || null,
      wireDeliveries: state.wireDeliveries ?? null, gate: state.gate ?? null, elapsedMs: state.elapsedMs ?? null,
      elapsedSince: state.elapsedSince ?? null, setupStage: state.setupStage ?? null, lastAction: state.lastAction ?? null,
      limitResetAt: state.limitResetAt ?? null, reviewStop: state.reviewStop ?? null,
      subAgents: Array.isArray(state.subAgents) ? state.subAgents : null, ...liveFacts(held) },
  };
}

export function runPill(snap) {
  if (!snap) return { family: 'peach', text: 'Starting' };
  const s = snap.status;
  if (s === 'pausing') return { family: 'amber', text: 'Pausing…' };
  if (snap.resumePending) return { family: 'amber', text: 'Resuming…' };
  if (s === 'paused') { const why = pauseWord(snap.pauseReason, 'lower'); return { family: 'amber', text: why ? `Paused · ${why}` : 'Paused' }; }
  if (s === 'interrupted') return { family: 'amber', text: 'Interrupted' };
  if (s === 'done') return { family: 'green', text: 'Done' };
  if (s === 'stopped') return { family: 'red', text: 'Stopped' };
  if (s === 'error') return { family: 'red', text: 'Error' };
  if (TERMINAL_RUN_STATUS.has(s)) return { family: 'red', text: s.charAt(0).toUpperCase() + s.slice(1) };
  if (snap.pendingQuestion) return { family: 'amber', text: snap.pendingQuestion.kind === 'workflow' ? 'Waiting · your decision' : 'Waiting for your answer' };
  if (s === 'starting') return { family: 'peach', text: 'Starting' };
  const list = Array.isArray(snap.active) ? snap.active : [];
  if (list.length >= 2) return { family: 'peach', text: `${list.length} agents running` };
  if (list.length === 1) return { family: NODE_COLORS.has(list[0].color) ? list[0].color : 'peach', text: list[0].label };
  return { family: 'peach', text: 'Running' };
}

export function progressRoute(ident, snap) {
  if (snap && snap.source === 'live' && snap.runId) return `#running/${snap.runId}`;
  const pipelineId = ident.pipelineId || (snap && snap.pipelineId) || null;
  const workspaceId = ident.workspaceId || (snap && snap.workspaceId) || null;
  const projectKey = ident.projectKey || (snap && snap.projectKey) || null;
  const key = workspaceId ? `workspaces/${workspaceId}` : projectKey;
  const history = pipelineId && key ? `#history/${key}/${pipelineId}` : null;
  if (snap && snap.source === 'rest') return history || `#running/${ident.runId || ''}`;
  if (ident.runId) return `#running/${ident.runId}`;
  return history || '#running/';
}

export const projectLabel = (ident, snap) => {
  if (ident.label) return ident.label;
  if (snap && Array.isArray(snap.projectNames) && snap.projectNames.length) return snap.projectNames.join(' · ');
  if (snap && snap.projectDir) return String(snap.projectDir).split(/[\\/]/).filter(Boolean).pop() || '';
  return ident.workspaceId ? `workspace ${ident.workspaceId}` : (ident.projectKey || '');
};
