import { ActionConfigError, memberAliases, normalizeStacks } from '../../../src/core/actions/model.mjs';
import { listModels, modelHasBaseUrlRouting, readProjectActions } from '../../../src/core/config.mjs';
import { resetWorkspaceGuideIfNoWorkspaces } from '../../../src/core/onboarding.mjs';
import { capabilitiesOf } from '../../../src/core/graph/builtin-workflows.mjs';
import { cancelForTarget } from '../../../src/core/scheduler.mjs';
import { assertWorkspaceScanInput, workspaceScanModels } from '../../../src/core/settings.mjs';
import { createWorkspaceWithHomes, scanSignInMessage, pickEngine } from '../../../src/core/workspace-scan-run.mjs';
import { scanEngineFor } from '../../../src/core/workspace-scan-engine.mjs';
import { primaryMemberOf } from '../../../src/core/workspace-map/start.mjs';
import { resolveRunEngine } from '../../../src/core/settings-cascade.mjs';
import { engineLabel } from '../../../src/shared/engine-switch.mjs';
import { RESCAN_CHOICES, WORKSPACE_KEY_RE, addWorkspaceManualEdge, addWorkspaceMembers, checkNewWorkspace, deleteWorkspace, listWorkspaces, memoGitProbe, readWorkspace, readWorkspaceMap, readWorkspaceStacks, recordScanConsent, regenerateWorkspaceDescription, removeWorkspaceManualEdge, removeWorkspaceMember, scanMemberProblems, setWorkspaceEdgeState, setWorkspaceScanPick, updateWorkspace, updateWorkspaceStacks, workspaceMembers } from '../../../src/core/workspaces.mjs';
import { effectiveEdges } from '../../../src/shared/workspace-map/overrides.mjs';
import { workspacePrView } from '../../../src/core/pr-auto.mjs';
import { writeWorkspaceSettings } from '../../../src/core/workspace-settings.mjs';
import { errText } from '../../../src/shared/error-text.mjs';
import { badRequest, optBool, sendError, sendMapped } from '../http.mjs';
export function register(app, ctx) {
function workspaceErrorStatus(code) {
  if (code === 'DUPLICATE_NAME' || code === 'DUPLICATE_SET') return 409;
  if (code === 'RETAINED_WORKTREE') return 409;
  if (code === 'NOT_FOUND') return 404;
  if (code === 'BAD_REQUEST') return 400;
  if (code === 'GIT_MISSING') return 409;
  return 500;
}

function workspaceFail(res, err) {
  return sendMapped(res, err, workspaceErrorStatus(err && err.code), err?.code === 'GIT_MISSING' ? { code: 'GIT_MISSING' } : {});
}

const memberActionsOf = (members) =>
  Object.fromEntries(members.map((m) => [m.projectKey, readProjectActions(m.projectKey).actions.map(({ id, kind }) => ({ id, kind }))]));

app.get('/api/workspaces/:id/actions', async (req, res) => {
  if (!WORKSPACE_KEY_RE.test(req.params.id)) return res.status(404).json({ error: 'workspace not found', code: 'NOT_FOUND' });
  const members = await workspaceMembers(req.params.id);
  if (!members) return res.status(404).json({ error: 'workspace not found', code: 'NOT_FOUND' });
  const aliases = memberAliases(members);
  res.json({ stacks: readWorkspaceStacks(req.params.id),
    members: members.map((m) => ({ projectKey: m.projectKey, name: m.name, alias: aliases[m.projectKey],
      actions: readProjectActions(m.projectKey).actions.map(({ id, label, kind }) => ({ id, label, kind })) })) });
});

app.put('/api/workspaces/:id/actions', async (req, res) => {
  if (ctx.agentMayBeCaller(req)) return ctx.refuseAgentCaller(res);
  if (!WORKSPACE_KEY_RE.test(req.params.id)) return res.status(404).json({ error: 'workspace not found', code: 'NOT_FOUND' });
  const members = await workspaceMembers(req.params.id);
  if (!members) return res.status(404).json({ error: 'workspace not found', code: 'NOT_FOUND' });
  try {
    const { stacks } = normalizeStacks(req.body || {}, { memberActions: memberActionsOf(members) });
    res.json({ stacks: await updateWorkspaceStacks(req.params.id, stacks) });
  } catch (e) {
    if (e instanceof ActionConfigError) return res.status(400).json({ error: e.message, code: 'BAD_REQUEST', field: e.field });
    if (e?.code === 'NOT_FOUND') return res.status(404).json({ error: e.message, code: 'NOT_FOUND' });
    sendError(res, e);
  }
});
app.get('/api/workspaces/:id/settings', async (req, res) => {
  const view = WORKSPACE_KEY_RE.test(req.params.id) ? await workspacePrView(req.params.id) : null;
  if (!view) return res.status(404).json({ error: 'workspace not found', code: 'NOT_FOUND' });
  res.json(view);
});

app.patch('/api/workspaces/:id/settings', async (req, res) => {
  if (ctx.agentMayBeCaller(req)) return ctx.refuseAgentCaller(res);
  const id = req.params.id;
  try {
    if (!WORKSPACE_KEY_RE.test(id)) return res.status(404).json({ error: 'workspace not found', code: 'NOT_FOUND' });
    writeWorkspaceSettings(id, req.body);
    ctx.emitChanged('workspaces-changed', 'settings');
    res.json(await workspacePrView(id));
  } catch (err) {
    sendMapped(res, err, err?.status || 500, err?.status === 404 ? { code: 'NOT_FOUND' } : {});
  }
});

function liveRescanOf(id) {
  const r = ctx.liveAutoRescan(id);
  if (!r) return null;
  const out = { runId: r.id, pipelineId: r.pipelineId || null, paused: String(r.status).toLowerCase() === 'paused' };
  return capabilitiesOf(r.orch?.workflowId).startsFromStoredMap ? { ...out, partial: true } : out;
}
const withRescan = (w) => { const rescan = w && liveRescanOf(w.id); return rescan ? { ...w, rescan } : w; };

app.get('/api/workspaces', async (_req, res) => {
  res.json({ workspaces: (await listWorkspaces()).map(withRescan) });
});

app.get('/api/workspaces/:id', async (req, res) => {
  const id = req.params.id;
  if (!WORKSPACE_KEY_RE.test(id)) return res.status(404).json({ error: 'workspace not found' });
  const workspace = await readWorkspace(id);
  if (!workspace) return res.status(404).json({ error: 'workspace not found' });
  res.json({ workspace: withRescan(workspace) });
});

app.post('/api/workspaces', async (req, res) => {
  const body = req.body || {};
  const projectPaths = Array.isArray(body.projectPaths)
    ? body.projectPaths.map((p) => ctx.resolveProjectDir(p)).filter(Boolean)
    : [];
  if (projectPaths.length < 2) return badRequest(res, 'a workspace needs at least 2 member projects');
  try {
    const { workspace, metricsHomeAuto } = await createWorkspaceWithHomes({
      name: body.name, projectPaths, description: body.description,
      metricsProject: body.metricsProject, policyProject: body.policyProject,
    });
    ctx.emitChanged('workspaces-changed', 'created');
    res.status(201).json({ workspace, metricsHomeAuto });
  } catch (err) {
    return workspaceFail(res, err);
  }
});

app.patch('/api/workspaces/:id', async (req, res) => {
  const id = req.params.id;
  if (!WORKSPACE_KEY_RE.test(id)) return res.status(404).json({ error: 'workspace not found' });
  const body = req.body || {};
  if ('projectPaths' in body || 'projectKeys' in body) {
    return badRequest(res, 'PATCH accepts only name/description/metricsProject/policyProject; change members with POST /api/workspaces/:id/members');
  }
  const patch = {};
  if (typeof body.name === 'string') patch.name = body.name;
  if (typeof body.description === 'string') patch.description = body.description;
  if ('metricsProject' in body) {
    if (body.metricsProject !== null && typeof body.metricsProject !== 'string') {
      return badRequest(res, 'metricsProject must be a member project path or null');
    }
    patch.metricsProject = body.metricsProject;
  }
  if ('policyProject' in body) {
    if (body.policyProject !== null && typeof body.policyProject !== 'string') {
      return badRequest(res, 'policyProject must be a member project path or null');
    }
    patch.policyProject = body.policyProject;
  }
  try {
    const workspace = await updateWorkspace(id, patch);
    if ('description' in patch || 'name' in patch) ctx.emitChanged('workspaces-changed', 'map');
    if ('metricsProject' in patch) ctx.emitChanged('workspaces-changed', 'metrics-home');
    if ('policyProject' in patch) { ctx.emitChanged('workspaces-changed', 'policy-home'); ctx.emitChanged('team-policy-changed', 'policy-home'); }
    res.json({ workspace });
  } catch (err) {
    return sendMapped(res, err, workspaceErrorStatus(err && err.code));
  }
});

app.get('/api/workspaces/:id/members/remove-impact', async (req, res) => {
  const id = req.params.id;
  if (!WORKSPACE_KEY_RE.test(id)) return res.status(404).json({ error: 'workspace not found' });
  const projectPath = typeof req.query.path === 'string' ? req.query.path : '';
  if (!projectPath) return badRequest(res, 'give path (the member project to remove)');
  try {
    res.json({ recommendation: await ctx.workspaceTurn(id, () => ctx.removeRecommendation(id, projectPath)) });
  } catch (err) {
    return workspaceFail(res, err);
  }
});

app.post('/api/workspaces/:id/members', (req, res) => ctx.workspaceTurn(req.params.id, () => changeMembers(req, res)));
async function changeMembers(req, res) {
  const id = req.params.id;
  if (!WORKSPACE_KEY_RE.test(id)) return res.status(404).json({ error: 'workspace not found' });
  const body = req.body || {};
  const adding = Array.isArray(body.add);
  const removing = typeof body.remove === 'string';
  if (adding === removing) return badRequest(res, 'give add (an array of project paths) or remove (one project path)');
  const asked = body.rescan === undefined || body.rescan === null ? null : body.rescan;
  if (asked !== null && !RESCAN_CHOICES.includes(asked)) return badRequest(res, `rescan must be one of ${RESCAN_CHOICES.join(', ')}`);
  if (adding && asked !== null && asked !== 'full') return badRequest(res, 'adding members always starts a full re-scan');
  if (ctx.workspaceMembersBusy(id)) return res.status(409).json({ error: 'cannot change the members of a workspace while a run or scan owns it' });
  try {
    const before = await readWorkspace(id);
    if (!before) return res.status(404).json({ error: 'workspace not found' });
    const git = memoGitProbe();
    const recommendation = removing ? ctx.removeRecommendation(id, body.remove, git) : null;
    const mode = adding ? 'full' : (asked ?? recommendation.level);
    if (mode === 'partial' && !recommendation.partialAvailable) {
      return badRequest(res, `a partial re-scan is not available: ${recommendation.reason} Choose none or full.`);
    }
    const workspace = adding
      ? await addWorkspaceMembers(id, body.add.map((p) => ctx.resolveProjectDir(p)).filter(Boolean))
      : await removeWorkspaceMember(id, body.remove, { git });
    let rescan = await ctx.afterMembersChanged(workspace, workspace.projectPaths.filter((p) => !before.projectPaths.includes(p)), { rescan: mode });
    const short = rescan.mode === 'none' ? ctx.prunedNote(recommendation) : null;
    if (short) rescan = { ...rescan, note: short };
    const clearedHomes = [
      ...(before.metricsProject && !workspace.metricsProject ? ['metrics'] : []),
      ...(before.policyProject && !workspace.policyProject ? ['policy'] : []),
    ];
    ctx.emitChanged('workspaces-changed', 'members');
    if (clearedHomes.includes('policy')) ctx.emitChanged('team-policy-changed', 'policy-home');
    res.json({ workspace, clearedHomes, rescan, ...(recommendation ? { recommendation } : {}) });
  } catch (err) {
    return workspaceFail(res, err);
  }
}

app.delete('/api/workspaces/:id', (req, res) => ctx.workspaceTurn(req.params.id, () => removeWorkspace(req, res)));
async function removeWorkspace(req, res) {
  const id = req.params.id;
  if (!WORKSPACE_KEY_RE.test(id)) return res.status(404).json({ error: 'workspace not found' });
  const live = [...ctx.runs.values()].some((r) => r.workspaceId === id && ctx.scanStarter.ownsWorkspaceTarget(r));
  if (live) return res.status(409).json({ error: 'cannot delete a workspace with a live run' });
  try {
    const report = await deleteWorkspace(id);
    try { if (cancelForTarget({ workspaceId: id })) ctx.emitChanged('schedules-changed', 'target-removed'); }
    catch (err) { console.error(`[worca-ui] schedule cleanup failed: ${err && err.message ? err.message : err}`); }
    // Why: The workspace is already gone: a failed settings write must not turn the delete into an error.
    try { if (await resetWorkspaceGuideIfNoWorkspaces()) ctx.emitChanged('onboarding-changed'); }
    catch (err) { console.error(`[worca-ui] workspace walkthrough reset failed: ${err && err.message ? err.message : err}`); }
    ctx.emitChanged('workspaces-changed', 'deleted');
    res.json({ ok: true, warnings: (report && report.warnings) || [] });
  } catch (err) {
    return sendMapped(res, err, workspaceErrorStatus(err && err.code));
  }
}

app.get('/api/workspaces/:id/map', async (req, res) => {
  const id = req.params.id;
  if (!WORKSPACE_KEY_RE.test(id)) return res.status(404).json({ error: 'workspace not found' });
  try {
    const data = await readWorkspaceMap(id);
    if (!data) return res.status(404).json({ error: 'workspace not found' });
    res.json({ ...data, edges: effectiveEdges(data.map, data.overrides) });
  } catch (err) {
    return workspaceFail(res, err);
  }
});

app.put('/api/workspaces/:id/map/edges/:edgeId', async (req, res) => {
  const id = req.params.id;
  if (!WORKSPACE_KEY_RE.test(id)) return res.status(404).json({ error: 'workspace not found' });
  const body = req.body || {};
  if (!Object.prototype.hasOwnProperty.call(body, 'state')) return badRequest(res, 'state must be "confirmed", "rejected" or null');
  try {
    const out = await setWorkspaceEdgeState(id, req.params.edgeId, body.state);
    ctx.emitChanged('workspaces-changed', 'map');
    res.json({ edge: out.edge, overrides: out.overrides, rerendered: out.rerendered, workspace: out.workspace });
  } catch (err) {
    return workspaceFail(res, err);
  }
});

app.post('/api/workspaces/:id/map/edges', async (req, res) => {
  const id = req.params.id;
  if (!WORKSPACE_KEY_RE.test(id)) return res.status(404).json({ error: 'workspace not found' });
  const body = req.body || {};
  try {
    const out = await addWorkspaceManualEdge(id, {
      from: body.from, to: body.to, kind: body.kind, display: body.display, detail: body.detail,
    });
    if (out.created) ctx.emitChanged('workspaces-changed', 'map');
    res.status(out.created ? 201 : 200)
      .json({ edge: out.edge, overrides: out.overrides, rerendered: out.rerendered, workspace: out.workspace });
  } catch (err) {
    return workspaceFail(res, err);
  }
});

app.delete('/api/workspaces/:id/map/edges/:edgeId', async (req, res) => {
  const id = req.params.id;
  if (!WORKSPACE_KEY_RE.test(id)) return res.status(404).json({ error: 'workspace not found' });
  try {
    const out = await removeWorkspaceManualEdge(id, req.params.edgeId);
    ctx.emitChanged('workspaces-changed', 'map');
    res.json({ ok: true, overrides: out.overrides, rerendered: out.rerendered, workspace: out.workspace });
  } catch (err) {
    return workspaceFail(res, err);
  }
});

app.post('/api/workspaces/:id/map/render', async (req, res) => {
  const id = req.params.id;
  if (!WORKSPACE_KEY_RE.test(id)) return res.status(404).json({ error: 'workspace not found' });
  try {
    const workspace = await regenerateWorkspaceDescription(id);
    ctx.emitChanged('workspaces-changed', 'map');
    res.json({ workspace });
  } catch (err) {
    return workspaceFail(res, err);
  }
});

async function refuseSignedOutScan(res, models) {
  if (models && models.refusal) { res.status(409).json({ code: models.refusal.code, error: models.refusal.message, role: models.refusal.role }); return true; }
  if (models && ((models.scanModel === null && !models.needsModel) || modelHasBaseUrlRouting(models.scanModel))) return false;
  return ctx.refuseSignedOutClaude(res, scanSignInMessage(models));
}

function scanEngineOf(body, workspace = null) {
  const wrong = optBool(body, 'allowUnguardedEngine');
  if (wrong) return { error: wrong };
  const picked = scanEngineFor(body, { workspace, settingsPick: workspaceScanModels(), runEngineDefault: () => resolveRunEngine({ workspace: true }).engine });
  if (picked.error) return { error: picked.error };
  const consent = body.allowUnguardedEngine === true && picked.engine !== 'claude';
  const asked = consent && body.models && typeof body.models === 'object' ? { ...body, models: { ...body.models, allowUnguardedEngine: true } } : body;
  return { engine: picked.engine, consent, body: asked };
}
const withConsent = (models, consent) => (consent === true && models && !models.needsModel && !models.refusal ? { ...models, allowUnguardedEngine: true } : models);
const needsModelText = (engine) => `No scan model is set for ${engineLabel(engine)}; choose one to scan.`;

app.post('/api/workspaces/scan', async (req, res) => {
  const body = req.body || {};
  const projectPaths = Array.isArray(body.projectPaths)
    ? body.projectPaths.map((p) => ctx.resolveProjectDir(p)).filter(Boolean)
    : [];
  if (projectPaths.length < 2) return badRequest(res, 'a workspace scan needs at least 2 member projects');
  let target;
  try {
    target = checkNewWorkspace({ name: body.name, projectPaths });
  } catch (err) {
    return sendMapped(res, err, workspaceErrorStatus(err && err.code));
  }
  const problems = await scanMemberProblems(target.projectPaths);
  if (problems.length) return badRequest(res, `read-only workspace scan: ${problems.join('; ')}`);
  const via = scanEngineOf(body);
  if (via.error) return badRequest(res, via.error);
  let models;
  try { models = await ctx.scanStarter.scanModelsFor(via.body, target.projectPaths, null, via.engine); }
  catch (err) { return badRequest(res, errText(err)); }
  models = withConsent(models, via.consent);
  if (models && models.needsModel) return res.status(428).json({ code: 'SCAN_MODEL_REQUIRED', engine: via.engine, error: needsModelText(via.engine) });
  if (via.engine === 'claude' && await refuseSignedOutScan(res, models)) return;
  const out = await ctx.scanStarter.start({ ...target, rescan: false, models, engine: via.engine, allowUnguardedEngine: via.consent },
    { mock: body.mock === true, starter: req });
  return res.status(out.status).json(out.body);
});

app.post('/api/workspaces/:id/scan', (req, res) => ctx.workspaceTurn(req.params.id, () => scanAgain(req, res)));
async function scanAgain(req, res) {
  const id = req.params.id;
  if (!WORKSPACE_KEY_RE.test(id)) return res.status(404).json({ error: 'workspace not found' });
  const ws = await readWorkspace(id);
  if (!ws) return res.status(404).json({ error: 'workspace not found' });
  const problems = await scanMemberProblems(ws.projectPaths);
  if (problems.length) return badRequest(res, `read-only workspace scan: ${problems.join('; ')}`);
  const via = scanEngineOf(req.body || {}, ws);
  if (via.error) return badRequest(res, via.error);
  const { engine } = via;
  let models;
  try { models = await ctx.scanStarter.scanModelsFor(via.body, ws.projectPaths, ws, engine); }
  catch (err) { return badRequest(res, errText(err)); }
  models = withConsent(models, via.consent);
  if (engine === 'claude' && await refuseSignedOutScan(res, models)) return;
  if (models && models.needsModel) {
    return res.status(428).json({
      code: 'SCAN_MODEL_REQUIRED', engine, workspace: ws,
      error: engine === 'claude' ? 'This workspace has no scan model saved (or the saved model is no longer available); choose one to scan.' : needsModelText(engine),
    });
  }
  // Why: Consent holds for one engine: used for another, that engine would run without the guardrails unasked.
  const stored = ws.scanModels && ws.scanModels.allowUnguardedEngine === true && pickEngine(ws.scanModels) === engine;
  const scanOpts = { id: ws.id, name: ws.name, projectPaths: ws.projectPaths, rescan: true, models, engine, allowUnguardedEngine: via.consent || stored };
  // Why: Consent is stored only once the scan has started: a refused start
  // must not lift the guardrails for later scans.
  const keepConsent = async () => {
    if (via.consent && !stored && !models.replacesPick && models.source !== 'explicit' && ws.scanModels && pickEngine(ws.scanModels) === engine) {
      await recordScanConsent(ws.id, { engine, pick: ws.scanModels });
    }
  };
  if (req.body && req.body.autoRescan === true) {
    // Why: Untagged, the next member change is refused instead of replacing this scan.
    const out = await ctx.scanStarter.start(scanOpts, { mock: req.body.mock === true, starter: req });
    const runId = out.body && out.body.runId;
    const entry = runId ? ctx.runs.get(runId) : null;
    if (entry) { entry.autoRescan = true; await keepConsent(); }
    return res.status(out.status).json(out.body || {});
  }
  const out = await ctx.scanStarter.start(scanOpts, { mock: req.body?.mock === true, starter: req });
  res.status(out.status).json(out.body);
  if (out.status === 200) await keepConsent();
}

app.put('/api/workspaces/:id/scan-models', async (req, res) => {
  const id = req.params.id;
  if (!WORKSPACE_KEY_RE.test(id)) return res.status(404).json({ error: 'workspace not found' });
  try {
    const ws = await readWorkspace(id);
    if (!ws) return res.status(404).json({ error: 'workspace not found' });
    const hasKey = req.body && Object.prototype.hasOwnProperty.call(req.body, 'workspaceScan');
    const raw = hasKey ? req.body.workspaceScan : undefined;
    if (!hasKey) return badRequest(res, 'give workspaceScan: { scanModel, scanEffort, agentModel, agentEffort } or null to clear');
    let pick;
    try { pick = assertWorkspaceScanInput(raw, await listModels(primaryMemberOf(ws.projectPaths))); }
    catch (err) { return badRequest(res, errText(err)); }
    const workspace = await setWorkspaceScanPick(id, pick);
    ctx.emitChanged('workspaces-changed', 'scan-models');
    res.json({ workspace });
  } catch (err) {
    if (!res.headersSent) return sendMapped(res, err, workspaceErrorStatus(err && err.code));
  }
});
}
