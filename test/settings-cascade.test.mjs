import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { resolveSetting, resolveRunEngine, resolveRunExecEnv, writeProjectSettings } from '../src/core/settings-cascade.mjs';
import * as settings from '../src/core/settings.mjs';
import { budgetStatus } from '../src/core/cost-budget.mjs';
import { teamCapsForTarget } from '../src/core/policy/gate.mjs';
import { effectiveNightConfig, effectiveNightConfigLocalOnly } from '../src/core/night/effective.mjs';
import { writeTeamPolicyPrefs } from '../src/core/config.mjs';
import { getDb, prepare } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const prev = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, ALLOW: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK };
const home = tmpDir('worca-cascade-home-');
process.env.HOME = home; process.env.USERPROFILE = home; process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
const dir = tmpDir('worca-cascade-proj-');
after(() => {
  for (const [k, v] of [['HOME', prev.HOME], ['USERPROFILE', prev.USERPROFILE], ['WORCA_TEST_ALLOW_HOME_FALLBACK', prev.ALLOW]]) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  rmSync(home, { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});

const writeUser = (obj) => {
  mkdirSync(join(home, '.worca-cc'), { recursive: true });
  writeFileSync(join(home, '.worca-cc', 'settings.json'), JSON.stringify(obj));
};
const writeProjectRow = ({ steps = {}, extra = {} } = {}) => {
  getDb();
  prepare(`INSERT INTO project_config (project_key, steps, custom_models, active_workflow_id, extra) VALUES (?, ?, '[]', NULL, ?)
    ON CONFLICT(project_key) DO UPDATE SET steps = excluded.steps, extra = excluded.extra`).run(projectKey(dir), JSON.stringify(steps), JSON.stringify(extra));
};
const TEAM_DOC = {
  schema: 1,
  fields: {
    'ask.maxTurns': { kind: 'default', value: 12 },
    'cost.humanRateUsd': { kind: 'default', value: 80 },
    'models.steps': { kind: 'default', value: { planner: { model: 'claude-opus-5-5', effort: 'high' } } },
  },
  workspaceRuns: {},
  catalogs: { guardrailSets: [], models: [] },
};
const withTeam = () => writeTeamPolicyPrefs(projectKey(dir), { present: true, docKnown: true, slug: 'acme/cascade', headSha: 'abc1234', delegateTo: null, doc: TEAM_DOC });
const pick = (r) => ({ value: r.value, source: r.source });

beforeEach(() => { writeUser({}); writeProjectRow({}); });

test('layer order: project > user > team default > built-in, per key', () => {
  assert.deepEqual(pick(resolveSetting('askMaxTurns', { projectDir: dir })), { value: 400, source: 'default' });
  withTeam();
  assert.deepEqual(pick(resolveSetting('askMaxTurns', { projectDir: dir })), { value: 12, source: 'team' });
  writeUser({ askMaxTurns: 30 });
  assert.deepEqual(pick(resolveSetting('askMaxTurns', { projectDir: dir })), { value: 30, source: 'user' });
  writeProjectRow({ extra: { settings: { askMaxTurns: 7 } } });
  withTeam();
  const r = resolveSetting('askMaxTurns', { projectDir: dir });
  assert.deepEqual(pick(r), { value: 7, source: 'project' });
  assert.deepEqual(r.layers, { project: 7, user: 30, team: 12, default: 400 });
  assert.deepEqual(pick(resolveSetting('askMaxTurns', { projectKey: projectKey(dir) })), { value: 7, source: 'project' }, 'by key too (Ask chats carry only the key)');
  assert.deepEqual(pick(resolveSetting('humanRateUsdPerHour', { projectDir: dir })), { value: 80, source: 'team' });
  assert.deepEqual(pick(resolveSetting('pipelineCostLimitUsd', { projectDir: dir })), { value: null, source: 'default' }, 'caps have no team layer: effectiveCap folds them');
});

const at = (path, value) => path.split('.').reduceRight((inner, key) => ({ [key]: inner }), value);
const memory = (pick) => (scope) => pick(settings.memoryCaps(scope));
const LEVELS = [
  { id: 'pipelineCostLimitUsd', a: 5, b: 50, unset: null, reads: { limit: settings.pipelineCostLimitUsd, budget: (scope) => budgetStatus(new Date(), { scope }).pipelineLimitUsd,
    gate: async (scope) => (await teamCapsForTarget({ projectDir: scope })).pipeline.cap } },
  { id: 'askMaxBudgetUsd', a: 1, b: 20, unset: null, reads: { limit: settings.askMaxBudgetUsd } },
  { id: 'askMaxTurns', a: 7, b: 300, unset: 400, reads: { limit: settings.askMaxTurns } },
  { id: 'humanRateUsdPerHour', a: 40, b: 90, reads: { rate: settings.humanRateUsdPerHour } },
  { id: 'contextMaxBytesPerFile', a: 1000, b: 9000, reads: { limit: settings.contextMaxBytesPerFile } },
  { id: 'contextMaxBytesTotal', a: 2000, b: 8000, reads: { limit: settings.contextMaxBytesTotal } },
  { id: 'skillMount', a: 'copy', b: 'symlink', reads: { mount: settings.skillMount } },
  { id: 'runUserClaudeSettings', a: false, b: true, unset: false, reads: { loads: settings.runUserClaudeSettings } },
  { id: 'askWeb', a: { enabled: false, allowedDomains: [] }, b: { enabled: true, allowedDomains: ['acme.example'] },
    reads: { web: (scope) => { const { enabled, allowedDomains } = settings.askWeb(scope); return { enabled, allowedDomains }; } } },
  { id: 'secretPaths', a: ['*.tfvars'], b: ['keys/**'], unset: [], reads: {} },
  { id: 'secretPathsUnmask', a: ['.env.example'], b: ['.env.test'], unset: [], reads: {} },
  { id: 'run.engine', key: 'runEngine', a: 'claude', b: 'codex', unset: 'claude', reads: { engine: (projectDir) => resolveRunEngine({ projectDir }).engine } },
  { id: 'run.execEnv', key: 'execEnv', a: 'local', b: 'docker', unset: 'local', reads: { place: (projectDir) => resolveRunExecEnv({ projectDir }).execEnv } },
  { id: 'memory.softBytesPerFile', a: 100, b: 900, reads: { cap: memory((m) => m.softBytesPerFile) } },
  { id: 'memory.maxBytesPerFile', a: 200, b: 800, reads: { cap: memory((m) => m.hardBytesPerFile) } },
  { id: 'memory.maxFilesPerScope', a: 3, b: 70, reads: { cap: memory((m) => m.maxFilesPerScope) } },
  { id: 'memory.hookMaxChars', a: 50, b: 400, reads: { cap: memory((m) => m.hookMaxChars) } },
  { id: 'memory.teamMaxFiles', a: 4, b: 60, reads: { cap: memory((m) => m.teamMaxFiles) } },
  ...['writes', 'files', 'bytesPct', 'alwaysOnBytes'].map((name) => ({ id: `memory.defrag.${name}`, a: 5, b: 90, reads: { threshold: memory((m) => m.defrag[name]) } })),
  ...[['allowCostCapOverride', false, true], ['maxDecisions', 2, 40], ['enabled', false, true]].map(([name, a, b]) => ({ id: `nightMode.${name}`, a, b,
    reads: { away: (projectDir) => effectiveNightConfig(projectDir).config[name], offline: (projectDir) => effectiveNightConfigLocalOnly(projectDir).config[name] } })),
];

test('a value set for a project counts in that project, lower or higher than the machine\'s, and nowhere else, not in a workspace either; cleared, the machine\'s counts again', async () => {
  const other = tmpDir('worca-cascade-other-');
  for (const { id, key = id, a, b, unset, reads } of LEVELS) {
    const seen = async (scope) => Object.fromEntries(await Promise.all(Object.entries({ setting: (projectDir) => resolveSetting(id, { projectDir }).value, ...reads })
      .map(async ([name, read]) => [name, await read(scope)])));
    const all = (value) => Object.fromEntries(['setting', ...Object.keys(reads)].map((name) => [name, value]));
    for (const [project, machine] of [[a, b], [b, a]]) {
      const say = `${id}: project ${JSON.stringify(project)}, machine ${JSON.stringify(machine)}`;
      writeUser(at(key, machine));
      writeProjectSettings({ projectDir: dir }, { [id]: project });
      assert.deepEqual(await seen(dir), all(project), say);
      assert.deepEqual(await seen(other), all(machine), `${say}, in another project`);
      assert.deepEqual(resolveSetting(id, { projectDir: dir, workspace: true }).value, machine, `${say}, in a workspace run`);
      writeUser({});
      assert.deepEqual(await seen(dir), all(project), `${say} taken away`);
      if (unset !== undefined) assert.deepEqual(await seen(other), all(unset), `${id}: set nowhere`);
      writeUser(at(key, machine));
      writeProjectSettings({ projectDir: dir }, { [id]: null });
      assert.deepEqual(await seen(dir), all(machine), `${say}, cleared`);
    }
  }
});
