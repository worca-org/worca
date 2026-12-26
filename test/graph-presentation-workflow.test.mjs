import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateGraph } from '../src/shared/graph/validate.mjs';
import { classifyLoops } from '../src/shared/graph/loops.mjs';
import { realPortsFn } from './helpers/graph-ports.mjs';
import { GRAPH_PRESENTATION_WORKFLOW } from '../src/core/graph/presentation-workflow.mjs';
import { checkRows } from './helpers/rows.mjs';

test('wf_presentation validates against the REAL sidecars: 0 errors, 0 warnings', () => {
  const { ok, errors, warnings } = validateGraph(GRAPH_PRESENTATION_WORKFLOW, realPortsFn());
  assert.deepEqual(errors, [], JSON.stringify(errors, null, 1));
  assert.deepEqual(warnings, [], JSON.stringify(warnings, null, 1));
  assert.equal(ok, true);
});

test('all six fix loops close on the or card and carry a cycle cap', () => {
  const { loopWireIds } = classifyLoops(GRAPH_PRESENTATION_WORKFLOW, realPortsFn());
  assert.deepEqual([...loopWireIds].sort(), ['w12', 'w14', 'w19', 'w25', 'w35', 'w36']);
  const cap = (id) => GRAPH_PRESENTATION_WORKFLOW.wires.find((w) => w.id === id).config.maxCycles;
  assert.equal(cap('w12'), 3);
  assert.equal(cap('w14'), 3);
  assert.equal(cap('w19'), 2);
  assert.equal(cap('w25'), 2);
  assert.equal(cap('w35'), 2);
  assert.equal(cap('w36'), 2);
});

test('wf_presentation wiring invariants: review→pdf→audio→bundle→export chain, terminal export, task consumers, checkpoints/barrier, optional-outputs wiring', async () => {
  await checkRows([
    { name: 'the bundle step sits between the review and the export, and gates it', run: () => {
      const w = (id) => GRAPH_PRESENTATION_WORKFLOW.wires.find((x) => x.id === id);
      const node = (id) => GRAPH_PRESENTATION_WORKFLOW.nodes.find((n) => n.id === id);
      assert.equal(node('n_bundle').kind, 'script');
      assert.equal(node('n_bundle').key, 'deckBundle');
      assert.deepEqual(w('w27').from, { node: 'n_review', port: 'pass' });
      assert.deepEqual(w('w27').to, { node: 'n_pdf', port: 'await' });
      assert.deepEqual(w('w30').from, { node: 'n_pdf', port: 'pass' });
      assert.deepEqual(w('w30').to, { node: 'n_audio', port: 'await' });
      assert.deepEqual(w('w22').from, { node: 'n_audio', port: 'pass' });
      assert.deepEqual(w('w22').to, { node: 'n_bundle', port: 'await' });
      assert.deepEqual(w('w23').from, { node: 'n_build', port: 'built' });
      assert.equal(GRAPH_PRESENTATION_WORKFLOW.wires.some((x) => x.id === 'w16'), false);
      assert.deepEqual(w('w24').from, { node: 'n_bundle', port: 'pass' });
      assert.deepEqual(w('w24').to, { node: 'n_export', port: 'await' });
    } },
    { name: 'the export step is terminal, and the request reaches both judging steps', run: () => {
      const w = (id) => GRAPH_PRESENTATION_WORKFLOW.wires.find((x) => x.id === id);
      assert.deepEqual(w('w20').from, { node: 'n_export', port: 'pass' });
      assert.deepEqual(w('w20').to, { node: 'n_end', port: 'result' });
      const taskConsumers = GRAPH_PRESENTATION_WORKFLOW.wires
        .filter((x) => x.from.node === 'n_task').map((x) => x.to.node).sort();
      assert.deepEqual(taskConsumers, ['n_clarify', 'n_export', 'n_narr', 'n_outputs', 'n_review']);
    } },
    { name: 'the checkpoints and the builder barrier are declared on the nodes', run: () => {
      const node = (id) => GRAPH_PRESENTATION_WORKFLOW.nodes.find((n) => n.id === id);
      assert.equal(node('n_narr').config.askQuestions, true);
      assert.equal(node('n_system').config.askQuestions, true);
      assert.equal(node('n_build').config.awaitAll, true);
      assert.equal(GRAPH_PRESENTATION_WORKFLOW.domain, 'presentation');
      assert.ok(Object.isFrozen(GRAPH_PRESENTATION_WORKFLOW.nodes[0].config));
    } },
    { name: 'the optional outputs: one fixed form, a barrier on the builder, and cards that skip themselves', run: () => {
      const w = (id) => GRAPH_PRESENTATION_WORKFLOW.wires.find((x) => x.id === id);
      const node = (id) => GRAPH_PRESENTATION_WORKFLOW.nodes.find((n) => n.id === id);
      assert.equal(node('n_outputs').key, 'deckOutputs');
      assert.equal(node('n_pdf').key, 'deckPdf');
      assert.equal(node('n_audio').key, 'deckAudio');
      assert.deepEqual(w('w37').from, { node: 'n_outputs', port: 'answers' });
      assert.deepEqual(w('w37').to, { node: 'n_build', port: 'answers' });
      const intoCards = GRAPH_PRESENTATION_WORKFLOW.wires
        .filter((x) => x.from.node === 'n_outputs').map((x) => x.to.node);
      assert.deepEqual(intoCards, ['n_build']);
    } },
  ]);
});
