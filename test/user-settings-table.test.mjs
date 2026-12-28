import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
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
const ALL = Object.entries(ROWS);

async function framesOf(fn) {
  const types = [];
  const sock = { OPEN: 1, readyState: 1, send: (d) => types.push(JSON.parse(String(d)).type) };
  server._testing.ctx.sockets.add(sock);
  try { await fn(); } finally { server._testing.ctx.sockets.delete(sock); }
  return types.filter((t) => t === 'settings-changed' || t === 'budget-changed');
}
async function refusalOf(body) {
  try { await applySettingsPatch(body); } catch (e) { return { field: e.settingsCtx ?? null, message: e.message }; }
  return assert.fail(`the save landed: ${JSON.stringify(body)}`);
}
async function eachRow(rows, check) {
  const wrong = [];
  for (const [key, row] of rows) {
    store(FRESH);
    try { await check(key, row); } catch (e) { wrong.push(`${key}: ${e.message.split('\n').slice(0, 6).join(' ')}`); }
  }
  assert.deepEqual(wrong, []);
}

test('every key POST /api/settings knows has a row here', () => {
  assert.deepEqual(Object.keys(ROWS).sort(), [...settings.SETTINGS_POST_KEYS].sort());
});

test('a save of one key sends the frame that key sends, once', async () => {
  await eachRow(ALL, async (key, row) => {
    const frames = await framesOf(() => applySettingsPatch({ [key]: row.good }));
    assert.deepEqual(frames, row.frame ? [row.frame] : []);
  });
});

test('one save of many keys sends each frame once, the budget first', async () => {
  const frames = await framesOf(() => applySettingsPatch({ theme: 'dark', pipelineCostLimitUsd: 7, askMaxTurns: 20, totalCostLimitUsd: 70, uiLevel: 'advanced' }));
  assert.deepEqual(frames, ['budget-changed', 'settings-changed']);
});

test('a refused value names its key, writes nothing and sends no frame', async () => {
  await eachRow(ALL, async (key, row) => {
    const frames = await framesOf(async () => assert.equal((await refusalOf({ [key]: row.bad })).field, key));
    assert.deepEqual(frames, []);
    assert.deepEqual(stored(), FRESH);
  });
});

test('a refused second key leaves the first unwritten; only the scheduled-run defaults are refused after it is saved', async () => {
  await eachRow(ALL, async (key, row) => {
    const first = key === 'pipelineCostLimitUsd' ? { theme: 'dark' } : { pipelineCostLimitUsd: 7 };
    assert.equal((await refusalOf({ ...first, [key]: row.bad })).field, key);
    assert.deepEqual(stored(), key === 'schedule' ? { ...FRESH, ...first } : FRESH);
  });
});

test('a Worca folder saved beside a chat source branch moves nothing', async () => {
  for (const chat of [{ sourceBranch: 'current' }, { sourceBranchFixed: 'dev' }]) {
    assert.equal((await refusalOf({ root: FOLDER, chat })).field, 'chat');
    assert.deepEqual(stored(), FRESH);
  }
});

test('the Worca folder is saved first, then the chat, then the projects folder: what refuses there leaves the ones before', async () => {
  const badChat = { notify: { noSuchEvent: true } };
  assert.equal((await refusalOf({ projectsRoot: FOLDER, chat: badChat, root: FOLDER })).field, 'chat');
  assert.deepEqual(stored(), { ...FRESH, root: FOLDER });
  store(FRESH);
  assert.equal((await refusalOf({ theme: 'dark', projectsRoot: NOT_A_FOLDER, chat: { notify: { done: false } } })).field, 'projectsRoot');
  assert.deepEqual(stored(), { ...FRESH, chat: { notify: { done: false } } });
});

test('a save that cannot be written names the field only for the keys that always did', async () => {
  process.env.WORCA_FLAGS = 'requirements';
  try {
    await eachRow(ALL, async (key, row) => {
      rmSync(CONFIG_DIR, { recursive: true, force: true });
      writeFileSync(CONFIG_DIR, 'a file where the folder belongs');
      try {
        const { field, message } = await refusalOf({ [key]: row.good });
        assert.match(message, /EEXIST|ENOTDIR|ENOENT/);
        assert.equal(field, row.writeField ? key : null);
      } finally { rmSync(CONFIG_DIR, { force: true }); }
    });
  } finally { process.env.WORCA_FLAGS = ''; }
});

