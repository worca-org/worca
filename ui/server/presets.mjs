// ui/server/presets.mjs — run presets: the scope one belongs to, what would refuse it here, and the setup of a run.
import { createOrchestratorFor } from '../../src/core/engine-select.mjs';
import { projectDirForKey } from '../../src/core/run-resume.mjs';
import { parseRunOverlay, OVERLAY_ERRORS } from '../../src/core/run-overlay.mjs';
import { completeSnapshot } from '../../src/core/run-presets-check.mjs';
import { setupFromBody, PRESET_LIMITS } from '../../src/shared/run-presets.mjs';
import { listModels } from '../../src/core/config.mjs';
import { engineRefusalFor } from '../../src/shared/engine-switch.mjs';
import { readGuardrailSet, defaultGuardrailSetId } from '../../src/core/guardrail-store.mjs';
import { assertRunnableWorkflow, resolveGraph } from '../../src/core/workflows.mjs';
import { loadAgentRegistry } from '../../src/core/agent-registry.mjs';
import { readWorkspace, WORKSPACE_KEY_RE, workspaceMembers, memberWorkMode } from '../../src/core/workspaces.mjs';
import { DEFAULT_WORKFLOW_ID, capabilitiesOf } from '../../src/core/graph/builtin-workflows.mjs';
import { projectKey } from '../../src/core/store.mjs';
import { runEngineOpts } from './run-start-body.mjs';

