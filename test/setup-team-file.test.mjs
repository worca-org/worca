import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const home = tmpDir('worca-team-file-');
const prev = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, T: process.env.WORCA_TEAM_SETUP };
process.env.HOME = home; process.env.USERPROFILE = home; delete process.env.WORCA_TEAM_SETUP;
after(() => {
  for (const [k, v] of [['HOME', prev.HOME], ['USERPROFILE', prev.USERPROFILE], ['WORCA_TEAM_SETUP', prev.T]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(home, { recursive: true, force: true });
});
const { checkTeamSetup, buildTeamSetup, TEAM_SETUP_KEYS } = await import('../src/core/setup/team-file.mjs');

test('a shared setup file has no network, provider or secret field and names upstream models', () => {
  const settings = { modelRoles: { claude: { deep: { model: 'copilot-claude-opus-5-5', effort: 'high' }, quick: { model: 'my-local-model' } } }, uiLevel: 'simple', pipelineCostLimitUsd: 5,
    smartNaming: { suggestTitle: false, suggestBranch: true, pattern: '{type}/{slug}', types: ['feat'], trigger: 'manual', addRunId: true },
    networkProxy: { enabled: true, upstream: 'http://p:8080' }, providers: { copilot: { githubToken: 'gho_abc' } }, theme: 'dark' };
  const catalog = [{ id: 'claude-opus-5-5', harnesses: ['claude'] }, { id: 'copilot-claude-opus-5-5', custom: 'global', bridged: 'copilot', upstreamModel: 'claude-opus-5.5', harnesses: ['claude'] },
    { id: 'my-local-model', custom: 'global', harnesses: ['claude'] }];
  const { doc, text, warnings } = buildTeamSetup({ settings, catalog });
  assert.equal(checkTeamSetup(JSON.parse(text)).ok, true);
  assert.deepEqual(doc.fields['models.roles'].value, { claude: { deep: { model: 'claude-opus-5-5', effort: 'high' } } });
  assert.equal(warnings.length, 1, 'the model only this machine knows is named as left out');
  assert.deepEqual(doc.fields['setup.smartNaming'].value, settings.smartNaming);
  assert.ok(Object.keys(doc.fields).every((k) => TEAM_SETUP_KEYS.includes(k)));
  assert.doesNotMatch(text, /networkProxy|providers|githubToken|gho_|p:8080|theme|my-local-model/);
});
