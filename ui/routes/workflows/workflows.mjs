import { loadAgentRegistry } from '../../../src/core/agent-registry.mjs';
import { answersThreads } from '../../../src/core/automation-reviews.mjs';
import { listModels } from '../../../src/core/config.mjs';
import { flagEnabled } from '../../../src/core/flags.mjs';
import { gitAvailable } from '../../../src/core/git-available.mjs';
import { DEFAULT_WORKFLOW_ID, PR_FIX_WORKFLOW_ID, capabilitiesOf } from '../../../src/core/graph/builtin-workflows.mjs';
import { exportWorkflowToMarketplace } from '../../../src/core/marketplace-publish.mjs';
import { defragWorkflowView, resolveDefragModel } from '../../../src/core/memory-defrag-model.mjs';
import { HELPER_ENGINES } from '../../../src/core/model-env.mjs';
import { loadScriptRegistry } from '../../../src/core/script-registry.mjs';
import { jobSlotPair } from '../../../src/core/settings-cascade.mjs';
import { ON_CONFLICT_MODES, RESOLUTION_CHOICES, exportWorkflow, exportWorkflowPlugin } from '../../../src/core/workflow-export.mjs';
import { exportGraphJson, importGraphWorkflow, isExportUse, nodeDefaultsError, saveGraphWorkflow, workflowFileSlug } from '../../../src/core/workflow-share.mjs';
import { GRAPH_DEFAULT_WORKFLOW, GRAPH_LEAN_WORKFLOW, GRAPH_MEMORY_DEFRAG_WORKFLOW, LEAN_WORKFLOW_ID, MEMORY_DEFRAG_WORKFLOW_ID, assertRunnableWorkflow, deleteWorkflow, graphNeedsRepo, listWorkflows, setWorkflowNodeDefaults, workflowNodeDefaults } from '../../../src/core/workflows.mjs';
import { runsOn } from '../../../src/shared/connections.mjs';
import { ENGINE_NAMES } from '../../../src/shared/engine-switch.mjs';
import { errText } from '../../../src/shared/error-text.mjs';
import { badRequest, sendError, sendMapped } from '../http.mjs';

