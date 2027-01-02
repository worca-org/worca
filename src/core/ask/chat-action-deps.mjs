import { readSettings } from '../settings.mjs';
import { resolveSetting, assertProjectSettingsPatch, settingIds, settingEntry } from '../settings-cascade.mjs';
import { agentSteps, listModels, assertSlotModels } from '../config.mjs';
import { listProjects } from '../projects.mjs';
import { readPrState } from '../runs/run-record.mjs';
import { runInBase } from '../runs/run-history.mjs';
import { projectDirOfRow } from '../runs/run-rows.mjs';
import { budgetStatus, readCostCapOverride } from '../cost-budget.mjs';
import { DIRECTION_MAX_CHARS } from '../directions.mjs';
import { WORKSPACE_SCAN_DEFAULT_MODELS } from '../graph/builtin-workflows.mjs';
import { createSettingsRegistry } from './settings-registry.mjs';

export function defaultSettingsRegistryDeps() {
  return {
    readSettings,
    roles: () => agentSteps().map(({ key, label }) => ({ key, label })),
    listModels: (dir) => listModels(dir || ''),
    assertSlotModels,
    resolveSetting,
    assertProjectSettingsPatch,
    projectSettingIds: (roles) => settingIds({ roles }).filter((id) => !(settingEntry(id) || {}).userOnly),
    projects: () => listProjects(),
    scanDefaults: WORKSPACE_SCAN_DEFAULT_MODELS,
  };
}

export function resumeBlocker(row, { budget = () => budgetStatus(), override = readCostCapOverride } = {}) {
  let b = null;
  try { b = budget(); } catch { return null; }
  if (b && b.blocked) return 'the total cost limit is reached — no Resume gets past it until the user raises or clears it in Settings';
  const cap = b ? b.pipelineLimitUsd : null;
  const spent = Number((row && row.total_cost_usd) || 0);
  if (cap != null && spent >= cap && !override(row.id)) return `the run reached its cost limit ($${Number(cap).toFixed(2)}) — ask the user to press Resume on the run's card beside the chat to confirm`;
  return null;
}

export function defaultChatActionDeps() {
  return { chatActions: {
    settings: createSettingsRegistry(defaultSettingsRegistryDeps()),
    prState: (id) => readPrState(id),
    inBase: (row) => runInBase(row, projectDirOfRow(row)),
    resumeBlocker: (row) => resumeBlocker(row),
    directionMaxChars: DIRECTION_MAX_CHARS,
  } };
}
