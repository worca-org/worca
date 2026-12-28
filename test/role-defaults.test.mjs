import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createAskModels } from '../src/core/ask/models.mjs';
import { modelForJob, resolveJobModel } from '../src/core/model-roles.mjs';
import { ROLE_DEFAULT_HARNESSES, roleDefaultFor } from '../src/core/role-defaults.mjs';
import { isPremiumModel } from '../src/core/model-tiers.mjs';
import { settingsFile } from '../src/core/settings.mjs';
import { MODEL_ROLES } from '../src/shared/model-roles.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { withEnv } from './helpers/with-env.mjs';

useTempHome(after);

test('no model Worca picks by itself is a premium one', () => {
  for (const engine of ROLE_DEFAULT_HARNESSES) for (const role of MODEL_ROLES) {
    const pick = roleDefaultFor(engine, role);
    assert.ok(pick, `${engine}/${role}`);
    assert.equal(isPremiumModel(pick.model), false, `${engine}/${role} → ${pick.model}`);
  }
});

const owners = (id) => (/^claude-/.test(id) ? ['claude'] : /^gpt-/.test(id) ? ['codex'] : null);
const quick = { claude: { quick: { model: 'claude-haiku-4-5', effort: 'high' } } };
const everyday = { claude: { everyday: { model: 'claude-sonnet-5-5', effort: 'high' } } };
const runModel = 'claude-sonnet-5';
const gone = { inCatalog: (id) => id !== 'plugin-gone' };
const saveSettings = (settings) => { mkdirSync(dirname(settingsFile()), { recursive: true }); writeFileSync(settingsFile(), JSON.stringify(settings)); };

const ROWS = [
  ['the pick beats the slot, the role and the run', 'title', { explicit: { model: 'claude-opus-5-5', effort: 'max' }, roles: quick, runModel }, { titleModel: 'claude-haiku-5-5' }, ['claude-opus-5-5', 'max', 'explicit']],
  ['the slot beats the role and the run', 'chat', { roles: everyday, runModel }, { askModels: { claude: { model: 'claude-opus-5-5', effort: 'max' } } }, ['claude-opus-5-5', 'max', 'slot']],
  ['a slot with an effort only: the model of the role with that effort', 'awayDecider', { own: { effort: 'max' }, roles: { claude: { deep: { model: 'claude-opus-5-5', effort: 'high' } } } }, {}, ['claude-opus-5-5', 'max', 'role']],
  ['a slot whose model is gone: the role with its own effort', 'commandSummary', { ...gone, roles: quick }, { commandSummaryModel: { model: 'plugin-gone', effort: 'max' } }, ['claude-haiku-4-5', 'high', 'role']],
  ['the role beats the run', 'title', { roles: quick, runModel }, {}, ['claude-haiku-4-5', 'high', 'role']],
  ['the run beats Worca\'s default', 'title', { runModel }, {}, ['claude-sonnet-5', 'low', 'run-model']],
  ['a run model of another engine: Worca\'s default', 'title', { runModel: 'gpt-5.5' }, {}, ['claude-haiku-5-5', 'low', 'worca-default']],
  ['nothing set: Worca\'s default', 'title', {}, {}, ['claude-haiku-5-5', 'low', 'worca-default']],
  ['the tool decides, signed in or not', 'title', { roles: { claude: { quick: { cliDecides: true } } }, claudeAuth: 'signed-out', runModel }, {}, [null, undefined, 'cli-decides']],
  ['signed out and nothing set: a refusal', 'title', { claudeAuth: 'signed-out' }, {}, [null, 'low', 'none', 'model-role-unset']],
  ['an engine without defaults: its own model', 'title', { engine: 'gemini' }, {}, [null, 'low', 'tool-decides']],
  ['the pick of a chat stays although the model list lost it', 'chat', { ...gone, roles: everyday }, { askModels: { claude: { model: 'plugin-gone', effort: 'high' } } }, ['plugin-gone', 'high', 'slot']],
];

test('which model a job runs on: the pick, then the slot, then the role, then the run, then the default, else a refusal', async () => {
  const seen = ({ model, effort, source, refusal }) => [model, effort, source, ...(refusal ? [refusal.code] : [])];
  await withEnv({ WORCA_TEST_ALLOW_HOME_FALLBACK: '1' }, () => checkRows([
    ...ROWS.map(([name, job, ctx, settings, want]) => ({ name, run: () => {
      saveSettings(settings);
      assert.deepEqual(seen(resolveJobModel(job, { owners, claudeAuth: 'signed-in', roles: {}, ...ctx })), want);
    } })),
    { name: 'the sign-in is asked for only when the default is at stake', run: async () => {
      saveSettings({});
      let asked = 0;
      const ctx = { owners, claudeAuth: 'unknown', probeAuth: async () => { asked += 1; return 'signed-out'; } };
      assert.deepEqual([seen(await modelForJob('title', { ...ctx, roles: quick })), asked], [['claude-haiku-4-5', 'high', 'role'], 0]);
      assert.deepEqual([seen(await modelForJob('title', { ...ctx, roles: {} })), asked], [[null, 'low', 'none', 'model-role-unset'], 1]);
    } },
    { name: 'a chat whose model is refused is offered no other one in its place', run: async () => {
      const refusal = { code: 'model-role-unset', message: 'Pick a model', role: 'everyday' };
      const { askCatalog } = createAskModels({ listModels: async () => [{ id: 'claude-opus-5-5', efforts: ['high'] }], pluginModels: () => [], effortless: () => new Set(), warmAuth: async () => {}, notInstalled: () => null,
        askPrefs: () => ({ engine: 'claude', slots: {}, refusals: { claude: refusal } }) });
      const { askEngine, default: pick, refusals } = await askCatalog();
      assert.deepEqual([askEngine, pick, refusals], ['claude', null, { claude: refusal }]);
    } },
  ]));
});
