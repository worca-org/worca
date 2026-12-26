// ui/server/settings.mjs — saving settings: Worca's own, one checked row per key, and a project's.
import { setFlags, checkFlags, flagEnabled } from '../../src/core/flags.mjs';
import {
  assertCostLimitInputs, assertHumanRateInput, assertAskLimitInputs, assertAskWebInput, assertSmartNamingInput, assertDebugSpawnInput,
  SETTINGS_POST_KEYS, RETIRED_SETTINGS_KEYS, assertResumeAfterUsageLimitInput, assertAutoGeneratePrDescriptionInput, assertUpdateCheckInput,
  setUpdateCheck, assertTitleModelInput, assertHideBuiltinModelsInput, assertHideBuiltinEnginesInput, assertThemeInput, assertScreensaverInput,
  assertUiLevelInput, assertAutoWorkflowModelInput, assertPrDescriptionModelInput, assertMemoryDefragModelInput, assertAgentGenModelInput,
  assertNamingModelInput, assertCommandSummaryModelInput, assertSecondOpinionModelInput, assertWorkspaceScanInput, setNightModeToggle,
  assertNightModeToggleInput, setPersonNightModeToggle, actionsSettings, setActionsSettings, assertActionsInput, assertSyncSettingsInput,
  assertNetworkWaitInput, assertRunLimitsInput, setRunLimits, setKeepAwake, assertKeepAwakeInput, assertChatLinksInPanelInput, assertRunEngineInput,
  setRunEngineSetting, assertExecEnvInput, EXEC_ENV_SETTING_KEYS, assertExecEnvSettingInput, assertStepModelsInput, assertModelRolesInput,
  assertUtilityModelsInput, assertRequirementsInterviewInput, assertAskEngineInput, assertAskModelsInput, USER_SETTINGS,
} from '../../src/core/settings.mjs';
import { resolveAll, writeProjectSettings, assertProjectSettingsPatch } from '../../src/core/settings-cascade.mjs';
import { SOURCE_BRANCH_TEXT } from '../../src/shared/chat-source-branch.mjs';
import { validateNightPatch } from '../../src/core/night/config.mjs';
import { findOnPath } from '../../src/core/actions/builtins.mjs';
import { launcherWarning } from '../../src/core/actions/launcher.mjs';
import { listModels, agentSteps, catalogHasModel, enginesOfModel, assertSlotModels, assertDesignModelsSlots } from '../../src/core/config.mjs';
import { engineLabel } from '../../src/shared/engine-switch.mjs';
import { canonicaliseModelIds } from '../../src/core/setup/slot-checks.mjs';
import { reevaluateAllReadiness, readinessAfterSettingsPatch } from '../../src/core/repo-readiness/projects.mjs';
import { normaliseDimensions } from '../../src/shared/tag-dimensions.mjs';
import { isTeamMemoryOn, switchTeamMemoryOn, teamMemorySettingChanged } from '../../src/core/memory-team.mjs';
import { asSettingsField } from '../../src/core/settings-errors.mjs';
import { isObj } from '../../src/shared/is.mjs';

