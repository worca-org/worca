// test/ui-run-model-pill-engine.test.mjs — the run page's step pills show the model a node ran
// with on the run's engine (cascading-settings-design.md §4.5): another engine's configured model
// never ran, so it shows no pill (never a guess).
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const app = useSharedApp({ before, beforeEach, after });

const STEPPER = { version: 2, steps: [], graph: { wires: [], nodes: [
  { id: 'n1', kind: 'agent', model: 'claude-opus-4-8', effort: 'max' },
  { id: 'n2', kind: 'agent', model: 'gpt-5.5', effort: 'low' },
  { id: 'n3', kind: 'agent', model: 'my-proxy', effort: '' },
] } };

test('stepModelByNode keeps only what the run\'s engine ran', () => {
  const { window } = app;
  window.__np._setModels([
    { id: 'claude-opus-4-8', label: 'Opus 4.8', engine: 'claude' },
    { id: 'gpt-5.5', label: 'GPT-5.5', engine: 'codex' },
  ]);
  assert.deepEqual(window.__np.stepModelByNode(STEPPER, 'codex'), { n2: { model: 'gpt-5.5', effort: 'low' }, n3: { model: 'my-proxy', effort: '' } });
  assert.deepEqual(window.__np.stepModelByNode(STEPPER, 'claude'), { n1: { model: 'claude-opus-4-8', effort: 'max' }, n3: { model: 'my-proxy', effort: '' } });
  assert.deepEqual(Object.keys(window.__np.stepModelByNode(STEPPER)), ['n1', 'n3'], 'no engine = a Claude run');
});

test('stepModelByNode marks a node that ran the model its run\'s own overlay set; its pill says "Picked for this run only"', () => {
  const { window } = app;
  window.__np._setModels([{ id: 'claude-opus-4-8', label: 'Opus 4.8', engine: 'claude' }]);
  const stepper = { ...STEPPER, runOverlay: { nodes: { n1: { model: 'CLAUDE-OPUS-4-8', effort: 'max' }, n3: { model: 'claude-haiku-4-5' } } } };
  const by = window.__np.stepModelByNode(stepper, 'claude');
  assert.deepEqual(by.n1, { model: 'claude-opus-4-8', effort: 'max', perRun: true });
  assert.deepEqual(by.n3, { model: 'my-proxy', effort: '' }, 'the cell ran another model (a pinned pair or the run\'s engine won): not marked');
  assert.match(window.__np.stepModelPillHtml(by.n1), /<span class="sub-model-pill" title="Picked for this run only">/);
  // Visible too (a title is hover-only: touch, keyboard and screen-reader users never get it), like " · bridged".
  assert.match(window.__np.stepModelPillHtml(by.n1), />Opus 4\.8 · max · this run<\/span>$/);
  assert.doesNotMatch(window.__np.stepModelPillHtml(by.n3), /this run/);
  assert.doesNotMatch(window.__np.stepModelPillHtml(by.n3), /title=/);
  const fanOnly = window.__np.stepModelByNode({ ...STEPPER, runOverlay: { nodes: { n1: { fanOut: true } } } }, 'claude');
  assert.equal('perRun' in fanOnly.n1, false, 'an entry naming no model (fan-out only) leaves the model pill unmarked');
});

test('#1450: an empty node shows the observed model as the tool\'s pick, a Worca default says so, a mismatch titles "Asked for X, ran on Y"', () => {
  const { window } = app;
  window.__np._setModels([
    { id: 'claude-fable-5-2', label: 'Fable 5.2', engine: 'claude' },
    { id: 'claude-opus-5-5', label: 'Opus 5.5', engine: 'claude' },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', engine: 'claude' },
  ]);
  const stepper = { version: 2, steps: [], graph: { wires: [], nodes: [
    { id: 'e1', kind: 'agent', modelSource: null },
    { id: 'e2', kind: 'agent', modelSource: null },
    { id: 'w1', kind: 'agent', model: 'claude-opus-5-5', modelSource: 'worca-default' },
    { id: 'p1', kind: 'agent', model: 'claude-opus-5-5', modelSource: 'project' },
    { id: 'legacy', kind: 'agent' },
  ] } };
  const steps = [{ nodeId: 'e1', modelUsed: 'claude-fable-5-2' }, { nodeId: 'p1', modelUsed: 'claude-sonnet-5-5' }, { nodeId: 'w1', modelUsed: 'claude-opus-5-5-20261101' }];
  const by = window.__np.stepModelByNode(stepper, 'claude', steps);
  const shown = window.document.createElement('div');
  shown.innerHTML = window.__np.stepModelPillHtml(by.e1);
  assert.match(shown.textContent, /Fable 5\.2 · Claude Code's pick$/);
  assert.match(window.__np.stepModelPillHtml(by.e2), />Default · Claude Code decides<\/span>$/);
  assert.match(window.__np.stepModelPillHtml(by.w1), />Opus 5\.5 · Worca default<\/span>$/);
  assert.doesNotMatch(window.__np.stepModelPillHtml(by.w1), /title=/, 'a dated init id is the same model');
  assert.match(window.__np.stepModelPillHtml(by.p1), /title="Asked for Opus 5\.5, ran on Sonnet 5\.5"/);
  assert.equal(by.legacy, undefined, 'a pre-change node with nothing observed shows no pill');
});

test('a node pinned to another harness keeps its model; its pill names the harness', () => {
  const { window } = app;
  window.__np._setModels([{ id: 'claude-opus-4-8', label: 'Opus 4.8', engine: 'claude' }, { id: 'gpt-5.5', label: 'GPT-5.5', engine: 'codex' }]);
  const stepper = { version: 2, steps: [], graph: { wires: [], nodes: [{ id: 'n1', kind: 'agent', model: 'claude-opus-4-8', effort: 'max' }, { id: 'n2', kind: 'agent', model: 'gpt-5.5', effort: 'low', engine: 'codex' }] } };
  const by = window.__np.stepModelByNode(stepper, 'claude');
  assert.deepEqual(by.n2, { model: 'gpt-5.5', effort: 'low', engine: 'codex' });
  assert.match(window.__np.stepModelPillHtml(by.n2), />GPT-5\.5 · low · on OpenAI Codex<\/span>$/);
  assert.doesNotMatch(window.__np.stepModelPillHtml(by.n1), / · on /);
});
