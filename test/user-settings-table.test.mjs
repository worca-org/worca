import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const HOME = tmpDir('worca-cc-settings-table-home-');
const FOLDER = tmpDir('worca-cc-settings-table-folder-');
const CONFIG_DIR = join(HOME, '.worca-cc');
const FILE = join(CONFIG_DIR, 'settings.json');
const prevEnv = {};
let server, settings, applySettingsPatch;

before(async () => {
  const env = { HOME, USERPROFILE: HOME, WORCA_TEST_ALLOW_HOME_FALLBACK: '1', WORCA_MOCK: '1', WORCA_FLAGS: '' };
  for (const [k, v] of Object.entries(env)) { prevEnv[k] = process.env[k]; process.env[k] = v; }
  server = await import('../ui/server.mjs');
  settings = await import('../src/core/settings.mjs');
  ({ _testing: { ctx: { applySettingsPatch } } } = server);
});

after(() => {
  for (const [k, v] of Object.entries(prevEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const FRESH = { flags: { requirements: true } };
const store = (value) => { mkdirSync(CONFIG_DIR, { recursive: true }); writeFileSync(FILE, JSON.stringify(value)); };
const stored = () => JSON.parse(readFileSync(FILE, 'utf8'));
beforeEach(() => { rmSync(CONFIG_DIR, { recursive: true, force: true }); store(FRESH); });

const MODEL = 'claude-sonnet-5-5';
const NOT_A_FOLDER = fileURLToPath(import.meta.url);

const ROWS = {
  root: { good: FOLDER, bad: NOT_A_FOLDER, frame: null, writeField: true },
  projectsRoot: { good: FOLDER, bad: NOT_A_FOLDER, frame: null, writeField: true },
  chat: { good: { notify: { done: false } }, bad: { sourceBranch: 'current' }, frame: 'settings-changed', writeField: true,
    back: { notify: { done: false, error: true, question: true, paused: true, away: true, prWatch: true }, channels: {}, scriptTools: true, suggestions: true, summariseCommands: true, replyToRuns: true, runStart: 'auto' } },
  pipelineCostLimitUsd: { good: 7, bad: -1, frame: 'budget-changed' },
  totalCostLimitUsd: { good: 70, bad: 'seven', frame: 'budget-changed' },
  costLimitResetPeriod: { good: 'weekly', bad: 'daily', frame: 'budget-changed' },
  humanRateUsdPerHour: { good: 50, bad: 0, frame: 'settings-changed' },
  askMaxTurns: { good: 20, bad: 0, frame: 'settings-changed' },
  askMaxBudgetUsd: { good: 5, bad: 0, frame: 'settings-changed' },
  askWeb: { good: { enabled: true, allowedDomains: ['example.com'] }, bad: { enabled: 'yes' }, frame: 'settings-changed' },
  smartNaming: { good: { trigger: 'manual' }, bad: { trigger: 'later' }, frame: 'settings-changed' },
  debugSpawnEnabled: { good: true, bad: 'yes', frame: 'settings-changed' },
  keepAwake: { good: false, bad: 'yes', frame: 'settings-changed' },
  chatLinksInPanel: { good: false, bad: 'yes', frame: 'settings-changed' },
  resumeAfterUsageLimit: { good: true, bad: 'yes', frame: null },
  autoGeneratePrDescription: { good: true, bad: 'yes', frame: 'settings-changed' },
  updateCheck: { good: false, bad: 'yes', frame: 'settings-changed' },
  titleModel: { good: MODEL, bad: 'no-such-model', frame: 'settings-changed' },
  hideBuiltinModels: { good: true, bad: 'yes', frame: 'settings-changed' },
  hideBuiltinEngines: { good: { codex: true }, bad: { claude: true }, frame: 'settings-changed' },
  theme: { good: 'dark', bad: 'neon', frame: 'settings-changed' },
  screensaver: { good: { enabled: true }, bad: { idleMinutes: 7 }, frame: 'settings-changed' },
  uiLevel: { good: 'advanced', bad: 'guru', frame: 'settings-changed' },
  flags: { good: { smartRunNaming: null }, bad: { noSuchFlag: true }, frame: null, writeField: true },
  autoWorkflowModel: { good: MODEL, bad: 'no-such-model', frame: 'settings-changed' },
  prDescriptionModel: { good: MODEL, bad: 'no-such-model', frame: 'settings-changed' },
  memoryDefrag: { good: { model: MODEL, effort: 'high' }, bad: { effort: 'high' }, frame: 'settings-changed' },
  agentGenModel: { good: { model: MODEL, effort: 'high' }, bad: { effort: 'high' }, frame: 'settings-changed' },
  namingModel: { good: { model: MODEL, effort: 'high' }, bad: { effort: 'high' }, frame: 'settings-changed' },
  commandSummaryModel: { good: { model: MODEL, effort: 'high' }, bad: { effort: 'high' }, frame: 'settings-changed' },
  secondOpinionModel: { good: { model: MODEL, effort: 'high' }, bad: { effort: 'high' }, frame: 'settings-changed' },
  workspaceScan: { good: { scanModel: MODEL, agentModel: 'sonnet', agentEffort: 'high' }, bad: { agentModel: 'sonnet' }, frame: 'settings-changed',
    back: { scanModel: MODEL, scanEffort: null, agentModel: 'sonnet', agentEffort: 'high' } },
  runEngine: { good: 'codex', bad: 'abacus', frame: 'settings-changed', writeField: true },
  execEnv: { good: 'docker', bad: 'moon', frame: null, writeField: true },
  e2bMaxSandboxes: { good: 4, bad: 0, frame: null, writeField: true },
  e2bMaxWaitMin: { good: 30, bad: 0, frame: null, writeField: true },
  dockerMaxSandboxes: { good: 4, bad: 0, frame: null, writeField: true },
  dockerMaxWaitMin: { good: 30, bad: 0, frame: null, writeField: true },
  dockerSandbox: { good: { pids: 256 }, bad: { colour: 'red' }, frame: null, writeField: true },
  stepModels: { good: { claude: { implementer: { model: MODEL } } }, bad: { abacus: {} }, frame: 'settings-changed', writeField: true },
  designModels: { good: { claude: { lead: { model: MODEL } } }, bad: { abacus: {} }, frame: 'settings-changed', writeField: true },
  modelRoles: { good: { claude: { quick: { model: MODEL } } }, bad: { abacus: {} }, frame: 'settings-changed', writeField: true },
  utilityModels: { good: { codex: { title: { effort: 'high' } } }, bad: { abacus: {} }, frame: 'settings-changed', writeField: true },
  askEngine: { good: 'codex', bad: 'abacus', frame: 'settings-changed', writeField: true },
  askModels: { good: { claude: { model: MODEL } }, bad: { abacus: null }, frame: 'settings-changed', writeField: true },
  requirementsInterview: { good: { effort: 'high' }, bad: { effort: 'enormous' }, frame: 'settings-changed', writeField: true },
  schedule: { good: { graceMin: 30 }, bad: { graceMin: -1 }, frame: 'settings-changed', writeField: true },
  nightMode: { good: { maxDecisions: 3 }, bad: [], frame: 'settings-changed' },
  nightModeToggle: { good: 'on', bad: 'maybe', frame: 'settings-changed' },
  sync: { good: { remote: 'upstream' }, bad: { remote: 'https://example.com/r' }, frame: 'settings-changed' },
  networkWait: { good: { maxWaitMin: 30 }, bad: { maxWaitMin: 0 }, frame: 'settings-changed' },
  runLimits: { good: { maxConcurrentRuns: 2 }, bad: { maxConcurrentRuns: 0 }, frame: 'settings-changed' },
  actions: { good: { maxCheckouts: 4 }, bad: { maxCheckouts: 0 }, frame: 'settings-changed' },
  tagDimensions: { good: [{ key: 'team', label: 'Team', values: ['web'], required: false }], bad: [{ key: '' }], frame: 'settings-changed', writeField: true },
  enforceTags: { good: true, bad: 'yes', frame: 'settings-changed', writeField: true },
};

async function eachRow(rows, check) {
  const wrong = [];
  for (const [key, row] of rows) {
    store(FRESH);
    try { await check(key, row); } catch (e) { wrong.push(`${key}: ${e.message.split('\n').slice(0, 6).join(' ')}`); }
  }
  assert.deepEqual(wrong, []);
}

const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

test('USER_SETTINGS has one row per key, and each row reads back what it wrote', async () => {
  const { USER_SETTINGS } = settings;
  assert.equal(new Set(USER_SETTINGS.map((r) => r.key)).size, USER_SETTINGS.length);
  await eachRow(USER_SETTINGS.map((r) => [r.key, r]), async (key, row) => {
    store({});
    assert.deepEqual(row.read(), row.default, 'nothing stored reads as the default');
    const good = key === 'flags' ? FRESH.flags : ROWS[key].good;
    await row.write(good);
    assert.deepEqual(row.read(), ROWS[key].back ?? (plain(good) && plain(row.default) ? { ...row.default, ...good } : good));
  });
});

const TWO_MODELS = { models: [{ id: 'first' }, { id: 'second' }] };
const OTHER_SAVES = {
  addGlobalModel: [{ id: 'third' }], updateGlobalModel: ['first', { label: 'One' }], removeGlobalModel: ['first'],
  updateProvider: ['openai', { maxConcurrent: 2 }], updateOpenRouter: [{ maxConcurrent: 2 }], updateSpeech: [{ tts: { speed: 2 } }],
  updateImages: [{ price: 1 }], updateSound: [{ apiKey: null }], setNetworkProxy: [{ noProxy: 'acme.example' }],
  setOnboardingPrefs: [{ hidden: true }], setChatHomePinsFor: ['ada', []], setSecretVaultEnabled: [false], writeSettingsKeys: [{ added: 1 }],
};
const everySave = () => [
  ...settings.USER_SETTINGS.map((r) => [r.key, () => r.write(ROWS[r.key].good)]),
  ...Object.entries(OTHER_SAVES).map(([name, args]) => [name, () => settings[name](...args)]),
];

test('saves that run at the same time keep the change of each other', async () => {
  await eachRow(everySave(), async (key, save) => {
    store({ ...FRESH, ...TWO_MODELS });
    await save();
    const alone = stored();
    store({ ...FRESH, ...TWO_MODELS });
    const beside = {};
    const saved = save();
    for (const n of ['a', 'b', 'c', 'd', 'e', 'f']) {
      beside[n] = 1;
      await settings.writeSettingsKeys({ [n]: 1 });
    }
    await saved;
    assert.deepEqual(stored(), { ...alone, ...beside });
  });
});

