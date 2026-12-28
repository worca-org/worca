import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { checkRows } from './helpers/rows.mjs';
import * as settings from '../src/core/settings.mjs';
import { resolveModelEnv } from '../src/core/config.mjs';
import { upstreamSettings } from '../src/core/bridge/registry.mjs';

useTempHome(after);
Object.assign(process.env, { WORCA_TEST_ALLOW_HOME_FALLBACK: '1', ACME_KEY: 'sk-from-env' });

const pair = { model: 'claude-sonnet-5-5', effort: 'high' };
const claude = { id: 'gateway', label: 'Gateway', env: { ANTHROPIC_BASE_URL: 'https://llm.acme.example', ANTHROPIC_AUTH_TOKEN: '${ACME_KEY}' } };
const grok = { id: 'grok', label: 'Grok', upstream: { provider: 'openai', api: 'openai-chat', model: 'grok-4.7', baseUrl: 'https://api.acme.example/v1', apiKey: '${ACME_KEY}' } };
const routed = { id: 'routed', label: 'Routed', upstream: { provider: 'openai', api: 'openai-chat', model: 'x-ai/grok-4.7' } };
const openai = { baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-plain-1', maxConcurrent: 6 };
const copilot = { githubToken: 'ghu_plain', login: 'ada', accountType: 'business' };
const copilotTermsOfOldReleases = { acknowledgedTerms: '2026-08-01T10:00:00.000Z', termsVersion: 1 };

const ADDED = {
  '1.2.0': { root: '/srv/worca', projectsRoot: '/srv/code', skillMount: 'copy', titleModel: 'claude-haiku-4-5', hideBuiltinModels: true, debugSpawnEnabled: true, pipelineCostLimitUsd: 7, totalCostLimitUsd: 70,
    costLimitResetPeriod: 'weekly', askMaxTurns: 20, askMaxBudgetUsd: 5, chat: { notify: { done: false }, channels: { 'acme-chat/slack': { enabled: false } } }, models: [claude] },
  '1.3.0': { autoWorkflowModel: pair.model, theme: 'dark', onboarding: { hidden: true, welcomeSeen: false } },
  '1.4.0': { hideBuiltinModelsChosen: true, models: [claude, grok, routed], providers: { openai, copilot: { ...copilot, ...copilotTermsOfOldReleases } }, humanRateUsdPerHour: 50,
    memory: { defrag: pair }, pythonPath: '/usr/bin/python3', scheduleGraceMin: 30, uiLevel: 'advanced' },
  '1.7.0': { askWeb: { enabled: true, allowedDomains: ['acme.example'] }, prDescriptionModel: pair.model, sync: { remote: 'upstream' }, workspaces: { scan: { scanModel: pair.model, scanEffort: null, agentModel: 'sonnet', agentEffort: 'high' } } },
  '1.8.0': { actions: { maxCheckouts: 4 }, nightMode: { maxDecisions: 3, strategy: 'weights' }, nightModeToggle: 'on' },
  '1.11.0': { askEngine: 'codex', askModels: { claude: { model: pair.model } }, runEngine: 'codex', stepModels: { codex: { implementer: { model: 'gpt-6.1-sol', effort: 'high' } } }, utilityModels: { codex: { title: { effort: 'high' } } }, resumeAfterUsageLimit: true },
  '1.12.0': { networkWait: { maxWaitMin: 30 }, tagDimensions: [{ key: 'team', label: 'Team', values: ['web'], required: false }], enforceTags: true, flags: { runTags: true, runLabels: true, keepAwake: false }, chatHomePins: { ada: ['plan'] } },
  '1.13.0': { agentGenModel: pair, namingModel: pair, smartNaming: { trigger: 'manual' } },
  '1.14.0': { autoGeneratePrDescription: true, commandSummaryModel: pair, modelRoles: { claude: { quick: { model: 'grok' } } }, requirementsInterview: { effort: 'high' }, updateCheck: false,
    networkProxy: { enabled: true, upstream: 'http://proxy.acme.example:8080', auth: 'ntlm', noProxy: 'acme.example' } },
  '1.15.0': { keepAwake: false, flags: { runLabels: true } },
  '1.19.0': { providers: { openai, copilot, openrouter: { apiKey: 'sk-or-1', maxConcurrent: 3 } }, designModels: { claude: { lead: { model: pair.model } } }, hideBuiltinEngines: { codex: true }, runLimits: { maxConcurrentRuns: 2 }, screensaver: { enabled: true }, secondOpinionModel: pair,
    flags: { runLabels: true, gitAutomations: true } },
  '1.21.0': { chatLinksInPanel: false, execEnv: 'docker', e2bMaxSandboxes: 4, dockerSandbox: { pids: 256 }, guideModel: pair, flags: { runLabels: true, gitAutomations: true, secretVault: false } },
  '1.23.0': { secretVault: { enabled: false }, flags: { runLabels: true, gitAutomations: true } },
};
const withoutRemovedFlag = ({ flags: { runTags, ...flags } = {} }) => (runTags ? { flags } : {});
const NO_LONGER_READ = ['hideBuiltinModelsChosen', 'guideModel'];

const READS = {
  ...Object.fromEntries(settings.USER_SETTINGS.map((row) => [row.key, row.read])),
  skillMount: settings.skillMount, pythonPath: settings.pythonPath, onboarding: settings.onboardingPrefs, networkProxy: settings.networkProxySettings,
  scheduleGraceMin: () => settings.scheduleDefaults().graceMin, memory: () => ({ defrag: settings.memoryDefragModel() }), workspaces: () => ({ scan: settings.workspaceScanModels() }),
  chatHomePins: () => ({ ada: settings.chatHomePinsFor('ada') }), secretVault: () => ({ enabled: settings.secretVaultSettingOn() }), models: settings.listGlobalModels,
  providers: () => ({ openai: settings.providerConfig('openai'), copilot: { ...copilotTermsOfOldReleases, ...settings.providerConfig('copilot') }, openrouter: settings.openRouterConfig() }),
};

test('a settings file of every released version reads with the same effect, and a save keeps the keys this version does not know', async () => {
  const file = settings.settingsFile();
  mkdirSync(dirname(file), { recursive: true });
  const text = (value) => `${JSON.stringify(value, null, 2)}\n`;
  let stored = { fromTheFuture: { on: [1] } };
  const runsOn = (model) => { const { baseUrl, apiKey, maxConcurrent } = upstreamSettings(model.upstream); return [baseUrl, apiKey, maxConcurrent]; };
  await checkRows(Object.entries(ADDED).map(([version, added]) => ({ name: version, run: async () => {
    stored = { ...stored, ...added };
    writeFileSync(file, text(stored));
    for (const key of Object.keys(stored)) if (READS[key]) assert.partialDeepStrictEqual({ [key]: READS[key]() }, { [key]: stored[key] });
    assert.deepEqual(Object.keys(stored).filter((key) => !READS[key]), ['fromTheFuture', ...NO_LONGER_READ.filter((key) => key in stored)]);
    assert.partialDeepStrictEqual(resolveModelEnv('gateway'), { ...claude.env, ANTHROPIC_AUTH_TOKEN: 'sk-from-env' });
    if (stored.providers) assert.deepEqual([runsOn(grok), runsOn(routed)], [['https://api.acme.example/v1', 'sk-from-env', 6], [openai.baseUrl, ...(stored.providers.openrouter ? ['sk-or-1', 3] : ['sk-plain-1', 8])]]);
    if (stored.flags) assert.equal(settings.keepAwakeEnabled(), false);
    if (stored.flags && 'secretVault' in { ...stored.flags, ...stored }) assert.equal(settings.secretVaultSettingOn(), false);
    assert.equal(settings.networkProxyEnabled(), 'networkProxy' in stored);
    assert.equal(readFileSync(file, 'utf8'), text(stored));
    await settings.setTheme('light');
    assert.equal(readFileSync(file, 'utf8'), text({ ...stored, ...withoutRemovedFlag(stored), theme: 'light' }));
  } })));
});