export function createSettings(ctx) {
// All projects' chip blocks (no network) + Sync all.
function projectSettingsState(projectDir) {
  const roles = agentSteps().map(({ key, label }) => ({ key, label }));
  const all = resolveAll({ projectDir }, { roles: roles.map((role) => role.key) });
  const own = {}; const effective = {}; const layers = {};
  for (const [id, result] of Object.entries(all)) {
    if (result.layers.project !== undefined) own[id] = result.layers.project;
    effective[id] = { value: result.value, source: result.source };
    layers[id] = result.layers;
  }
  return { own, effective, layers, roles };
}

/** PATCH /api/projects/:key/settings' body for one registered project ({key, path}): validate, write in one
 *  transaction, broadcast, return the new projectSettingsState. Shared with Ask's change_setting and its Revert.
 *  @throws {Error} a refused patch (status 400) */
async function applyProjectSettingsPatch(project, patch) {
  const roles = agentSteps().map(({ key }) => key);
  const items = assertProjectSettingsPatch(patch, { roles });
  await assertSlotModels(items.filter(({ entry, value }) => entry.family && value).map(({ entry, value }) => ({ id: entry.id, engine: entry.engine, value })), { projectDir: project.path });
  const teamSwitch = items.find(({ entry }) => entry.id === 'memory.team');
  const write = () => writeProjectSettings({ projectDir: project.path }, patch, { roles });
  // `true` (load local and team notes) or "only" (team notes only) — team-memory-load-choice.md. Only a switch from
  // off is a switch-on; Team ↔ Both changes what loads, nothing else.
  const wasOn = teamSwitch ? isTeamMemoryOn(project.key) : false;
  const turnsOn = teamSwitch && !wasOn && (teamSwitch.value === true || teamSwitch.value === 'only');
  if (turnsOn) await switchTeamMemoryOn(project.key, project.path, write);   // 400 NO_GIT / FOLDER_PROJECT / NO_ORIGIN first; baseline + switch under the team lock (D1)
  else write();
  if (teamSwitch && isTeamMemoryOn(project.key) !== wasOn) void teamMemorySettingChanged(project.key, project.path).catch(ctx.teamWarn);   // on: fetch now · off: drop the queue
  ctx.emitChanged('settings-changed');
  readinessAfterSettingsPatch(project, patch);
  return projectSettingsState(project.path);
}

/**
 * The Models page's utility pickers (title, Auto classifier, PR description, memory defragment,
 * agent generation, run naming, workspace scan) are Claude's slots (cascading-settings-design.md D10/§3.1): a Codex or Cursor id there is
 * a 400 that names it. A Codex run's utility jobs run on Codex's own default for now.
 * @throws {Error}
 */
function refuseNonClaudeUtilityModel(key, value) {
  const id = typeof value === 'string' ? value.trim()
    : (value && typeof value === 'object' ? String(value.model ?? value.scanModel ?? '').trim() : '');
  const harnesses = id ? enginesOfModel(id) : null;   // null: no catalog knows the id — allowed, as today
  if (harnesses && !harnesses.includes('claude')) throw new Error(`${key}: "${id}" runs on ${harnesses.map(engineLabel).join(' or ')}. This setting picks a model Claude Code can run`);
}

/** The picks of an engine map ({ <engine>: { <slot>: { model, effort } | null } }), each with the id its refusal names. */
const slotPicks = (key, patch) => Object.entries(patch).flatMap(([engine, slots]) => Object.entries(slots)
  .filter(([, value]) => value).map(([slot, value]) => ({ id: `${key}.${engine}.${slot}`, engine, value })));

/** The catalog checks on an asserted modelRoles patch, shared by POST /api/settings and setup apply (A18).
 *  Returns the patch with each model rewritten to the catalog's canonical id. `pending`: the catalog rows
 *  this setup apply's own imports will create (pendingImportIds); POST /api/settings passes none. */
async function checkModelRolesPatch(patch, { pending = [] } = {}) {
  // Why: A role's effort is mapped to its model when used: checking it here would refuse roles that work.
  await assertSlotModels(slotPicks('modelRoles', patch).map((item) => ({ ...item, value: { model: item.value.model } })), { pending });
  await canonicaliseModelIds(Object.values(patch).flatMap((roles) => Object.values(roles)), pending);
  return patch;
}

const settingWriters = new Map(USER_SETTINGS.map((row) => [row.key, row.write]));

/**
 * What POST /api/settings does with one key of USER_SETTINGS (settings.mjs), beside storing it:
 *   when        false: this body's value is ignored
 *   claudeOnly  the value picks a model Claude Code has to be able to run
 *   catalog     assert and set take the model catalog
 *   input       turns a missing or odd value into the one assert and set take
 *   assert      refuses a bad value before anything is written; what it returns, if anything, is written in its place
 *   set         writes the value, and starts what has to follow that write at once; the setting's own setter if not given
 *   field       set can still refuse, so the answer names the key then too
 *   after       runs once after all writes, however many keys name it
 *   emits       'settings' | 'budget' | null: the frame that makes other open tabs read again
 */
const patchRow = (key, more = {}) => ({ key, when: null, claudeOnly: false, catalog: false, input: null, assert: null, set: settingWriters.get(key),
  field: false, after: null, emits: 'settings', ...more });

const orClear = (value) => value ?? '';
const textOrClear = (value) => (typeof value === 'string' ? value : '');
const unlessNull = (check) => (value) => (value === null ? undefined : check(value));   // null clears back to unset
// Live runs re-evaluate their open question against the new Away settings.
const recheckAway = () => {
  for (const e of ctx.runs.values()) { try { e.orch?.nightConfigChanged?.(); } catch { /* one run must not stop the rest */ } }
};
const forgetNamingPicks = () => ctx.cachedPicks.clear();   // the pick follows the Quick role too

// In the order they are written. Root first: its setter can still refuse after every check (a folder that cannot be
// used), and a body refused there must have changed nothing else on disk.
const SETTINGS_PATCH_ROWS = Object.freeze([
  patchRow('root', { input: textOrClear, field: true, emits: null }),
  patchRow('chat', {
    // A chat run's source branch is set per project.
    assert: (value) => { if (value && typeof value === 'object' && ('sourceBranch' in value || 'sourceBranchFixed' in value)) throw new Error(SOURCE_BRANCH_TEXT.perProject); },
    field: true,
  }),
  patchRow('projectsRoot', { input: textOrClear, field: true, emits: null }),
  patchRow('pipelineCostLimitUsd', { input: orClear, assert: (value) => assertCostLimitInputs({ pipelineCostLimitUsd: value }), emits: 'budget' }),
  patchRow('totalCostLimitUsd', { input: orClear, assert: (value) => assertCostLimitInputs({ totalCostLimitUsd: value }), emits: 'budget' }),
  patchRow('costLimitResetPeriod', { input: textOrClear, assert: (value) => assertCostLimitInputs({ costLimitResetPeriod: value }), emits: 'budget' }),
  patchRow('humanRateUsdPerHour', { input: orClear, assert: assertHumanRateInput }),
  patchRow('askMaxTurns', { input: orClear, assert: (value) => assertAskLimitInputs({ askMaxTurns: value }) }),
  // null is a value here (no cap), so only a missing one clears.
  patchRow('askMaxBudgetUsd', { input: (value) => (value === undefined ? '' : value), assert: (value) => assertAskLimitInputs({ askMaxBudgetUsd: value }) }),
  patchRow('askWeb', { assert: unlessNull(assertAskWebInput) }),
  patchRow('smartNaming', { assert: unlessNull(assertSmartNamingInput), after: forgetNamingPicks }),
  patchRow('debugSpawnEnabled', { assert: assertDebugSpawnInput }),
  patchRow('keepAwake', { assert: assertKeepAwakeInput, set: async (value) => { await setKeepAwake(value); ctx.syncKeepAwake(); } }),
  patchRow('chatLinksInPanel', { assert: assertChatLinksInPanelInput }),
  patchRow('resumeAfterUsageLimit', { assert: assertResumeAfterUsageLimitInput, emits: null }),
  patchRow('autoGeneratePrDescription', { assert: assertAutoGeneratePrDescriptionInput }),
  // Back on = a fresh check, never the old answer.
  patchRow('updateCheck', { assert: assertUpdateCheckInput, set: async (value) => { await setUpdateCheck(value); if (value === false) ctx.updateChecker.clear(); } }),
  patchRow('titleModel', {
    claudeOnly: true, input: orClear,
    // #422: a SELECT over the catalog, so an id outside it is a client bug (or a stale option): refused here rather
    // than stored as an id resolveModelEnv could never route.
    assert: (value) => {
      assertTitleModelInput(value);
      if (value !== '' && !catalogHasModel(value)) throw new Error(`unknown model ${JSON.stringify(String(value))}; pick one from the catalog`);
    },
  }),
  patchRow('hideBuiltinModels', { assert: assertHideBuiltinModelsInput }),
  patchRow('hideBuiltinEngines', { assert: assertHideBuiltinEnginesInput }),
  patchRow('theme', { assert: assertThemeInput }),
  patchRow('screensaver', { assert: assertScreensaverInput }),
  patchRow('uiLevel', { assert: assertUiLevelInput }),
  // The same path as PATCH /api/flags: checked with a cascade dry run, and it sends a frame of its own.
  patchRow('flags', { assert: (value) => { checkFlags(value); }, set: (value) => setFlags(value), field: true, emits: null }),
  patchRow('autoWorkflowModel', { claudeOnly: true, catalog: true, input: orClear, assert: assertAutoWorkflowModelInput }),
  patchRow('prDescriptionModel', { claudeOnly: true, catalog: true, input: orClear, assert: assertPrDescriptionModelInput }),
  patchRow('memoryDefrag', { claudeOnly: true, catalog: true, assert: assertMemoryDefragModelInput }),
  patchRow('agentGenModel', { claudeOnly: true, catalog: true, assert: assertAgentGenModelInput }),
  patchRow('namingModel', { claudeOnly: true, catalog: true, assert: assertNamingModelInput, after: forgetNamingPicks }),
  patchRow('commandSummaryModel', { claudeOnly: true, catalog: true, assert: assertCommandSummaryModelInput }),
  patchRow('secondOpinionModel', { claudeOnly: true, catalog: true, assert: assertSecondOpinionModelInput }),
  patchRow('workspaceScan', { claudeOnly: true, catalog: true, assert: assertWorkspaceScanInput }),
  // Which tool each project judges follows run.engine; the answer does not wait for that.
  patchRow('runEngine', { assert: assertRunEngineInput, set: async (value) => { await setRunEngineSetting(value); void reevaluateAllReadiness(); }, field: true }),
  patchRow('execEnv', { assert: assertExecEnvInput, field: true, emits: null }),
  ...EXEC_ENV_SETTING_KEYS.map((key) => patchRow(key, { assert: (value) => assertExecEnvSettingInput(key, value), field: true, emits: null })),
  patchRow('stepModels', { assert: (value) => assertSlotModels(slotPicks('stepModels', assertStepModelsInput(value))), field: true }),
  patchRow('designModels', { assert: assertDesignModelsSlots, field: true }),
  patchRow('modelRoles', { assert: (value) => checkModelRolesPatch(assertModelRolesInput(value)), field: true, after: forgetNamingPicks }),
  patchRow('utilityModels', { assert: (value) => assertSlotModels(slotPicks('utilityModels', assertUtilityModelsInput(value))), field: true }),
  patchRow('askEngine', { assert: assertAskEngineInput, field: true }),
  patchRow('askModels', {
    assert: (value) => assertSlotModels(Object.entries(assertAskModelsInput(value)).map(([engine, pick]) => ({ id: `askModels.${engine}`, engine, value: pick }))),
    field: true,
  }),
  patchRow('requirementsInterview', {
    when: () => flagEnabled('requirements'), claudeOnly: true,
    assert: (value) => assertSlotModels([{ id: 'requirementsInterview', engine: 'claude', value: assertRequirementsInterviewInput(value) }]),
    field: true,
  }),
  patchRow('schedule', { input: (value) => (value && typeof value === 'object' ? value : {}), field: true }),   // its setter is what checks it
  patchRow('nightMode', {
    assert: unlessNull((value) => {
      if (!isObj(value)) throw new Error('nightMode must be an object or null');
      const { __unset, ...patch } = value;
      if (__unset !== undefined && !Array.isArray(__unset)) throw new Error('nightMode.__unset must be a list of field names');
      validateNightPatch(patch);
    }),
    after: recheckAway,
  }),
  // The person's own switch where the deployment keeps one per person, else the instance's.
  patchRow('nightModeToggle', {
    assert: assertNightModeToggleInput,
    set: async (value, { person }) => { if (!(await setPersonNightModeToggle(person, value))) await setNightModeToggle(value); },
    after: recheckAway,
  }),
  patchRow('sync', { assert: assertSyncSettingsInput }),
  patchRow('networkWait', { assert: assertNetworkWaitInput }),
  patchRow('runLimits', { assert: assertRunLimitsInput, set: async (value) => { await setRunLimits(value); ctx.scheduleRunRetention(); } }),
  patchRow('tagDimensions', {
    assert: (value) => { const { errors } = normaliseDimensions(value ?? []); if (errors.length) throw Object.assign(new Error(errors[0]), { code: 'BAD_TAG_DIMENSIONS' }); },
    field: true,
  }),
  patchRow('enforceTags', {
    assert: (value) => { if (typeof value !== 'boolean') throw Object.assign(new Error('enforceTags must be true or false'), { code: 'BAD_ENFORCE_TAGS' }); },
    field: true,
  }),
  patchRow('actions', {
    assert: (value) => {
      assertActionsInput(value);
      if (ctx.REMOTE_MODE && value.previewPorts === 'all') throw new Error('actions.previewPorts stays "Actions range only" on a hosted Worca');
    },
    set: async (value) => { await setActionsSettings(value); ctx.builtinsDetected = null; },   // the built-ins are detected again when next asked for
  }),
]);

/**
 * POST /api/settings' body without the request: check every present key before any write, write them (root
 * first), then the broadcasts. Shared with Ask's change_setting and its Revert (worca Chat P2), which send ONE known
 * key — never an empty body: a body naming no known key clears root (the legacy contract below).
 * @param {object} body  the partial settings patch
 * @param {{person?: string|null}} [o]  B4: whose own Away switch nightModeToggle writes (null = the instance switch)
 * @returns {Promise<{actionsWarnings: object|null}>}
 * @throws {Error} the first refused value (err.settingsCtx names the field)
 */
async function applySettingsPatch(body, { person = null } = {}) {
  const has = (key) => Object.hasOwn(body, key);
  // Legacy contract: a POST that names NO known key clears root.
  const clearsRoot = ![...SETTINGS_POST_KEYS, ...RETIRED_SETTINGS_KEYS].some(has);
  // `when` is asked once, here: a write below can change its answer (flags).
  const sent = SETTINGS_PATCH_ROWS.filter((row) => (has(row.key) || (clearsRoot && row.key === 'root')) && (!row.when || row.when()))
    .map((row) => ({ row, value: row.input ? row.input(body[row.key]) : body[row.key] }));
  // The project-less catalog, the one the Settings pickers offer (a run checks its pick again, against its own).
  const models = sent.some(({ row }) => row.catalog) ? await listModels('') : null;
  for (const { row, value } of sent) if (row.claudeOnly) asSettingsField(row.key, () => refuseNonClaudeUtilityModel(row.key, value));
  // Every check comes before the first write: each setter persists on its own, so a refused second key would
  // otherwise answer 400 with the first one already on disk, and the client still painting its old values.
  for (const item of sent) {
    if (!item.row.assert) continue;
    const kept = await asSettingsField(item.row.key, () => item.row.assert(item.value, models));
    if (kept !== undefined) item.value = kept;
  }
  // A write that fails leaves the ones before it on disk: what has to follow those runs all the same.
  const afterWrites = new Set();
  try {
    for (const { row, value } of sent) {
      const write = () => row.set(value, { models, person });
      await (row.field ? asSettingsField(row.key, write) : write());
      if (row.after) afterWrites.add(row.after);
    }
  } finally { for (const run of afterWrites) run(); }
  if (sent.some(({ row }) => row.emits === 'budget')) ctx.emitChanged('budget-changed');
  // Other open tabs repaint their Settings cards (a stale tab could otherwise
  // "save" its old checkbox state over this one with no feedback to either).
  if (sent.some(({ row }) => row.emits === 'settings')) ctx.emitChanged('settings-changed');
  // Editor / Terminal: saved as typed; a program Worca cannot find comes back as a warning on its field.
  const actionsWarnings = has('actions') ? Object.fromEntries(['editor', 'terminal']
    .map((k) => [k, launcherWarning(actionsSettings()[k], { findOnPath: (n) => findOnPath(n) })]).filter(([, w]) => w)) : null;
  return { actionsWarnings };
}

return { projectSettingsState, applyProjectSettingsPatch, checkModelRolesPatch, SETTINGS_PATCH_ROWS, applySettingsPatch };
}
