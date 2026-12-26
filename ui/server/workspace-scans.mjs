// ui/server/workspace-scans.mjs — a workspace's scan runs: when one may start, and the one that follows a change of members.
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
/** One at a time per workspace: a change of its members with the re-scan it starts, a re-scan a person starts, a delete.
 *  Until a scan has started, no run says that it owns the workspace. A second change in that moment would neither stop the
 *  scan of the older member set nor get one of its own, and the workspace would end without a map of its members.
 *  Not re-entrant (keyed-queue.mjs): the routes and Ask's card take the turn, nothing in here does. */
const turns = createKeyedQueue();
const workspaceTurn = (id, fn) => turns.run(id, fn);

// ---------------------------------------------------------------------------
// Workspace registry: a named set of 2+ onboarded git repos with one editable
// interconnection description. Thin delegation to src/core/workspaces.mjs (which
// owns validation + persistence); the route maps err.code -> HTTP exactly like
// /api/projects + /api/workflows. The :id is the workspaceKey, validated against
// WORKSPACE_KEY_RE before any disk touch (a stale/crafted id reads as 404).
// ---------------------------------------------------------------------------
/** The automatic re-scan run (autoRescan: started after a member change) that still owns a
 *  workspace, or null — a paused one included (it resumes into the workspace). The page's loader
 *  follows it after a reload, and shows a paused one as paused: its rescan-paused frame is gone. */
function liveAutoRescan(id) {
  for (const r of ctx.runs.values()) if (r.workspaceId === id && r.autoRescan && ownsWorkspaceTarget(r)) return r;
  return null;
}

/** A run that owns this workspace blocks a member change: in THIS process any active run or a
 *  paused Workspace scan (ownsWorkspaceTarget) — except an automatic re-scan, which the change
 *  supersedes (supersedeRescans) — and any active run another live process (the CLI) owns: its
 *  metrics / policy home must not move under it. A crashed owner's row is reconciled first. */
function workspaceMembersBusy(id) {
  if ([...ctx.runs.values()].some((r) => r.workspaceId === id && !r.autoRescan && ownsWorkspaceTarget(r))) return true;
  const liveIds = [...ctx.runs.values()].flatMap((r) => [r.id, r.pipelineId]).filter(Boolean);
  try { reconcileStaleRunning({ liveIds: ctx.liveRunIds() }); } catch { /* best-effort */ }
  return foreignActiveWorkspaceRuns(id, { liveIds }).length > 0;
}

/** A resumed run gets a new entry (and runId): when the entry it resumes was an automatic
 *  re-scan, tag it again — the members route still supersedes it rather than refusing, and its
 *  end still reports to the workspace page — and tell the page to follow the new run. */
function markResumedRescan(entry) {
  const was = [...ctx.runs.values()].some((e) => e !== entry && e.pipelineId && e.pipelineId === entry.pipelineId && e.autoRescan && !e.superseded);
  if (!was) return;
  entry.autoRescan = true;
  ctx.broadcast({ type: 'workspaces-changed', action: 'rescan-resumed', workspaceId: entry.workspaceId, runId: entry.id });
}

/** Stop the automatic re-scan still owning a workspace: its member set is out of date.
 *  Awaited: a PAUSED re-scan settles only when its teardown ends, and until then it still
 *  owns the workspace — the new re-scan would be refused. */
async function supersedeRescans(id) {
  const stops = [];
  for (const r of ctx.runs.values()) {
    if (r.workspaceId !== id || !r.autoRescan || !ownsWorkspaceTarget(r)) continue;
    r.superseded = true;
    // Why: A stop that fails must not fail the member change: that is stored already.
    stops.push(ctx.stopRun(r.id, 'worca').catch(() => { /* best-effort: its save refuses a changed set anyway */ }));
  }
  // Why: Awaited: a paused re-scan owns the workspace until its stop ends; the new one would be refused.
  await Promise.all(stops);
}

/** A re-scan the server starts itself, nobody's request behind it (autoRescan, src/core/workspace-map/start.mjs). */
const startAutoRescan = (ws, opts) => scanStarter.autoRescan(ws, opts);

