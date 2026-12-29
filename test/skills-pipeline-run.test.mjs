import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { skillSetFixture as fixture, spawnRecord } from './helpers/skill-sets.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { readRunManifest } from '../src/core/run-manifest.mjs';
import { skillSkipReasonText } from '../src/core/skills-registry/texts.mjs';
import { _runOptsForTests as runOpts } from '../src/core/phases.mjs';

useTempHome(after);

function runners(seen) {
  const record = (ctx) => seen.push(spawnRecord(ctx));
  return {
    producer: async (ctx) => { record(ctx); return { status: 'ok', summary: 'ok' }; },
    verifier: async (ctx) => { record(ctx); return { status: 'ok', issues: [], review: { issues: [] }, summary: '' }; },
  };
}
const RO = { role: 'planner', prompt: 'p', systemPrompt: '', allowedTools: ['Read'] };

test('a run gives every agent the skills of its set before it starts, and leaves out the one that was switched off', async () => {
  const { dir, set } = await fixture();
  const seen = [];
  const orch = createOrchestrator({ projectDir: dir, prompt: 'x', auto: true, claude: { mock: true }, runners: runners(seen), mcpOptOut: [`${set.id}|skill:library:release-notes`] });
  assert.equal((await orch.run()).status, 'done');
  const base = join(orch.getState().pipelineDir, 'skills');
  const plugin = join(base, set.slug);
  assert.ok(seen.length >= 2);
  for (const r of seen) {
    assert.deepEqual(r.dirs, [plugin], 'every dispatch carries the set plugin');
    assert.ok(r.present, 'the plugin is on disk when the agent spawns (the CLI ignores a missing --plugin-dir path)');
    assert.deepEqual(r.skills, [['deploy-checklist']], 'the opted-out skill is not copied');
  }
  assert.deepEqual(runOpts(seen[0].ctx, RO).pluginDirs, [plugin]);
  assert.deepEqual(JSON.parse(readFileSync(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8')), { name: set.slug, version: '1.0.0', description: `Worca set ${set.name}` });
  const record = {
    base, plugins: [{ setId: set.id, setName: set.name, pluginName: set.slug, renamedPlugin: false, skills: ['deploy-checklist'] }],
    skipped: [{ setId: set.id, setName: set.name, skillId: 'skill:library:release-notes', name: 'release-notes', qualifiedName: `${set.slug}:release-notes`, reason: 'opted-out', why: skillSkipReasonText({ reason: 'opted-out' }) }],
    layer: { blocked: null, text: null },
  };
  assert.deepEqual((await readRunManifest(orch.getState().pipelineDir)).skillMount, record);
  assert.deepEqual(orch.getState().skillMount, record, 'the run page reads it off the state');
  assert.equal(orch._capsProbe, undefined, 'a mock run never probes claude');
  assert.ok(!(await readRunManifest(orch.getState().pipelineDir)).warnings.some((w) => /release-notes/.test(w)), 'an opt-out is a choice, not a warning');
});