export function register(app, ctx) {
function sendWorkflowShareError(res, err) {
  const code = err && err.code;
  const message = errText(err);
  if (code === 'BAD_REQUEST' || code === 'UNSUPPORTED') return badRequest(res, message);
  if (code === 'INVALID_GRAPH') {
    return res.status(422).json({
      error: message, errors: err.errors || [], warnings: err.warnings || [],
      ...(err.summary ? { summary: err.summary } : {}),
    });
  }
  if (code === 'RESERVED_NAME') return res.status(422).json({ error: message });
  if (code === 'ID_TAKEN') return res.status(409).json({ error: message, id: err.id });
  if (code === 'SCRIPTS_UNCONFIRMED') return res.status(409).json({ error: message, code, scriptNodes: err.scriptNodes || [] });
  if (code === 'NOT_FOUND') return res.status(404).json({ error: message });
  return sendError(res, err);
}

app.get('/api/workflows', async (req, res) => {
  if (ctx.isTruthy(req.query.archived)) {
    const all = await listWorkflows({ includeArchived: true });
    return res.json({ workflows: all.filter((w) => w.archivedAt) });
  }
  const registry = loadAgentRegistry(ctx.AGENTS_DIR);
  const scripts = loadScriptRegistry({ agentKeys: Object.keys(registry) });
  res.json({ workflows: [GRAPH_DEFAULT_WORKFLOW, GRAPH_LEAN_WORKFLOW, GRAPH_MEMORY_DEFRAG_WORKFLOW,
    ...(await listWorkflows())]
    .map((wf) => ({ ...wf, needsRepo: graphNeedsRepo(wf, registry), answersThreads: answersThreads(wf, { registry, scripts }) })) });
});

app.get('/api/workflows/:id', async (req, res) => {
  try {
    const use = req.query.use === 'live' && flagEnabled('workflowTests') ? 'live' : 'draft';
    const wf = await assertRunnableWorkflow(req.params.id, { checkGraph: false, use });
    if (wf && capabilitiesOf(wf.id).takesMemoryScope) {
      const engine = ENGINE_NAMES.includes(req.query.engine) ? req.query.engine : 'claude';
      if (!HELPER_ENGINES.includes(engine)) return res.json(defragWorkflowView(wf, null));
      const dir = typeof req.query.projectDir === 'string' && req.query.projectDir ? ctx.resolveProjectDir(req.query.projectDir) : null;
      const slot = jobSlotPair(engine, 'memoryDefrag', dir ? { projectDir: dir } : null);
      const stored = { model: slot.model, effort: slot.effort };
      const models = stored.model ? (await listModels(dir || '')).filter((m) => runsOn(m, engine)) : [];
      const pair = stored.model ? resolveDefragModel({ stored, models }) : null;
      return res.json(defragWorkflowView(wf, pair));
    }
    res.json(wf);
  } catch (err) {
    if (err && (err.code === 'NOT_FOUND' || err.code === 'ARCHIVED')) {
      return res.status(404).json({ error: err.message });
    }
    if (err && err.code === 'PLUGIN_DISABLED') return res.status(409).json({ error: err.message });
    sendError(res, err);
  }
});

app.post('/api/workflows', async (req, res) => {
  try {
    const { workflow, warnings } = await saveGraphWorkflow(req.body || {}, { agentsDir: ctx.AGENTS_DIR });
    return res.status(201).json({ workflow, warnings });
  } catch (err) {
    return sendWorkflowShareError(res, err);
  }
});

app.post('/api/workflows/import-json', async (req, res) => {
  const body = req.body || {};
  const src = body.workflow && typeof body.workflow === 'object' && !Array.isArray(body.workflow) ? body.workflow : null;
  if (!src) return badRequest(res, 'workflow (the exported JSON object) is required');
  try {
    const dryRun = body.dryRun === true;
    const r = await importGraphWorkflow(src, {
      name: typeof body.name === 'string' ? body.name : undefined, agentsDir: ctx.AGENTS_DIR, dryRun,
      acceptScripts: body.acceptScripts === true,
    });
    if (dryRun) return res.json({ scriptNodes: r.scriptNodes, warnings: r.warnings, requestedName: r.requestedName });
    return res.status(201).json(r);
  } catch (err) {
    return sendWorkflowShareError(res, err);
  }
});

const EXPORT_USE_ERROR = "use must be 'draft' or a version number (1, 2, …)";
function exportUseOf(raw, { query = false } = {}) {
  if (raw === undefined || !flagEnabled('workflowTests')) return { use: 'draft' };
  const use = query && typeof raw === 'string' && /^[1-9]\d*$/.test(raw) ? Number(raw) : raw;
  return isExportUse(use) ? { use } : { error: EXPORT_USE_ERROR };
}

app.get('/api/workflows/:id/json', async (req, res) => {
  const exportUse = exportUseOf(req.query.use, { query: true });
  if (exportUse.error) return badRequest(res, exportUse.error);
  try {
    const payload = await exportGraphJson(req.params.id, { use: exportUse.use });
    res.setHeader('Content-Disposition', `attachment; filename="${workflowFileSlug(req.params.id)}.json"`);
    res.type('application/json').send(JSON.stringify(payload, null, 2) + '\n');
  } catch (err) {
    sendWorkflowShareError(res, err);
  }
});

app.patch('/api/workflows/:id/defaults', async (req, res) => {
  const body = req.body || {};
  const map = body.defaults;
  if (!map || typeof map !== 'object' || Array.isArray(map)) {
    return badRequest(res, 'defaults must be an object keyed by node id');
  }
  try {
    const models = await listModels('');
    for (const [nodeId, raw] of Object.entries(map)) {
      const err = nodeDefaultsError(raw, models, `node "${nodeId}"`);
      if (err) return badRequest(res, err);
    }
    const workflow = await setWorkflowNodeDefaults(req.params.id, map);
    res.json({ workflow, defaults: workflowNodeDefaults(workflow) });
  } catch (err) {
    const message = errText(err);
    if (/not found/i.test(message)) return res.status(404).json({ error: message });
    return badRequest(res, message);
  }
});

app.delete('/api/workflows/:id', async (req, res) => {
  const id = req.params.id;
  if (id === DEFAULT_WORKFLOW_ID) return badRequest(res, 'the default workflow cannot be deleted');
  if (id === LEAN_WORKFLOW_ID) return badRequest(res, 'the Lean workflow cannot be deleted');
  if (id === MEMORY_DEFRAG_WORKFLOW_ID) return badRequest(res, 'the Memory defragment workflow cannot be deleted');
  if (id === PR_FIX_WORKFLOW_ID) return badRequest(res, 'the PR fix workflow cannot be deleted');
  const removed = await deleteWorkflow(id);
  if (!removed) return res.status(404).json({ error: 'workflow not found' });
  res.json({ ok: true });
});

function workflowExportErrorStatus(code) {
  if (code === 'NOT_FOUND') return 404;
  if (code === 'BAD_REQUEST' || code === 'UNSUPPORTED' || code === 'MISSING_SKILL') return 400;
  if (code === 'INVALID_GRAPH' || code === 'VALIDATION_FAILED' || code === 'DISCOVERY_FAILED' || code === 'MARKETPLACE_INVALID') return 422;
  if (code === 'CONFLICT' || code === 'CANCELLED') return 409;
  if (code === 'GIT_FAILED' || code === 'FORK_FAILED' || code === 'PUSH_FAILED' || code === 'PR_FAILED') return 502;
  return 500;
}

app.post('/api/workflows/:id/export', async (req, res) => {
  const body = req.body || {};
  const destination = body.destination;
  if (destination !== 'global' && destination !== 'project' && destination !== 'plugin' && destination !== 'marketplace') {
    return badRequest(res, "destination must be 'global', 'project', 'plugin' or 'marketplace'");
  }
  const exportUse = exportUseOf(body.use);
  if (exportUse.error) return badRequest(res, exportUse.error);
  const { use } = exportUse;

  if (destination === 'marketplace') {
    if (!gitAvailable()) return ctx.gitMissing(res);
    if (typeof body.marketplaceId !== 'string' || !ctx.MARKETPLACE_ID_RE.test(body.marketplaceId)) {
      return badRequest(res, 'marketplaceId is required for a marketplace export');
    }
    if (!(body.draft === undefined || body.draft === true || body.draft === false)) {
      return badRequest(res, 'draft must be a boolean');
    }
    if (body.keepVersion) {
      return badRequest(res, 'keepVersion does not apply to a marketplace export (a changed export always bumps the patch version)');
    }
    try {
      const result = await exportWorkflowToMarketplace({
        workflowId: req.params.id, marketplaceId: body.marketplaceId,
        pluginName: typeof body.pluginName === 'string' ? body.pluginName : undefined,
        draft: body.draft === true, dryRun: !!body.dryRun, use,
      });
      return res.json(result);
    } catch (err) {
      return sendMapped(res, err, workflowExportErrorStatus(err && err.code), {
        code: err?.code || null,
        ...(Array.isArray(err?.problems) ? { problems: err.problems } : {}),
        ...(Array.isArray(err?.errors) ? { errors: err.errors } : {}),
      });
    }
  }

  if (destination === 'plugin') {
    const pluginDir = ctx.resolveProjectDir(body.pluginDir);
    if (!pluginDir) return badRequest(res, 'pluginDir is required for a plugin export');
    try {
      const result = await exportWorkflowPlugin({
        workflowId: req.params.id, targetDir: pluginDir,
        pluginName: typeof body.pluginName === 'string' ? body.pluginName : undefined,
        keepVersion: !!body.keepVersion, dryRun: !!body.dryRun, use,
      });
      return res.json(result);
    } catch (err) {
      return sendMapped(res, err, workflowExportErrorStatus(err && err.code), {
        ...(Array.isArray(err?.errors) ? { errors: err.errors } : {}),
      });
    }
  }
  let projectDir;
  if (destination === 'project') {
    projectDir = ctx.resolveProjectDir(body.projectDir);
    if (!projectDir) return badRequest(res, 'projectDir is required for a project export');
  }
  if (body.onConflict !== undefined && !ON_CONFLICT_MODES.includes(body.onConflict)) {
    return badRequest(res, `onConflict must be one of: ${ON_CONFLICT_MODES.join(', ')}`);
  }
  if (body.resolutions !== undefined) {
    if (!body.resolutions || typeof body.resolutions !== 'object' || Array.isArray(body.resolutions)) {
      return badRequest(res, 'resolutions must be an object keyed by path');
    }
    for (const [path, choice] of Object.entries(body.resolutions)) {
      if (!RESOLUTION_CHOICES.includes(choice)) {
        return badRequest(res, `invalid resolution ${JSON.stringify(choice)} for ${path} (allowed: ${RESOLUTION_CHOICES.join(', ')})`);
      }
    }
  }
  try {
    const result = await exportWorkflow({
      workflowId: req.params.id, destination, projectDir,
      slug: body.slug, includeAgents: body.includeAgents !== false,
      dryRun: !!body.dryRun, onConflict: body.onConflict, resolutions: body.resolutions, use,
    });
    res.json(result);
  } catch (err) {
    sendMapped(res, err, workflowExportErrorStatus(err && err.code));
  }
});
}
