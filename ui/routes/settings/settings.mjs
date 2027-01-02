import { resolveAgentGenModel } from '../../../src/core/agent-gen.mjs';
import { AUTO_MODEL_ENV, resolveAutoModel } from '../../../src/core/auto/model.mjs';
import { brokerEnabled, brokerInfo, personSlots } from '../../../src/core/broker-client.mjs';
import { modelSlot } from '../../../src/core/broker-routing.mjs';
import { listModels, modelCostConfig } from '../../../src/core/config.mjs';
import { factoryModelsPayload } from '../../../src/core/factory-models.mjs';
import { allFlags, flagEnabled } from '../../../src/core/flags.mjs';
import { currentGitState } from '../../../src/core/git-available.mjs';
import { asPersonMode } from '../../../src/core/github-credentials.mjs';
import { WORKSPACE_SCAN_DEFAULT_MODELS } from '../../../src/core/graph/builtin-workflows.mjs';
import { isSharedIdentity, resolveIdentity } from '../../../src/core/identity.mjs';
import { roleAuthState, resolveJobModel, jobScanModels } from '../../../src/core/model-roles.mjs';
import { roleDefaultsPayload } from '../../../src/core/role-defaults.mjs';
import { resolveNamingModel } from '../../../src/core/naming.mjs';
import { resolveNightConfig } from '../../../src/core/night/config.mjs';
import { syncPluginSlots } from '../../../src/core/plugin-broker-slots.mjs';
import { resolvePrDescriptionModel } from '../../../src/core/pr-description.mjs';
import { normalizeProjectPath } from '../../../src/core/projects.mjs';
import { DEFAULT_INTERVIEW_EFFORT } from '../../../src/core/requirements/interview.mjs';
import { settingsErrorReply } from '../../../src/core/settings-errors.mjs';
import { actionsSettings, agentGenModel as storedAgentGenModel, askEngineSetting, askEngineUnavailableSetting, askMaxBudgetUsd, askMaxTurns, askModelsSetting, askWeb, chatLinksInPanel, autoGeneratePrDescription, autoTestWorkers, autoWorkflowModel as storedAutoWorkflowModel, chatPrefs, commandSummaryModel as storedCommandSummaryModel, costLimitResetPeriod, debugSpawnEnabled as storedDebugSpawnEnabled, defaultProjectsRoot, designModelsSetting, defaultRoot, displayName, displayNameFor, dockerSandboxSettingRaw, e2bIntSettingRaw, effectiveDebugSpawn, execEnvSetting, getWorcaRoot, hideBuiltinEngines, hideBuiltinModels, humanRateUsdPerHour, keepAwakeEnabled, modelRolesSetting, namingModel as storedNamingModel, networkWaitSettings, nightModeSettings, nightModeToggle, nightModeToggleFor, pipelineCostLimitUsd, prDescriptionModel as storedPrDescriptionModel, rawProjectsRoot, requirementsInterviewSetting, resumeAfterUsageLimit, runEngineSetting, runLimits, scheduleDefaults, screensaverSettings, secondOpinionModelSetting, settingsProblem, smartNaming, stepModelsSetting, syncDefaults, theme as storedTheme, titleModel as storedTitleModel, totalCostLimitUsd, updateCheckEnabled, userEnforceTags, userTagDimensions, utilityModelsSetting, workspaceScanModels } from '../../../src/core/settings.mjs';
import { describeTitleModel } from '../../../src/core/title.mjs';
import process from 'node:process';
import { whereWorcaRuns } from '../../../src/core/security-posture.mjs';
import { sendMapped } from '../http.mjs';