export function createPresets(ctx) {
// ---------------------------------------------------------------------------
// Run presets (docs/run-presets.md, #712): named New run setups in SQLite (run_presets). Per person on a
// shared deployment (askViewer): another owner's preset answers 404, as Ask threads do. A saved setup is full picks — snapshotFor resolves the
// graph for the basis target and fills every agent node and loop — so a later project change never
// changes what a preset runs. presetRefusals is the ONE check (pick time here, start time in startRun).
// ---------------------------------------------------------------------------
const PRESET_STATUS = { BAD_PRESET: 400, DUPLICATE: 409, NOT_FOUND: 404, NO_RUN_SETUP: 409 };
function sendPresetError(res, err) {
  const status = PRESET_STATUS[err && err.code] || 500;
  res.status(status).json({ error: status === 500 ? 'could not save the preset' : err.message,
    ...(err && err.code === 'NO_RUN_SETUP' ? { code: 'no-run-setup' } : {}) });
  if (status === 500) console.error('[presets]', err);
}
const presetBad = (message) => Object.assign(new Error(message), { code: 'BAD_PRESET' });

/** The engine a setup runs on a target ('claude' when none), or throws BAD_PRESET with runEngineOpts' message. */
function presetEngineOf(setup, target) {
  const r = runEngineOpts(setup, target.workspaceId ? { workspace: true } : { projectDir: target.projectDir || '' });
  if (r.error) throw presetBad(r.error);
  return r.opts || {};
}

/** A request's scope { kind, ref } from { kind, projectDir | workspaceId }; null when the target is unknown. */
async function presetScopeOf(raw) {
  if (!raw || raw.kind === undefined || raw.kind === 'global') return { kind: 'global', ref: null };
  if (raw.kind === 'project') {
    const dir = ctx.resolveProjectDir(raw.projectDir);
    const project = await ctx.registeredProjectForDir(dir);
    return project ? { kind: 'project', ref: projectKey(project.path) } : null;   // not of `dir`: another spelling has another key
  }
  if (raw.kind === 'workspace') {
    const id = String(raw.workspaceId || '');
    return WORKSPACE_KEY_RE.test(id) && (await readWorkspace(id)) ? { kind: 'workspace', ref: id } : null;
  }
  return null;
}
async function presetScopeExists(scope) {
  if (scope.kind === 'project') return !!(await projectDirForKey(scope.ref));
  if (scope.kind === 'workspace') return !!(await readWorkspace(scope.ref));
  return true;
}

/** The engine gate's early refusal for a setup on a target, without starting anything (pick-time check only). */
async function presetEngineRefusal(setup, target, runEngine) {
  const overlay = setup.overlay && typeof setup.overlay === 'object' ? setup.overlay : null;
  const base = { prompt: 'probe', agentsDir: ctx.AGENTS_DIR, workflowId: setup.workflowId || DEFAULT_WORKFLOW_ID, guardrailsId: setup.guardrailsId || defaultGuardrailSetId(), claude: { mock: !!setup.mock, ...runEngine }, ...(overlay ? { overlay } : {}) };
  const id = target.workspaceId;
  const members = id ? (await workspaceMembers(id)) || [] : null;
  if (members && !members.length) return null;   // a workspace that is gone runs on no engine: a pinned preset names it already
  const probe = await createOrchestratorFor(members
    ? { ...base, workspace: { id, key: id, name: id, projects: members.map((m) => ({ projectKey: m.projectKey, projectName: m.name, projectDir: m.projectDir, workMode: memberWorkMode(m.projectDir) })) } }
    : { ...base, projectDir: target.projectDir });
  const refusal = await probe.engineStartRefusal();
  return refusal ? engineRefusalFor(refusal.error, 'ui') : null;
}

/** The check context for a target ({ projectDir } | { workspaceId }). probeEngine only on pick: at start the handler's own gate runs. */
async function presetCheckCtx(scope, target, setup, { probeEngine }) {
  const t = target.workspaceId ? { workspaceId: target.workspaceId } : { projectDir: ctx.resolveProjectDir(target.projectDir) || '' };
  let runEngine = {};
  let engineError = null;
  try { runEngine = presetEngineOf(setup, t); } catch (e) { engineError = e.message; }
  return {
    scope, scopeExists: presetScopeExists,
    models: await listModels(t.workspaceId ? '' : t.projectDir),
    engine: runEngine.engine || 'claude',
    assertWorkflow: (id) => assertRunnableWorkflow(id),
    guardrailExists: async (id) => !!(await readGuardrailSet(id)),
    defaultGuardrailsId: defaultGuardrailSetId,
    engineRefusal: engineError ? async () => engineError
      // Same rule as the start gate: probed whatever the engine (a step may be pinned to another harness).
      : probeEngine && (t.workspaceId || t.projectDir) ? () => presetEngineRefusal(setup, t, runEngine) : null,
  };
}

/** Full picks: resolve the graph for the basis target and fill every agent node and loop (D2). */
async function snapshotFor(setup, basis) {
  const wf = setup.workflowId || DEFAULT_WORKFLOW_ID;
  const parsed = setup.overlay === undefined || setup.overlay === null ? { overlay: null } : parseRunOverlay(setup.overlay);
  if (parsed.error) throw presetBad(parsed.error);
  if (capabilitiesOf(wf).decidesTopology) {
    if (parsed.overlay) throw presetBad(OVERLAY_ERRORS.auto);
    return { ...setup, overlay: undefined };
  }
  const ws = basis.workspaceId && WORKSPACE_KEY_RE.test(String(basis.workspaceId)) ? await readWorkspace(basis.workspaceId) : null;
  const dir = ws ? ((await workspaceMembers(ws.id)) || [])[0]?.projectDir || null : ctx.resolveProjectDir(basis.projectDir) || null;
  const runEngine = presetEngineOf(setup, ws ? { workspaceId: ws.id } : { projectDir: dir || '' });
  const resolved = await resolveGraph(dir, wf, loadAgentRegistry(ctx.AGENTS_DIR), ctx.AGENTS_DIR, {
    engine: runEngine.engine || 'claude', isWorkspace: !!ws, ...(parsed.overlay ? { overlay: parsed.overlay } : {}),
  });
  return completeSnapshot({ ...setup, overlay: parsed.overlay || undefined }, resolved);
}

/** The run's setup for pipelines.run_setup (v62): the normalized body's preset keys as full picks for the run's own target
 *  (none: a No-project run's global setup, no branch keys) — what Save setup as preset stores. Never blocks a start: a failure or > 32 KB keeps nothing. */
async function runSetupOf(normalized, basis) {
  try {
    const setup = setupFromBody(normalized, { scope: basis.workspaceId ? 'workspace' : basis.projectDir ? 'project' : 'global' });
    const json = JSON.stringify(await snapshotFor(setup, basis));
    return Buffer.byteLength(json) <= PRESET_LIMITS.setupBytes ? json : null;
  } catch (err) {
    // Why: A setup that cannot be kept must not stop the start of the run.
    console.warn('[presets] run setup not kept:', err && err.message);
    return null;
  }
}

return { sendPresetError, presetScopeOf, presetCheckCtx, snapshotFor, runSetupOf };
}
