// test/ui-run-model-pill-engine.test.mjs — the run page's step pills show the model a node ran
// with on the run's engine (cascading-settings-design.md §4.5): another engine's configured model
// never ran, so it shows no pill (never a guess).
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { readIndexHtml } from '../src/core/read-index-html.mjs';

const trackDom = useDomRelease(afterEach);
const appPath = fileURLToPath(new URL('../ui/public/app.js', import.meta.url));

async function boot() {
  const dom = trackDom(new JSDOM(readIndexHtml(), { url: 'http://localhost:4319/' }));
  const { window } = dom;
  window.Element.prototype.scrollIntoView = function () {};
  window.WebSocket = class { constructor() { this.readyState = 1; } send() {} close() {} addEventListener() {} };
  window.fetch = () => Promise.resolve({ ok: true, status: 200, json: async () => ({ config: { steps: {}, customModels: [] }, models: [], efforts: [], projects: [] }) });
  for (const k of ['window', 'document', 'location', 'localStorage', 'WebSocket', 'fetch', 'navigator']) {
    try { Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true }); } catch { /* read-only */ }
  }
  globalThis.window = window; globalThis.document = window.document;
  await import(pathToFileURL(appPath).href + `?b=${Date.now()}_${Math.random()}`);
  await new Promise((r) => setTimeout(r, 0));
  return { window };
}

const STEPPER = { version: 2, steps: [], graph: { wires: [], nodes: [
  { id: 'n1', kind: 'agent', model: 'claude-opus-4-8', effort: 'max' },
  { id: 'n2', kind: 'agent', model: 'gpt-5.5', effort: 'low' },
  { id: 'n3', kind: 'agent', model: 'my-proxy', effort: '' },
] } };

test('stepModelByNode keeps only what the run\'s engine ran', async () => {
  const { window } = await boot();
  window.__np._setModels([
    { id: 'claude-opus-4-8', label: 'Opus 4.8', engine: 'claude' },
    { id: 'gpt-5.5', label: 'GPT-5.5', engine: 'codex' },
  ]);
  assert.deepEqual(window.__np.stepModelByNode(STEPPER, 'codex'), { n2: { model: 'gpt-5.5', effort: 'low' }, n3: { model: 'my-proxy', effort: '' } });
  assert.deepEqual(window.__np.stepModelByNode(STEPPER, 'claude'), { n1: { model: 'claude-opus-4-8', effort: 'max' }, n3: { model: 'my-proxy', effort: '' } });
  assert.deepEqual(Object.keys(window.__np.stepModelByNode(STEPPER)), ['n1', 'n3'], 'no engine = a Claude run');
});