export function register(app, ctx) {
const settingsState = () => ({
  root: getWorcaRoot(), projectsRoot: rawProjectsRoot(),
  projectsRootDefault: defaultProjectsRoot(), default: defaultRoot(),
  pipelineCostLimitUsd: pipelineCostLimitUsd(),
  totalCostLimitUsd: totalCostLimitUsd(),
  costLimitResetPeriod: costLimitResetPeriod(),
  humanRateUsdPerHour: humanRateUsdPerHour(),
  askMaxTurns: askMaxTurns(),
  askMaxBudgetUsd: askMaxBudgetUsd(),
  askWeb: askWeb(),
  smartNaming: smartNaming(),
  debugSpawnEnabled: storedDebugSpawnEnabled(),
  debugSpawnEffective: effectiveDebugSpawn(),
  resumeAfterUsageLimit: resumeAfterUsageLimit(),
  autoGeneratePrDescription: autoGeneratePrDescription(),
  updateCheck: updateCheckEnabled(),
  titleModel: storedTitleModel(),
  titleModelEffective: describeTitleModel(),
  hideBuiltinModels: hideBuiltinModels(),
  hideBuiltinEngines: hideBuiltinEngines(),
  theme: storedTheme(),
  displayName: displayName(),
  screensaver: screensaverSettings(),
  schedule: scheduleDefaults(),
  tagDimensions: userTagDimensions(),
  enforceTags: userEnforceTags(),
  sync: syncDefaults(),
  networkWait: networkWaitSettings(),
  runLimits: runLimits(),
  testWorkersAuto: autoTestWorkers(),
  uiLevel: ctx.effectiveUiLevel(),
  flags: allFlags(),
  git: (({ available, version }) => ({ available, version }))(currentGitState()),
  secondOpinionModel: secondOpinionModelSetting(),
  factoryModels: factoryModelsPayload(),
  roleDefaults: roleDefaultsPayload(),
  claudeAuth: roleAuthState(),
  workspaceScan: workspaceScanModels(),
  workspaceScanDefault: jobScanModels(null, WORKSPACE_SCAN_DEFAULT_MODELS, resolveJobModel('workspaceScan', { engine: 'claude', own: null })),
  workspaceScanFromRole: resolveJobModel('workspaceScan', { engine: 'claude', own: null }).source === 'role',
  runEngine: runEngineSetting() ?? null,
  execEnv: execEnvSetting() ?? null,
  e2bMaxSandboxes: e2bIntSettingRaw('e2bMaxSandboxes'),
  e2bMaxWaitMin: e2bIntSettingRaw('e2bMaxWaitMin'),
  dockerMaxSandboxes: e2bIntSettingRaw('dockerMaxSandboxes'),
  dockerMaxWaitMin: e2bIntSettingRaw('dockerMaxWaitMin'),
  dockerSandbox: dockerSandboxSettingRaw(),
  stepModels: stepModelsSetting(),
  designModels: designModelsSetting(),
  modelRoles: modelRolesSetting(),
  utilityModels: utilityModelsSetting(),
  askEngine: askEngineSetting() ?? null,
  ...(askEngineUnavailableSetting() ? { askEngineUnavailable: askEngineUnavailableSetting() } : {}),
  ...(flagEnabled('requirements') ? { requirementsInterview: requirementsInterviewSetting() ?? null } : {}),
  askModels: askModelsSetting(),
  nightMode: nightModeSettings(),
  nightModeEffective: resolveNightConfig({ user: nightModeSettings() }).config,
  nightModeToggle: nightModeToggle(),
  keepAwake: keepAwakeEnabled(),
  chatLinksInPanel: chatLinksInPanel(),
  actions: actionsSettings(),
  actionsDetected: ctx.autoDetectedBuiltins(),
  actionsGate: { remote: ctx.REMOTE_MODE, enabled: ctx.actionsEnabledHere(), previewPorts: ctx.previewPortMode(), previewPortsLocked: ctx.REMOTE_MODE },
  box: whereWorcaRuns(process.env, { remoteMode: ctx.REMOTE_MODE }),
});

async function autoModelState() {
  const models = await listModels('');
  const stored = storedAutoWorkflowModel();
  const pick = resolveJobModel('classifier', { engine: 'claude' });
  const model = resolveAutoModel(models, { pick });
  const source = process.env[AUTO_MODEL_ENV]?.trim() ? 'env'
    : (stored && model && model.toLowerCase() === stored.toLowerCase()) ? 'settings' : 'default';
  return { autoWorkflowModel: stored, autoWorkflowModelEffective: { model, source } };
}

async function requirementsInterviewState() {
  if (!flagEnabled('requirements')) return {};
  const pick = resolveJobModel('requirementsInterview', { engine: 'claude', own: null });
  return { requirementsInterviewDefault: { model: pick.model ?? null, effort: pick.effort || DEFAULT_INTERVIEW_EFFORT } };
}
async function prDescriptionModelState() {
  const stored = storedPrDescriptionModel();
  const { model, source } = resolvePrDescriptionModel(await listModels(''), { setting: stored });
  return { prDescriptionModel: stored, prDescriptionModelEffective: { model, source } };
}

async function agentGenModelState() {
  const stored = storedAgentGenModel();
  const pick = resolveJobModel('agentGen', { engine: 'claude' });
  return { agentGenModel: stored, agentGenModelEffective: resolveAgentGenModel({ model: pick.model, effort: pick.effort ?? null }, await listModels('')) };
}

async function namingModelState() {
  const stored = storedNamingModel();
  return { namingModel: stored, namingModelEffective: resolveNamingModel(resolveJobModel('naming', { engine: 'claude' }), await listModels(''), modelCostConfig) };
}

async function commandSummaryModelState() {
  const stored = storedCommandSummaryModel();
  return { commandSummaryModel: stored, commandSummaryModelEffective: resolveNamingModel(resolveJobModel('commandSummary', { engine: 'claude' }), await listModels(''), modelCostConfig) };
}

app.get('/api/credentials', async (req, res) => {
  if (!brokerEnabled()) return res.json({ enabled: false });
  try {
    try { await syncPluginSlots(); } catch {}
    const info = await brokerInfo();
    const who = resolveIdentity(req);
    const models = {};
    try {
      for (const m of await listModels()) {
        const r = modelSlot(m.id);
        if (r) models[m.id] = r.slot ? { slot: r.slot } : r.keyless ? { keyless: true } : { error: r.error };
      }
    } catch {}
    const base = { enabled: true, mode: info.mode, keyPage: info.publicUrl || null, models, githubAsPerson: asPersonMode(process.env) };
    if (info.mode !== 'multi') return res.json({ ...base, person: null, slots: (await personSlots('local')).slots });
    if (!isSharedIdentity(who.source)) return res.json({ ...base, person: null, slots: [] });
    const r = await personSlots(who.name);
    res.json({ ...base, person: r.person, slots: r.slots });
  } catch (err) {
    sendMapped(res, err, 502, { enabled: true });
  }
});

const forCaller = (req, state) => {
  if (ctx.agentMayBeCaller(req)) {
    const { displayName: _omitted, ...rest } = state;
    return rest;
  }
  const viewer = ctx.askViewer(req);
  return viewer ? { ...state, displayName: displayNameFor(viewer) } : state;
};

app.get('/api/settings', async (req, res) => {
  const person = ctx.awayPersonOf(req);
  const settingsUnusable = settingsProblem();
  res.json({ ...forCaller(req, settingsState()), ...(settingsUnusable ? { settingsProblem: settingsUnusable } : {}), ...(person ? { nightModeToggle: nightModeToggleFor(person), nightModePerPerson: person } : {}), ...(await autoModelState()), ...(await prDescriptionModelState()), ...(await agentGenModelState()), ...(await namingModelState()), ...(await commandSummaryModelState()), ...(await requirementsInterviewState()), chat: chatPrefs(), app: ctx.APP_INFO });
});

app.post('/api/settings', async (req, res) => {
  const body = req.body || {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  if ((has('actions') || has('runLimits') || has('displayName')) && ctx.agentMayBeCaller(req)) return ctx.refuseAgentCaller(res);
  if (!(await ctx.requireFsAllowed(req, res, [has('root') ? normalizeProjectPath(body.root) : null,
    has('projectsRoot') ? normalizeProjectPath(body.projectsRoot) : null]))) return;
  try {
    const { actionsWarnings } = await ctx.applySettingsPatch(body, { person: ctx.awayPersonOf(req), viewer: ctx.askViewer(req) });
    res.json({ ...forCaller(req, settingsState()), ...(await autoModelState()), ...(await prDescriptionModelState()), ...(await agentGenModelState()), ...(await namingModelState()), ...(await commandSummaryModelState()), ...(await requirementsInterviewState()), chat: chatPrefs(),
      ...(actionsWarnings ? { actionsWarnings } : {}) });
  } catch (err) {
    const { error, field } = settingsErrorReply(err, err && err.settingsCtx);
    return res.status(400).json({ error, ...(field ? { field } : {}), ...(err?.code === 'VAULT_ROOT_KEYS' ? { code: err.code } : {}) });
  }
});
}
