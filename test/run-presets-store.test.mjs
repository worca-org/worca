import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { createPreset, deletePreset, duplicatePreset, listPresets, readPreset, updatePreset } from '../src/core/run-presets-store.mjs';
import { completeSnapshot, presetRefusals } from '../src/core/run-presets-check.mjs';

useTempHome(after, 'worca-run-presets-store-');

const SETUP = { workflowId: 'wf_default', guardrailsId: 'normal', sameAsSource: true, sourceBranch: 'main',
  title: 'T', prompt: 'P', promptMarkdown: '# M', extras: ['f'], featureBranch: 'feat/x', allowUnguardedEngine: true,
  overlay: { nodes: { n_plan: { model: 'claude-opus-5-5', effort: 'high' } } } };

test('a preset round-trips and never keeps the task, the new-branch name or a consent', () => {
  const p = createPreset({ name: 'Quick fix', scope: { kind: 'project', ref: 'api-12345678' }, setup: SETUP });
  const back = readPreset(p.id);
  assert.deepEqual(back.setup, { workflowId: 'wf_default', guardrailsId: 'normal', sameAsSource: true, sourceBranch: 'main',
    overlay: { nodes: { n_plan: { model: 'claude-opus-5-5', effort: 'high' } } } });
  for (const k of ['title', 'prompt', 'promptMarkdown', 'extras', 'featureBranch', 'allowUnguardedEngine']) assert.equal(k in back.setup, false, k);
  assert.deepEqual(back.scope, { kind: 'project', ref: 'api-12345678' });
});

test('a preset is for the person who made it: another one does not see, copy, change or delete it', () => {
  const p = createPreset({ name: 'Mine', scope: { kind: 'global' }, setup: SETUP }, { owner: 'ada' });
  const bob = { owner: 'bob' };
  assert.equal(readPreset(p.id, bob), null);
  assert.deepEqual(listPresets(bob), []);
  assert.throws(() => updatePreset(p.id, { name: 'Taken' }, bob), { code: 'NOT_FOUND' });
  assert.throws(() => duplicatePreset(p.id, bob), { code: 'NOT_FOUND' });
  assert.equal(deletePreset(p.id, bob), false);
  assert.deepEqual(readPreset(p.id, { owner: 'ada' }), p);
  assert.equal(deletePreset(p.id, { owner: 'ada' }), true);
  assert.equal(readPreset(p.id), null);
});

test('a preset keeps what the form showed for every step and loop, and its check names everything of it that is gone since', async () => {
  const setup = { workflowId: 'wf_mine', guardrailsId: 'mine', overlay: { nodes: { n_plan: { model: 'claude-opus-5-5' }, n_rev: { fanOut: false } } } };
  const node = (over) => ({ kind: 'agent', model: 'claude-sonnet-5-5', effort: 'high', engine: 'claude', fanOut: true, askQuestions: true, subagentModel: 'sonnet', ...over });
  const kept = completeSnapshot(setup, { nodes: { n_plan: node(), n_impl: node({ model: 'gpt-5.5', engine: 'codex', pinned: true }), n_rev: node(), n_sh: { kind: 'script' } }, wires: { w5: { maxCycles: 4 } } });
  const rest = { fanOut: true, askQuestions: true, subagentModel: 'sonnet' };
  assert.deepEqual(kept, { ...setup, overlay: { wires: { w5: { maxCycles: 4 } }, nodes: { n_plan: { model: 'claude-opus-5-5', ...rest },
    n_impl: { model: 'gpt-5.5', effort: 'high', engine: 'codex', ...rest }, n_rev: { model: 'claude-sonnet-5-5', effort: 'high', ...rest, fanOut: false } } } });

  const agent = (id, key) => ({ id, kind: 'agent', key, config: {} });
  const models = [{ id: 'claude-opus-5-5', efforts: ['high'] }, { id: 'claude-sonnet-5-5', efforts: ['high'] }, { id: 'gpt-5.5', efforts: ['high'], engine: 'codex' }];
  const ctx = { scope: { kind: 'project', ref: 'api-12345678' }, scopeExists: async () => true, models, engine: 'claude', guardrailExists: async () => true, defaultGuardrailsId: () => 'normal',
    assertWorkflow: async (id) => ({ id, nodes: [agent('n_plan', 'planner'), agent('n_impl', 'implementer'), agent('n_rev', 'reviewer')], wires: [{ id: 'w5' }] }) };
  const broken = async (over) => (await presetRefusals(kept, { ...ctx, ...over })).map((b) => `${b.item} ${b.ref}`);
  assert.deepEqual(await broken({}), []);
  assert.deepEqual(await broken({ scopeExists: async () => false }), ['project api-12345678']);
  assert.deepEqual(await broken({ guardrailExists: async () => false }), ['guardrails mine']);
  assert.deepEqual(await broken({ assertWorkflow: async () => { throw Object.assign(new Error('gone'), { code: 'NOT_FOUND' }); } }), ['workflow wf_mine']);
  assert.deepEqual(await broken({ assertWorkflow: async (id) => ({ id, nodes: [agent('n_plan', 'planner'), agent('n_impl', 'implementer')], wires: [] }) }), ['node n_rev', 'loop w5']);
  assert.deepEqual(await broken({ models: models.slice(1) }), ['model n_plan']);
  assert.deepEqual(await broken({ engineRefusal: async () => 'not signed in' }), ['engine claude']);
});