test('stepModelByNode marks a node that ran the model its run\'s own overlay set; its pill says "Picked for this run only"', async () => {
  const { window } = await boot();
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

test('#1450: an empty node shows the observed model as the tool\'s pick, a Worca default says so, a mismatch titles "Asked for X, ran on Y"', async () => {
  const { window } = await boot();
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
  assert.match(window.__np.stepModelPillHtml(by.e1), />Fable 5\.2 · Claude Code's pick<\/span>$/);
  assert.match(window.__np.stepModelPillHtml(by.e2), />Default · Claude Code decides<\/span>$/);
  assert.match(window.__np.stepModelPillHtml(by.w1), />Opus 5\.5 · Worca default<\/span>$/);
  assert.doesNotMatch(window.__np.stepModelPillHtml(by.w1), /title=/, 'a dated init id is the same model');
  assert.match(window.__np.stepModelPillHtml(by.p1), /title="Asked for Opus 5\.5, ran on Sonnet 5\.5"/);
  assert.equal(by.legacy, undefined, 'a pre-change node with nothing observed shows no pill');
});

test('a node pinned to another harness keeps its model; its pill names the harness', async () => {
  const { window } = await boot();
  window.__np._setModels([{ id: 'claude-opus-4-8', label: 'Opus 4.8', engine: 'claude' }, { id: 'gpt-5.5', label: 'GPT-5.5', engine: 'codex' }]);
  const stepper = { version: 2, steps: [], graph: { wires: [], nodes: [{ id: 'n1', kind: 'agent', model: 'claude-opus-4-8', effort: 'max' }, { id: 'n2', kind: 'agent', model: 'gpt-5.5', effort: 'low', engine: 'codex' }] } };
  const by = window.__np.stepModelByNode(stepper, 'claude');
  assert.deepEqual(by.n2, { model: 'gpt-5.5', effort: 'low', engine: 'codex' });
  assert.match(window.__np.stepModelPillHtml(by.n2), />GPT-5\.5 · low · on OpenAI Codex<\/span>$/);
  assert.doesNotMatch(window.__np.stepModelPillHtml(by.n1), / · on /);
});

// A row that recorded the selection it started with (model switch: orchestrator _execStep) labels its own cycle, and
// keeps #1450's marks from the row itself, so a switch that rewrites the cell never relabels a cycle that already ran.
test('stepModelFromSteps: a row\'s own selection carries the observed model, who decides, a Worca default and its harness', async () => {
  const { window } = await boot();
  window.__np._setModels([
    { id: 'claude-fable-5-2', label: 'Fable 5.2', engine: 'claude' },
    { id: 'claude-opus-5-5', label: 'Opus 5.5', engine: 'claude' },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', engine: 'claude' },
    { id: 'gpt-5.5', label: 'GPT-5.5', engine: 'codex' },
  ]);
  const stepper = { version: 2, steps: [], graph: { wires: [], nodes: [
    { id: 'd', kind: 'agent', model: 'claude-sonnet-5-5', modelSource: 'run' },             // switched after its default cycles ran
    { id: 'w', kind: 'agent', model: 'claude-opus-5-5', modelSource: 'worca-default' },
    { id: 's', kind: 'agent', model: 'claude-sonnet-5-5', modelSource: 'run' },             // switched off its Worca default
    { id: 'x', kind: 'agent', model: 'gpt-5.5', engine: 'codex', modelSource: 'template' },
    { id: 'legacy', kind: 'agent', model: 'claude-opus-5-5' },
  ] } };
  const steps = [
    { nodeId: 'd', executionId: 'x:d:1', cycle: 1, model: '', effort: '', modelUsed: 'claude-fable-5-2' },
    { nodeId: 'd', executionId: 'x:d:2', cycle: 2, model: '', effort: '' },
    { nodeId: 'd', executionId: 'x:d:3', cycle: 3, model: 'claude-sonnet-5-5', effort: 'high', modelUsed: 'claude-opus-5-5' },
    { nodeId: 'w', executionId: 'x:w:1', cycle: 1, model: 'claude-opus-5-5', effort: '', modelUsed: 'claude-opus-5-5-20261101' },
    { nodeId: 's', executionId: 'x:s:1', cycle: 1, model: 'claude-opus-5-5', effort: '' },
    { nodeId: 'x', executionId: 'x:x:1', cycle: 1, model: 'gpt-5.5', effort: 'low' },
    { nodeId: 'legacy', executionId: 'x:legacy:1', cycle: 1, model: '', effort: '' },
    { nodeId: 'legacy', executionId: 'x:legacy:2', cycle: 2 },                               // a row from before the field
  ];
  const by = window.__np.stepModelFromSteps(steps, stepper, 'claude');
  const keyOf = (nodeId, cycle) => `${nodeId}|x:${nodeId}:${cycle}`;   // execKey: nodeId|executionId on v2 rows
  const pill = (nodeId, cycle) => window.__np.stepModelPillHtml(by[keyOf(nodeId, cycle)]);
  assert.match(pill('d', 1), />Fable 5\.2 · Claude Code's pick<\/span>$/, 'a default row shows what its session started');
  assert.match(pill('d', 2), />Default · Claude Code decides<\/span>$/, 'before [init]: who decides, not the switched model');
  assert.match(pill('d', 3), />Sonnet 5\.5 · high<\/span>$/);
  assert.match(pill('d', 3), /title="Asked for Sonnet 5\.5, ran on Opus 5\.5"/);
  assert.match(pill('w', 1), />Opus 5\.5 · Worca default<\/span>$/);
  assert.doesNotMatch(pill('w', 1), /title=/, 'a dated init id is the same model');
  assert.doesNotMatch(pill('s', 1), /Worca default/, 'the cell was switched since: its source is no longer this row\'s');
  assert.match(pill('x', 1), />GPT-5\.5 · low · on OpenAI Codex<\/span>$/, 'judged on the step\'s own harness');
  assert.equal(pill('legacy', 1), '', 'a pre-#1450 cell: the default is no pill');
  assert.equal(keyOf('legacy', 1) in by, true);
  assert.equal(keyOf('legacy', 2) in by, false, 'a row without the field keeps the manifest\'s selection');
});