test('a model that runs on another engine is refused before anything else is checked', async () => {
  const { CODEX_BUILTIN_MODELS } = await import('../src/core/config.mjs');
  const id = CODEX_BUILTIN_MODELS[0].id;
  const pair = { model: id };
  const picks = { titleModel: id, autoWorkflowModel: id, prDescriptionModel: id, memoryDefrag: pair, agentGenModel: pair, namingModel: pair,
    commandSummaryModel: pair, secondOpinionModel: pair, workspaceScan: { scanModel: id }, requirementsInterview: pair };
  for (const [key, value] of Object.entries(picks)) {
    const { field, message } = await refusalOf({ pipelineCostLimitUsd: -1, [key]: value });
    assert.equal(field, key);
    assert.match(message, /This setting picks a model Claude Code can run$/);
  }
});

test('the requirements interview is read only while its area is on, as it was when the save began', async () => {
  store({});
  assert.deepEqual(await framesOf(() => applySettingsPatch({ requirementsInterview: { effort: 'high' } })), []);
  assert.equal(stored().requirementsInterview, undefined, 'ignored while the area is off');
  await applySettingsPatch({ flags: { requirements: true }, requirementsInterview: { effort: 'high' } });
  assert.deepEqual(stored(), FRESH, 'the save that turns the area on still ignores it');
  await applySettingsPatch({ flags: { requirements: null }, requirementsInterview: { effort: 'high' } });
  assert.deepEqual(stored(), { requirementsInterview: { effort: 'high' } }, 'the save that turns it off still writes it');
});

test('a body naming no known key clears the Worca folder; a known or retired key keeps it', async () => {
  store({ ...FRESH, root: FOLDER });
  await applySettingsPatch({ guideModel: { model: MODEL } });
  await applySettingsPatch({ theme: 'dark' });
  assert.equal(stored().root, FOLDER);
  await applySettingsPatch({ noSuchKey: 1 });
  assert.equal(stored().root, undefined);
});

test('a live run hears of an Away change once, after the save is complete', async (t) => {
  const heard = [];
  server._testing.ctx.runs.set('settings-table-run', { orch: { nightConfigChanged: () => heard.push(stored()) } });
  try {
    await applySettingsPatch({ theme: 'dark' });
    assert.deepEqual(heard, []);
    await applySettingsPatch({ nightMode: { maxDecisions: 3 }, nightModeToggle: 'on', enforceTags: true });
    assert.deepEqual(heard, [{ ...FRESH, theme: 'dark', nightMode: { maxDecisions: 3 }, nightModeToggle: 'on', enforceTags: true }]);
    await applySettingsPatch({ nightMode: { maxDecisions: 4 } });
    assert.equal(heard.length, 2);
    await applySettingsPatch({ nightModeToggle: 'off' });
    assert.equal(heard.length, 3);
    t.mock.method(server._testing.ctx.SETTINGS_PATCH_ROWS.find((r) => r.key === 'enforceTags'), 'set', async () => { throw new Error('the disk is full'); });
    await assert.rejects(applySettingsPatch({ nightMode: { maxDecisions: 5 }, enforceTags: false, actions: { editor: 'e' } }), /the disk is full/);
    assert.equal(heard.length, 4);
    assert.equal(heard[3].nightMode.maxDecisions, 5);
    const others = new Map(server._testing.ctx.runs);
    server._testing.ctx.runs.clear();
    server._testing.ctx.runs.set('settings-table-broken', { orch: { nightConfigChanged: () => { throw new Error('this run is ending'); } } });
    for (const [id, run] of others) server._testing.ctx.runs.set(id, run);
    try { await applySettingsPatch({ nightModeToggle: 'auto' }); } finally { server._testing.ctx.runs.delete('settings-table-broken'); }
    assert.equal(heard.length, 5);
  } finally { server._testing.ctx.runs.delete('settings-table-run'); }
});

test('what a save changes elsewhere follows it at once', async (t) => {
  await t.test('the model that names runs, for each setting it follows', async () => {
    const other = 'claude-opus-5-5';
    for (const [key, value] of [['namingModel', { model: other }], ['modelRoles', { claude: { quick: { model: other } } }]]) {
      store(FRESH);
      await applySettingsPatch({ smartNaming: null });
      assert.notEqual((await server._testing.ctx.namingPick()).model, other);
      await applySettingsPatch({ [key]: value });
      assert.equal((await server._testing.ctx.namingPick()).model, other, key);
    }
    store(FRESH);
    assert.equal((await server._testing.ctx.namingPick()).model, other, 'kept between saves');
    await applySettingsPatch({ smartNaming: { trigger: 'manual' } });
    assert.notEqual((await server._testing.ctx.namingPick()).model, other, 'smartNaming');
  });
  await t.test('the editor and terminal the Actions menu offers', async () => {
    await applySettingsPatch({ actions: { editor: 'first-editor' } });
    assert.equal(server._testing.ctx.builtins().editor.line, 'first-editor');
    await applySettingsPatch({ actions: { editor: 'second-editor' } });
    assert.equal(server._testing.ctx.builtins().editor.line, 'second-editor');
  });
  await t.test('whether this computer is kept awake', async (tt) => {
    const counted = tt.mock.method(server._testing.ctx.designBuilds, 'liveAgentCount', () => 0);
    await applySettingsPatch({ keepAwake: true });
    assert.equal(counted.mock.callCount(), 1);
  });
});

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

