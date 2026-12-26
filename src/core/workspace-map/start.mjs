import { basename } from 'node:path';
import { errText } from '../../shared/error-text.mjs';
import { LIVE_SET } from '../../shared/run-status.mjs';
import { configuredClaudeBin } from '../cli-resolve.mjs';
import { modelHasBaseUrlRouting } from '../config.mjs';
import { WORKSPACE_SCAN_DEFAULT_MODELS, WORKSPACE_SCAN_WORKFLOW_ID, capabilitiesOf } from '../graph/builtin-workflows.mjs';
import { jobScanModels, modelForJob, resolveJobModel, roleAuthState } from '../model-roles.mjs';
import { CLAUDE_SIGNED_OUT_MESSAGE, probeClaudeAuth } from '../preflight.mjs';
import { resolveRunEngine } from '../settings-cascade.mjs';
import { workspaceScanModels } from '../settings.mjs';
import { projectKey } from '../store.mjs';
import { scanEngineFor, scanModelsForScan } from '../workspace-scan-engine.mjs';
import { pickEngine, scanRunPrompt, scanRunTitle } from '../workspace-scan-run.mjs';
import { rootsHash, scanMemberProblems, setWorkspaceScanPick, workspaceSetHash } from '../workspaces.mjs';

// Why: The run uses the member with the lowest key; any other one checks the models of another project.
export function primaryMemberOf(paths) {
  return [...paths].sort((x, y) => { const a = projectKey(x), b = projectKey(y); return a < b ? -1 : a > b ? 1 : 0; })[0];
}

// Why: The id keeps the hash of its first project set: a live run would hold back scans of that old set.
const setHashOf = (id) => workspaceSetHash(id) ?? String(id).slice(-8);

function ownsWorkspaceTarget(r) {
  const s = String(r.status || '').toLowerCase();
  return LIVE_SET.has(s)
    || (s === 'paused' && capabilitiesOf(r.orch?.workflowId).readOnlyBranches);
}

export function createScanStarter({ runs, startRun, listModels, mockMode }) {
  const pendingScans = new Set();

  function liveOverSet(id, projectPaths) {
    const hash = rootsHash(projectPaths);
    if (pendingScans.has(hash) || pendingScans.has(id)) return true;
    return [...runs.values()].some((r) => r.kind === 'workspace-run' && typeof r.workspaceId === 'string'
      && ownsWorkspaceTarget(r) && (r.workspaceId === id || setHashOf(r.workspaceId) === hash));
  }

  async function scanModelsFor(body, projectPaths, workspace = null, engine = 'claude') {
    return scanModelsForScan({ body, projectPaths, workspace, engine }, {
      listModels, primaryMemberOf, workspaceScanModels, modelForJob, resolveJobModel, jobScanModels,
      defaults: WORKSPACE_SCAN_DEFAULT_MODELS, claudeAuth: roleAuthState(),
    });
  }

  async function start({ id, name, projectPaths, rescan, models, workflowId = WORKSPACE_SCAN_WORKFLOW_ID, engine = 'claude', allowUnguardedEngine = false }, { mock = false, starter } = {}) {
    if (liveOverSet(id, projectPaths)) {
      return { status: 409, body: { error: rescan ? 'a live run exists for this workspace' : 'a scan of this project set is already running' } };
    }
    const held = [rootsHash(projectPaths), id];
    for (const key of held) pendingScans.add(key);
    try {
      const partial = capabilitiesOf(workflowId).startsFromStoredMap;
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
        workspaceScan: { id, name, projectPaths, description: '', models },
        starter,
      });
    } finally {
      for (const key of held) pendingScans.delete(key);
    }
  }

  async function autoRescan(ws, { workflowId = WORKSPACE_SCAN_WORKFLOW_ID, seedPick = false } = {}) {
    const problems = await scanMemberProblems(ws.projectPaths);
    if (problems.length) return { skipped: `read-only workspace scan: ${problems.join('; ')}` };
    let models; let engine;
    try {
      const picked = scanEngineFor({}, { workspace: ws, settingsPick: workspaceScanModels(), runEngineDefault: () => resolveRunEngine({ workspace: true }).engine });
      if (picked.error) return { skipped: picked.error };
      engine = picked.engine;
      models = await scanModelsFor({}, ws.projectPaths, ws, engine);
      if (models && models.needsModel && seedPick && !ws.scanModels) {
        const seed = await scanModelsFor({}, ws.projectPaths, null, engine);
        if (!seed.needsModel) await setWorkspaceScanPick(ws.id, seed);
        models = seed;
      }
    } catch (err) { return { skipped: errText(err) }; }
    if (models && models.needsModel) return { needsModel: true };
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
