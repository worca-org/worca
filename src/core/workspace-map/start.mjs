// src/core/workspace-map/start.mjs
// Starting a Workspace scan (wf_workspace_scan, or the re-synthesis of a stored map): a regular pipeline
// run over a workspace that may not exist yet. The routes validate, then start() asks the server for the
// run; the run harness creates or updates the workspace when it ends done (workspace-scan-run.mjs).
import { basename } from 'node:path';
import { errText } from '../../shared/error-text.mjs';
import { LIVE_SET } from '../../shared/run-status.mjs';
import { configuredClaudeBin } from '../cli-resolve.mjs';
import { modelHasBaseUrlRouting } from '../config.mjs';
import { WORKSPACE_RESYNTH_WORKFLOW_ID, WORKSPACE_SCAN_DEFAULT_MODELS, WORKSPACE_SCAN_WORKFLOW_ID, capabilitiesOf } from '../graph/builtin-workflows.mjs';
import { jobScanModels, modelForJob, resolveJobModel, roleAuthState } from '../model-roles.mjs';
import { CLAUDE_SIGNED_OUT_MESSAGE, probeClaudeAuth } from '../preflight.mjs';
import { resolveRunEngine } from '../settings-cascade.mjs';
import { workspaceScanModels } from '../settings.mjs';
import { projectKey } from '../store.mjs';
import { scanEngineFor, scanModelsForScan } from '../workspace-scan-engine.mjs';
import { pickEngine, scanRunPrompt, scanRunTitle } from '../workspace-scan-run.mjs';
import { rootsHash, scanMemberProblems, setWorkspaceScanPick, workspaceSetHash } from '../workspaces.mjs';

/** The run's primary member: the lowest projectKey — the run start sorts members the same way,
 *  and the run resolves its models against THIS member's catalog. checkNewWorkspace returns the
 *  paths in request order, so never take [0]. */
export function primaryMemberOf(paths) {
  return [...paths].sort((x, y) => { const a = projectKey(x), b = projectKey(y); return a < b ? -1 : a > b ? 1 : 0; })[0];
}

/** The 8-hex roots hash of the set a run's workspace spans: the stored workspace's CURRENT members
 *  (its id keeps the hash of the set it was created over — members can change since), else the
 *  hash its id ends in (workspaces.mjs workspaceKey; a first scan's workspace does not exist yet). */
const setHashOf = (id) => workspaceSetHash(id) ?? String(id).slice(-8);

/** A run entry that still owns its workspace target: any ACTIVE run (no workflowId test — a
 *  just-resumed entry reads `wf_default` until resume() restores it), or a PAUSED Workspace scan
 *  (it resumes into the target and saves it when done; its entry kept the workflowId it was built
 *  with). A paused ordinary run holds the target no more than it did before scans were runs: it
 *  blocks neither a re-scan nor a delete. */
function ownsWorkspaceTarget(r) {
  const s = String(r.status || '').toLowerCase();
  return LIVE_SET.has(s)
    || (s === 'paused' && capabilitiesOf(r.orch?.workflowId).readOnlyBranches);
}

/**
 * @param {{
 *   runs: Map<string, object>,   the live run entries
 *   startRun: (ask: {body: object, workspaceScan: object, starter: *}) => Promise<{status: number, body: object|null}>,
 *   listModels: (projectDir: string) => Promise<Array>,
 *   mockMode: () => boolean,     whether every run and Claude job is a mock one
 * }} deps `startRun` takes a run request, the scan's target set and whoever asked for it.
 */
