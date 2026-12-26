import { reconcileStaleRunning, foreignActiveWorkspaceRuns } from '../../src/core/runs/run-ownership.mjs';
import { getProjectByPath } from '../../src/core/projects.mjs';
import { resolveIdentity } from '../../src/core/identity.mjs';
import { discoverProject } from '../../src/core/metrics/sync.mjs';
import { discoverPolicy } from '../../src/core/policy/sync.mjs';
import { listModels } from '../../src/core/config.mjs';
import { readWorkspaceMap, removeImpactFor, resynthBlocker } from '../../src/core/workspaces.mjs';
import { WORKSPACE_SCAN_WORKFLOW_ID, WORKSPACE_RESYNTH_WORKFLOW_ID, capabilitiesOf } from '../../src/core/graph/builtin-workflows.mjs';
import { createScanStarter } from '../../src/core/workspace-map/start.mjs';
import { configuredClaudeBin } from '../../src/core/onboarding.mjs';
import { probeClaudeAuth, CLAUDE_SIGNED_OUT_CODE, CLAUDE_SIGNED_OUT_MESSAGE } from '../../src/core/preflight.mjs';
import { createKeyedQueue } from '../../src/core/keyed-queue.mjs';
import { errText } from '../../src/shared/error-text.mjs';

export function createWorkspaceScans(ctx) {
const turns = createKeyedQueue();
const workspaceTurn = (id, fn) => turns.run(id, fn);

function liveAutoRescan(id) {
  for (const r of ctx.runs.values()) if (r.workspaceId === id && r.autoRescan && ownsWorkspaceTarget(r)) return r;
  return null;
}

function workspaceMembersBusy(id) {
  if ([...ctx.runs.values()].some((r) => r.workspaceId === id && !r.autoRescan && ownsWorkspaceTarget(r))) return true;
  const liveIds = [...ctx.runs.values()].flatMap((r) => [r.id, r.pipelineId]).filter(Boolean);
  try { reconcileStaleRunning({ liveIds: ctx.liveRunIds() }); } catch {}
  return foreignActiveWorkspaceRuns(id, { liveIds }).length > 0;
}

function markResumedRescan(entry) {
  const was = [...ctx.runs.values()].some((e) => e !== entry && e.pipelineId && e.pipelineId === entry.pipelineId && e.autoRescan && !e.superseded);
  if (!was) return;
  entry.autoRescan = true;
  ctx.broadcast({ type: 'workspaces-changed', action: 'rescan-resumed', workspaceId: entry.workspaceId, runId: entry.id });
}

async function supersedeRescans(id) {
  const stops = [];
  for (const r of ctx.runs.values()) {
    if (r.workspaceId !== id || !r.autoRescan || !ownsWorkspaceTarget(r)) continue;
    r.superseded = true;
    // Why: A stop that fails must not fail the member change: that is stored already.
    stops.push(ctx.stopRun(r.id, 'worca').catch(() => {}));
  }
  // Why: Awaited: a paused re-scan owns the workspace until its stop ends; the new one would be refused.
  await Promise.all(stops);
}

const startAutoRescan = (ws, opts) => scanStarter.autoRescan(ws, opts);

function removeRecommendation(id, projectPath, git) {
  const auto = liveAutoRescan(id);
  const pendingRescan = !auto ? null : capabilitiesOf(auto.orch?.workflowId).startsFromStoredMap ? 'partial' : 'full';
  return removeImpactFor(id, projectPath, { pendingRescan, ...(git ? { git } : {}) });
}

function prunedNote(rec) {
  const s = (rec && rec.signals) || {};
  if (s.uncovered && s.uncovered.length) return `The map still does not cover ${s.uncovered.join(', ')}.`;
  if (s.pendingRescan) return 'The re-scan for an earlier member change was stopped, so the map may be missing what it changed.';
  return null;
}

async function afterMembersChanged(workspace, added = [], { rescan = 'full', seedPick = false } = {}) {
  // Why: Keep both catches: a failed discovery that nobody handles ends the whole server.
  for (const dir of added) {
    if (getProjectByPath(dir)?.vcs === 'none') continue;
    // Why: Nobody awaits these two: without a catch, a failed discovery ends the server.
    discoverProject(dir, { force: true }).then(() => ctx.emitChanged('team-metrics-changed', 'discovered')).catch(() => {});
    discoverPolicy(dir, { force: true }).then(() => ctx.emitChanged('team-policy-changed', 'discovered')).catch(() => {});
  }
  await supersedeRescans(workspace.id);
  if (rescan === 'none') return { mode: 'none' };
  let mode = rescan === 'partial' ? 'partial' : 'full';
  let note = null;
  if (mode === 'partial') {
    const stored = await readWorkspaceMap(workspace.id);
    const why = resynthBlocker(stored && stored.map, workspace.projectKeys || []);
    if (why) { mode = 'full'; note = `A partial re-scan could not run: ${why}. A full re-scan runs instead.`; }
  }
  const told = note ? { note } : {};
  if (!ctx.autoRescanOn) return { mode, ...told, skipped: 'automatic re-scans are off (test seam)' };
  const workflowId = mode === 'partial' ? WORKSPACE_RESYNTH_WORKFLOW_ID : WORKSPACE_SCAN_WORKFLOW_ID;
  try { return { mode, ...told, ...(await startAutoRescan(workspace, { workflowId, seedPick })) }; }
  catch (err) { return { mode, ...told, skipped: errText(err) }; }
}

const scanStarter = createScanStarter({
  runs: ctx.runs, listModels, mockMode: (...a) => ctx.serverMockMode(...a),
  startRun: ({ body, workspaceScan, starter }) => ctx.startRun(body, { caller: resolveIdentity(starter ?? {}), scan: workspaceScan }),
});
const { ownsWorkspaceTarget } = scanStarter;

async function refuseSignedOutClaude(res, message = CLAUDE_SIGNED_OUT_MESSAGE) {
  const { state } = await probeClaudeAuth({ bin: configuredClaudeBin(), mock: ctx.serverMockMode() });
  if (state !== 'signed-out') return false;
  res.status(409).json({ code: CLAUDE_SIGNED_OUT_CODE, error: message });
  return true;
}

return {
  workspaceTurn, liveAutoRescan, workspaceMembersBusy, markResumedRescan, startAutoRescan, removeRecommendation, prunedNote, afterMembersChanged, scanStarter,
  refuseSignedOutClaude,
};
}