/** The re-scan worca recommends for removing `projectPath` (src/core/workspaces.mjs
 *  memberRemoveImpact over the map as stored now). A live automatic re-scan this change would
 *  replace (supersedeRescans) raises it: the earlier change still needs its re-scan. A just-resumed
 *  partial run still reads 'wf_default' until _resume() restores its workflowId, so for that moment
 *  it counts as 'full' — the safe direction (it recommends more, never less). Throws
 *  removeWorkspaceMember's own coded refusals. `git`: a memoGitProbe shared with the removal. */
function removeRecommendation(id, projectPath, git) {
  const auto = liveAutoRescan(id);
  const pendingRescan = !auto ? null : capabilitiesOf(auto.orch?.workflowId).startsFromStoredMap ? 'partial' : 'full';
  return removeImpactFor(id, projectPath, { pendingRescan, ...(git ? { git } : {}) });
}

/** A removal re-scanned with 'none' against a 'full' recommendation can leave the map short: a
 *  member it never covered, or an earlier change's re-scan this one stopped (supersedeRescans).
 *  The pruned notice says so (rescan.note) — the pick stands. */
function prunedNote(rec) {
  const s = (rec && rec.signals) || {};
  if (s.uncovered && s.uncovered.length) return `The map still does not cover ${s.uncovered.join(', ')}.`;
  if (s.pendingRescan) return 'The re-scan for an earlier member change was stopped, so the map may be missing what it changed.';
  return null;
}

/**
 * After a member change (the members route and Ask's workspace card): discover the added
 * members' metrics / policy branches (so the Team tab and the homes read them at once), stop an
 * automatic re-scan of the old set, and re-scan as asked — 'full' (every member: graphs, map, description), 'partial' (wf_workspace_resynth: the
 * synthesis rewritten from the stored, pruned map) or 'none' (the pruned map stands). Adds are
 * always 'full'. A 'partial' whose stored map does not cover exactly the members (resynthBlocker)
 * runs 'full' instead, with a `note` saying why — decided HERE, before launch, so a partial run that
 * cannot work never starts (its seed would pause it, and a paused one owns the workspace).
 * Runs build their own graphs per member worktree from the registry at start. `seedPick`: see startAutoRescan.
 * @returns {Promise<{mode:'none'|'partial'|'full', runId?:string, skipped?:string, needsModel?:boolean, note?:string}>}
 */
async function afterMembersChanged(workspace, added = [], { rescan = 'full', seedPick = false } = {}) {
  // Why: Keep both catches: a failed discovery that nobody handles ends the whole server.
  for (const dir of added) {
    if (getProjectByPath(dir)?.vcs === 'none') continue;   // P5: a Folder member has no origin of its own (nested in a repository it would take that one's)
    // Why: Nobody awaits these two: without a catch, a failed discovery ends the server.
    discoverProject(dir, { force: true }).then(() => ctx.emitChanged('team-metrics-changed', 'discovered')).catch(() => { /* retried hourly */ });
    discoverPolicy(dir, { force: true }).then(() => ctx.emitChanged('team-policy-changed', 'discovered')).catch(() => { /* retried hourly */ });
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

// ---------------------------------------------------------------------------
// Workspace scan (wf_workspace_scan): a regular pipeline run over a workspace target that may
// not exist yet. The routes validate, then the starter (src/core/workspace-map/start.mjs) checks
// that nothing owns the set and asks startRun for the run.
// ---------------------------------------------------------------------------
const scanStarter = createScanStarter({
  runs: ctx.runs, listModels, mockMode: (...a) => ctx.serverMockMode(...a),
  // `starter` is the request of the person who asked, none for a re-scan the server starts itself.
  startRun: ({ body, workspaceScan, starter }) => ctx.startRun(body, { caller: resolveIdentity(starter ?? {}), scan: workspaceScan }),
});
const { ownsWorkspaceTarget } = scanStarter;

/**
 * Refuse a detached Claude job (workspace scan, agent generation) up front when
 * the CLI is signed out (preflight probeClaudeAuth): otherwise it starts and its
 * first agent dies ~30 s in with "Not logged in". Only a definite 'signed-out'
 * refuses — mock, an auth env var, or an unknown answer (an older CLI) all pass.
 * Sends the 409 and returns true when it refused.
 */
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