export function createScanStarter({ runs, startRun, listModels, mockMode }) {
  /** Roots hashes and workspace ids of scans between their 409 check and their runs entry (a re-scan's workspace may have
   *  got other projects since the scan before it asked): the run start awaits
   *  several things (workflow + guardrail lookups, the team gate, the orchestrator build) before
   *  its entry exists, so a second tab's start in that window would otherwise pass the check too.
   *  Taken synchronously right after the check, dropped once the run start has answered — by then
   *  the entry exists. */
  const pendingScans = new Set();

  /** A run of this workspace or over this PROJECT SET that owns it, or a scan of the set still
   *  launching. For a first scan the set has no workspace (checkNewWorkspace refused a duplicate set),
   *  so any such run IS a scan, under any name; for a re-scan it is any active run of that workspace
   *  or a paused scan of it. */
  function liveOverSet(id, projectPaths) {
    const hash = rootsHash(projectPaths);
    if (pendingScans.has(hash) || pendingScans.has(id)) return true;
    return [...runs.values()].some((r) => r.kind === 'workspace-run' && typeof r.workspaceId === 'string'
      && ownsWorkspaceTarget(r) && (r.workspaceId === id || setHashOf(r.workspaceId) === hash));
  }

  /** The scan's models: the request's pick, else the workspace's stored pick (source
   *  'workspace' — captured at creation, reused by auto re-scans), else Settings › Runs › Workspaces,
   *  else the defaults (only when a known catalog offers the default) — checked against the primary
   *  member's catalog. Throws on a bad explicit pick (400) or when no model is available.
   *  A RE-SCAN with no usable stored pick (legacy, created pick-less, or its model left the catalog) runs
   *  silently only when the Everyday tasks role covers it; else the marker { needsModel: true, models }
   *  asks the user. An explicit body.models always wins (the prompted client sends one; API/CLI callers can
   *  still force a pick). */
  async function scanModelsFor(body, projectPaths, workspace = null, engine = 'claude') {
    return scanModelsForScan({ body, projectPaths, workspace, engine }, {
      listModels, primaryMemberOf, workspaceScanModels, modelForJob, resolveJobModel, jobScanModels,
      defaults: WORKSPACE_SCAN_DEFAULT_MODELS, claudeAuth: roleAuthState(),
    });
  }

  /**
   * Start one scan through the ONE run start. The body names no source or feature branch: every member
   * runs from its default branch on a run-owned `worca-cc/…` branch, which teardown deletes. The live
   * check and the reservation are the first two statements, with NO await between them: a second start
   * for the same set, arriving while this one is still inside the run start's awaits, finds the
   * reservation and gets 409. `starter` goes to the run start unread: it says who the run is recorded
   * and billed under.
   * @param {{id: string, name: string, projectPaths: string[], rescan?: boolean, models?: object, workflowId?: string,
   *   engine?: string, allowUnguardedEngine?: boolean}} target
   * @param {{mock?: boolean, starter?: *}} [by]
   * @returns {Promise<{status: number, body: object|null}>}
   */
  async function start({ id, name, projectPaths, rescan, models, workflowId = WORKSPACE_SCAN_WORKFLOW_ID, engine = 'claude', allowUnguardedEngine = false }, { mock = false, starter } = {}) {
    if (liveOverSet(id, projectPaths)) {
      return { status: 409, body: { error: rescan ? 'a live run exists for this workspace' : 'a scan of this project set is already running' } };
    }
    const held = [rootsHash(projectPaths), id];
    for (const key of held) pendingScans.add(key);
    try {
      const partial = workflowId === WORKSPACE_RESYNTH_WORKFLOW_ID;
      return await startRun({
        body: {
          workspaceId: id,
          prompt: scanRunPrompt({ name, projectNames: projectPaths.map((p) => basename(p)), rescan, partial }),
          title: scanRunTitle(name, { partial }),
          workflowId,
          guardrailsId: 'normal',
          engine,
          ...(allowUnguardedEngine === true ? { allowUnguardedEngine: true } : {}),
          ...(mock ? { mock: true } : {}),
        },
        workspaceScan: { id, name, projectPaths, description: '', models },   // no description: the scan's agents get no Workspace Context
        starter,
      });
    } finally {
      for (const key of held) pendingScans.delete(key);
    }
  }

  /**
   * Start a re-scan of a workspace from inside the server, through the same start as
   * POST /api/workspaces/:id/scan, and tag its run as automatic. A workspace the
   * scan cannot read (a member that is not its own repository with a commit), a scan model that
   * no longer fits, or a signed-out CLI skips it with the reason — the page offers Re-scan.
   * { needsModel: true } when the workspace has no usable stored pick (the page asks the user), unless `seedPick`
   * (Ask's create card): a never-picked workspace then scans on Settings/defaults, saved as its pick.
   * @returns {Promise<{runId:string}|{skipped:string, engineRefused?:object}|{needsModel:boolean}>}
   */
  async function autoRescan(ws, { workflowId = WORKSPACE_SCAN_WORKFLOW_ID, seedPick = false } = {}) {
    const problems = await scanMemberProblems(ws.projectPaths);
    if (problems.length) return { skipped: `read-only workspace scan: ${problems.join('; ')}` };
    let models; let engine;
    try {
      const picked = scanEngineFor({}, { workspace: ws, settingsPick: workspaceScanModels(), runEngineDefault: () => resolveRunEngine({ workspace: true }).engine });
      if (picked.error) return { skipped: picked.error };
      engine = picked.engine;
      models = await scanModelsFor({}, ws.projectPaths, ws, engine);
      if (models && models.needsModel && seedPick && !ws.scanModels) {   // a needsModel seed is never stored: it asks below
        const seed = await scanModelsFor({}, ws.projectPaths, null, engine);
        if (!seed.needsModel) await setWorkspaceScanPick(ws.id, seed);
        models = seed;
      }
    } catch (err) { return { skipped: errText(err) }; }
    if (models && models.needsModel) return { needsModel: true };   // legacy, or its model left the catalog: the page asks
    if (models && models.refusal) return { skipped: models.refusal.message };
    if (engine === 'claude' && !(models && modelHasBaseUrlRouting(models.scanModel))) {
      const { state } = await probeClaudeAuth({ bin: configuredClaudeBin(), mock: mockMode() });
      if (state === 'signed-out') return { skipped: CLAUDE_SIGNED_OUT_MESSAGE };
    }
    const out = await start({
      id: ws.id, name: ws.name, projectPaths: ws.projectPaths, rescan: true, models, workflowId, engine,
      allowUnguardedEngine: ws.scanModels?.allowUnguardedEngine === true && pickEngine(ws.scanModels) === engine,
    });
    const runId = out.body && out.body.runId;
    const entry = runId ? runs.get(runId) : null;
    if (!entry) {
      return {
        skipped: (out.body && out.body.error) || `the re-scan could not start (HTTP ${out.status})`,
        ...(out.status === 409 && out.body?.code === 'engine-refused' ? { engineRefused: { overridable: out.body.overridable === true, engines: out.body.engines || [] } } : {}),
      };
    }
    entry.autoRescan = true;
    return { runId };
  }

  return { start, autoRescan, ownsWorkspaceTarget, scanModelsFor };
}
