import { EFFORTS, agentSteps, listModels, modelCostConfig, readNightModePrefs, readRunConfig, removeCustomModel, resetWorkflowConfig, setActiveWorkflow, setFeedbackCycles, setHumanInLoop, setNodeModel, setStep, setWireCycles, writeNightModePrefs } from '../../../src/core/config.mjs';
import { SUBAGENT_MODEL_VALUES } from '../../../src/core/model-env.mjs';
import { modelFacts } from '../../../src/core/model-tiers.mjs';
import { effectiveNightConfig } from '../../../src/core/night/effective.mjs';
import { projectKey } from '../../../src/core/store.mjs';
import { isSafeWorkflowId } from '../../../src/core/workflows.mjs';
import { badRequest } from '../http.mjs';
import { errText } from '../../../src/shared/error-text.mjs';
import { goneWorkflowText } from '../../../src/shared/workflow-capabilities.mjs';

export function register(app, ctx) {
function premiumModels(models) {
  try { return modelFacts(models, { costOf: modelCostConfig }).filter((f) => f.tier === 'premium').map((f) => f.id); } catch { return []; }
}
function projectNightMode(projectDir) {
  return { project: readNightModePrefs(projectKey(projectDir)), ...effectiveNightConfig(projectDir) };
}

app.get('/api/config', async (req, res) => {
  const raw = req.query.projectDir;
  if (raw == null || raw === '') {
    const models = await listModels('');
    return res.json({
      config: { steps: {}, customModels: [] },
      models, premiumModels: premiumModels(models), steps: agentSteps(), efforts: EFFORTS,
      subagentModels: SUBAGENT_MODEL_VALUES,
    });
  }
  const projectDir = ctx.resolveProjectDir(raw);
  if (!projectDir) return badRequest(res, 'projectDir is required');
  const [config, models] = await Promise.all([
    readRunConfig(projectDir), listModels(projectDir),
  ]);
  res.json({
    config, models, premiumModels: premiumModels(models), steps: agentSteps(), efforts: EFFORTS,
    nightMode: projectNightMode(projectDir),
    subagentModels: SUBAGENT_MODEL_VALUES,
  });
});

app.post('/api/config', async (req, res) => {
  const body = req.body || {};
  const projectDir = ctx.resolveProjectDir(body.projectDir);
  if (!projectDir) return badRequest(res, 'projectDir is required');
  try {
    await setStep(projectDir, body.step, {
      model: body.model, effort: body.effort, engine: body.engine, fanOut: body.fanOut, askQuestions: body.askQuestions,
      subagentModel: body.subagentModel,
    });
    const config = await readRunConfig(projectDir);
    res.json({ config });
  } catch (err) {
    return badRequest(res, errText(err));
  }
});

app.patch('/api/config', async (req, res) => {
  const body = req.body || {};
  const projectDir = ctx.resolveProjectDir(body.projectDir);
  if (!projectDir) return badRequest(res, 'projectDir is required');
  const workflowId = typeof body.workflowId === 'string' ? body.workflowId.trim() : '';
  const activeWorkflowId = typeof body.activeWorkflowId === 'string' ? body.activeWorkflowId.trim() : '';
  const gone = goneWorkflowText(activeWorkflowId) ?? goneWorkflowText(workflowId);
  if (gone) return badRequest(res, gone);
  const workflowIdError = (what) => {
    if (!workflowId) return `workflowId is required to set ${what} config`;
    if (!isSafeWorkflowId(workflowId)) return 'invalid workflowId';
    return null;
  };
  try {
    if (body.nodes && typeof body.nodes === 'object') {
      const bad = workflowIdError('node');
      if (bad) return badRequest(res, bad);
      for (const [nodeId, sel] of Object.entries(body.nodes)) {
        await setNodeModel(projectDir, workflowId, nodeId, {
          model: sel && sel.model, effort: sel && sel.effort,
          fanOut: sel && sel.fanOut, askQuestions: sel && sel.askQuestions,
          subagentModel: sel && sel.subagentModel, roles: sel ? sel.roles : undefined,
          engine: sel && Object.hasOwn(sel, 'engine') ? sel.engine : undefined,
        });
      }
    }
    if (body.feedbacks && typeof body.feedbacks === 'object') {
      const bad = workflowIdError('feedback');
      if (bad) return badRequest(res, bad);
      for (const [fbId, sel] of Object.entries(body.feedbacks)) {
        await setFeedbackCycles(projectDir, workflowId, fbId, sel && sel.maxCycles);
      }
    }
    if (body.wires && typeof body.wires === 'object') {
      const bad = workflowIdError('wire');
      if (bad) return badRequest(res, bad);
      for (const [wireId, sel] of Object.entries(body.wires)) {
        await setWireCycles(projectDir, workflowId, wireId, sel && sel.maxCycles);
      }
    }
    if (activeWorkflowId) {
      if (!isSafeWorkflowId(activeWorkflowId)) return badRequest(res, 'invalid workflowId');
      await setActiveWorkflow(projectDir, activeWorkflowId);
    }
    if (typeof body.humanInLoop === 'boolean') await setHumanInLoop(projectDir, body.humanInLoop);
    if (body.nightMode !== undefined) {
      writeNightModePrefs(projectKey(projectDir), body.nightMode);
      for (const e of ctx.runs.values()) if (e.projectDir === projectDir) e.orch?.nightConfigChanged?.();
    }
    const config = await readRunConfig(projectDir);
    res.json({ config, nightMode: projectNightMode(projectDir) });
  } catch (err) {
    return badRequest(res, errText(err));
  }
});

app.delete('/api/config/workflow', async (req, res) => {
  const projectDir = ctx.resolveProjectDir(req.query.projectDir);
  if (!projectDir) return badRequest(res, 'projectDir is required');
  const workflowId = typeof req.query.workflowId === 'string' ? req.query.workflowId.trim() : '';
  if (!workflowId) return badRequest(res, 'workflowId is required');
  await resetWorkflowConfig(projectDir, workflowId);
  res.json({ config: await readRunConfig(projectDir) });
});

app.delete('/api/config/models', async (req, res) => {
  const projectDir = ctx.resolveProjectDir(req.query.projectDir);
  if (!projectDir) return badRequest(res, 'projectDir is required');
  const id = typeof req.query.id === 'string' ? req.query.id : '';
  if (!id.trim()) return badRequest(res, 'id is required');
  const config = await removeCustomModel(projectDir, id);
  res.json({ config, models: await listModels(projectDir) });
});
}