test('a save during which one read of the settings file fails loses no other setting', async (t) => {
  let left = 0;
  for (const name of ['openSync', 'readFileSync']) {
    const real = fs[name];
    t.mock.method(fs, name, (path, ...args) => {
      if (path === FILE && left > 0 && --left === 0) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      return real(path, ...args);
    });
  }
  syncBuiltinESMExports();
  try {
    await eachRow(everySave(), async (key, save) => {
      for (let nth = 1, failed = true; failed; nth += 1) {
        store({ ...FRESH, ...TWO_MODELS, kept: 1 });
        left = nth;
        await save().catch((err) => assert.equal(err.code, 'JSON_UNREADABLE'));
        failed = left === 0;
        left = 0;
        assert.equal(stored().kept, 1, `read ${nth} failed`);
      }
    });
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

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

test('the route has one row per setting, in the order they are saved', () => {
  assert.deepEqual(server._testing.ctx.SETTINGS_PATCH_ROWS.map((r) => r.key), settings.USER_SETTINGS.map((r) => r.key));
});

test('every setting has a visible name for its refusal, and GET /api/settings answers it', async () => {
  const { SETTINGS_FIELD_LABELS } = await import('../src/core/settings-errors.mjs');
  const keys = settings.USER_SETTINGS.map((r) => r.key);
  assert.deepEqual(keys.filter((key) => !Object.hasOwn(SETTINGS_FIELD_LABELS, key)), []);
  const http = server.app.listen(0, '127.0.0.1');
  try {
    await once(http, 'listening');
    const answer = await (await fetch(`http://127.0.0.1:${http.address().port}/api/settings`)).json();
    assert.deepEqual(keys.filter((key) => !Object.hasOwn(answer, key)), []);
  } finally { http.close(); }
});

test('a setting with a warning says what is used instead of a stored value it cannot read', async () => {
  const lines = [];
  const warn = console.warn;
  console.warn = (...a) => lines.push(a.join(' '));
  try {
    await eachRow(settings.USER_SETTINGS.filter((r) => r.warnTail).map((r) => [r.key, r]), (key, row) => {
      const read = (value) => { lines.length = 0; store({ [key]: value }); return row.read(); };
      if (row.kind === 'bool') {
        assert.deepEqual(read('junk'), row.default);
        assert.deepEqual(lines, [`[worca] invalid ${key} "junk"; ${row.warnTail}`]);
        return;
      }
      assert.deepEqual(read({ model: '' }), row.default);
      assert.deepEqual(lines, [`[worca] invalid ${key} {"model":""}; ${row.warnTail.model}`]);
      assert.deepEqual(read({ model: MODEL, effort: 'huge' }), { model: MODEL, effort: null });
      assert.deepEqual(lines, [`[worca] invalid ${key} {"model":"${MODEL}","effort":"huge"}; ${row.warnTail.effort}`]);
      assert.deepEqual(read({ model: '' }), row.default);
      assert.deepEqual(lines, [], 'the same bad value warns once');
    });
  } finally { console.warn = warn; }
});

test('a test that opens no home of its own reads no model pair, no engine map and no flag', async () => {
  const shapes = settings.USER_SETTINGS.filter((r) => r.kind === 'modelPair' || r.kind === 'engineMap' || r.key === 'flags');
  assert.equal(shapes.length, 8);
  delete process.env.WORCA_TEST_ALLOW_HOME_FALLBACK;
  try {
    assert.equal(settings.homeGuarded(), true);
    await eachRow(shapes.map((r) => [r.key, r]), (key, row) => {
      store({ [key]: key === 'flags' ? FRESH.flags : ROWS[key].good });
      assert.deepEqual(row.read(), row.default);
    });
  } finally { process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1'; }
  assert.equal(settings.homeGuarded(), false);
});
