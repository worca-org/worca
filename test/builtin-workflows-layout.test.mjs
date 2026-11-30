// test/builtin-workflows-layout.test.mjs — positions in the built-in graphs are hand-set, so no card may sit on
// another: not in a built-in, and not in a variant derived from one (requirements stage, slice, Test writer). A card
// is billed at its tallest fixed form (description footer plus a two-line run footer) with its label row above it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import * as builtins from '../src/core/graph/builtin-workflows.mjs';
import { LABEL_H, nodeSize } from '../src/shared/graph/geometry.mjs';
import { registryPortsFn } from '../src/core/graph/registry-ports.mjs';
import { loadAgentRegistry } from '../src/core/agent-registry.mjs';
import { loadScriptRegistry } from '../src/core/script-registry.mjs';

useTempHome(after);

const { withTestWriter } = builtins;

/** Every pair of cards of `graph` whose boxes (label row included) share area, as readable lines. */
function overlaps(graph, portsFn) {
  const boxes = graph.nodes.map((n) => {
    const ports = portsFn(n);
    assert.ok(ports, `${graph.id}/${n.id}: ports resolve, so the card is sized for real`);
    const { w, h } = nodeSize(n, ports, { describe: true, footerRows: 2 });
    return { id: n.id, left: n.x, right: n.x + w, top: n.y - LABEL_H, bottom: n.y + h };
  });
  return boxes.flatMap((a, i) => boxes.slice(i + 1)
    .filter((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
    .map((b) => `${a.id} × ${b.id}`));
}

test('no two cards overlap in any built-in graph or derived variant', () => {
  const agents = loadAgentRegistry(undefined, { userAgentsDir: null });
  const portsFn = registryPortsFn(agents,
    loadScriptRegistry({ userScriptsDir: null, includePlugins: false, agentKeys: Object.keys(agents) }));
  // Walked off the module's exports (the requirements and slice variants are among them), so a new built-in is
  // covered without being listed here.
  const graphs = Object.entries(builtins).filter(([name]) => name.startsWith('GRAPH_'));
  // The Test writer is added at resolve time, to a Shaper graph that has an implementer.
  const derived = graphs.filter(([name, g]) => name.startsWith('GRAPH_SHAPE_') && g.nodes.some((n) => n.id === 'n_impl'))
    .map(([name, g]) => [`withTestWriter(${name})`, withTestWriter(g)]);
  assert.ok(graphs.length >= 13 && derived.length >= 6, `walked ${graphs.length} built-ins, ${derived.length} variants`);
  const hits = [...graphs, ...derived].flatMap(([name, g]) => overlaps(g, portsFn).map((pair) => `${name}: ${pair}`));
  assert.deepEqual(hits, [], hits.join('\n'));
});
