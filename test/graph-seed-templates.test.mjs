import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SEED_TEMPLATES, NODE_ID_MAP, FB_WIRE_MAP } from '../src/core/graph/seed-templates.mjs';
import { GRAPH_DEFAULT_WORKFLOW, deepFreeze } from '../src/core/graph/builtin-workflows.mjs';
import { NODE_ID_RE, WIRE_ID_RE, PORT_ID_RE } from '../src/shared/graph/constants.mjs';
import { validateGraph } from '../src/shared/graph/validate.mjs';
import { classifyLoops } from '../src/shared/graph/loops.mjs';
import { realPortsFn } from './helpers/graph-ports.mjs';

const ALL = [...SEED_TEMPLATES, GRAPH_DEFAULT_WORKFLOW];
const byId = Object.fromEntries(ALL.map((t) => [t.id, t]));
const PINS = {
  wf_full: [11, 17],
  'wf_no-clarify': [9, 13],
  'wf_provided-plan': [9, 14],
  'wf_full-no-decompose': [10, 15],
  'wf_quick-fix': [5, 6],
  'wf_clarify-implement': [7, 10],
  'wf_clarify-quick-fix': [6, 8],
  wf_default: [7, 10],
};
const VALVE = new Set(['and', 'or', 'combine']);
const node = (t, id) => t.nodes.find((n) => n.id === id);

const LOOP_OF = {
  refine: ['refiner', 'refiner'], review: ['reviewer', 'implementer'], webui: ['manualWebUiTesting', 'implementer'],
};
const EXPECTED_FB = {
  wf_full: { fb_0: 'refine', fb_1: 'review', fb_2: 'webui' },
  'wf_no-clarify': { fb_0: 'refine', fb_1: 'review' },
  'wf_provided-plan': { fb_0: 'refine', fb_1: 'review', fb_2: 'webui' },
  'wf_full-no-decompose': { fb_0: 'refine', fb_1: 'review', fb_2: 'webui' },
  'wf_quick-fix': { fb_0: 'review' },
  'wf_clarify-implement': { fb_0: 'review', fb_1: 'refine' },
  'wf_clarify-quick-fix': { fb_0: 'review' },
};

function resolveWireId(tpl, fromId, toId) {
  const outOf = (id) => tpl.wires.filter((w) => w.from.node === id);
  const hits = new Set();
  const queue = outOf(fromId).map((w) => ({ w, budget: w.config?.maxCycles ? w : null, hops: 1 }));
  while (queue.length) {
    const { w, budget, hops } = queue.shift();
    if (w.to.node === toId) { if (budget) hits.add(budget.id); continue; }
    const target = node(tpl, w.to.node);
    if (hops >= 4 || !target || !VALVE.has(target.kind)) continue;
    for (const nx of outOf(w.to.node)) {
      queue.push({ w: nx, budget: budget || (nx.config?.maxCycles ? nx : null), hops: hops + 1 });
    }
  }
  return hits.size === 1 ? [...hits][0] : null;
}

test('ids are unique, well-shaped, and every wire lands on a real node', () => {
  for (const t of ALL) {
    const ids = t.nodes.map((n) => n.id);
    assert.equal(new Set(ids).size, ids.length, `${t.id} unique node ids`);
    const wids = t.wires.map((w) => w.id);
    assert.equal(new Set(wids).size, wids.length, `${t.id} unique wire ids`);
    for (const id of ids) assert.match(id, NODE_ID_RE, `${t.id}/${id}`);
    for (const w of t.wires) {
      assert.match(w.id, WIRE_ID_RE, `${t.id}/${w.id}`);
      assert.ok(node(t, w.from.node), `${t.id}/${w.id} from`);
      assert.ok(node(t, w.to.node), `${t.id}/${w.id} to`);
      assert.match(w.from.port, PORT_ID_RE, `${t.id}/${w.id} from.port`);
      assert.match(w.to.port, PORT_ID_RE, `${t.id}/${w.id} to.port`);
    }
  }
});

test('NODE_ID_MAP: the 7 seed ids + wf_default, every target node exists', () => {
  assert.deepEqual(Object.keys(NODE_ID_MAP).sort(), Object.keys(PINS).sort());
  for (const [wfId, map] of Object.entries(NODE_ID_MAP)) {
    const t = byId[wfId];
    for (const [v1Id, nodeId] of Object.entries(map)) {
      assert.match(v1Id, /^s(_clarify|\d+_\d+)$/, `${wfId}: v1 stage id ${v1Id}`);
      assert.ok(node(t, nodeId), `${wfId}: ${v1Id} -> ${nodeId} exists`);
      assert.equal(node(t, nodeId).kind, 'agent', `${wfId}: ${nodeId} is an agent node`);
    }
    const agents = t.nodes.filter((n) => n.kind === 'agent').length;
    assert.equal(Object.keys(map).length, agents, `${wfId}: one overlay mapping per agent node`);
  }
});

test('FB_WIRE_MAP equals the dynamic (from,to) resolver over the seed graphs', () => {
  assert.deepEqual(Object.keys(FB_WIRE_MAP).sort(), Object.keys(PINS).sort());
  for (const [wfId, map] of Object.entries(FB_WIRE_MAP)) {
    const t = byId[wfId];
    const budgeted = t.wires.filter((w) => w.config?.maxCycles);
    assert.deepEqual(
      Object.values(map).sort(),
      budgeted.map((w) => w.id).sort(),
      `${wfId}: the map covers exactly the budget-bearing wires`,
    );
    for (const w of budgeted) {
      const direct = node(t, w.to.node);
      const to = VALVE.has(direct.kind)
        ? t.wires.find((x) => x.from.node === direct.id).to.node
        : w.to.node;
      assert.equal(resolveWireId(t, w.from.node, to), w.id, `${wfId}: resolve(${w.from.node}, ${to})`);
    }
    assert.equal(new Set(Object.values(map)).size, Object.keys(map).length, `${wfId}: distinct wire ids`);
    for (const fbId of Object.keys(map)) assert.match(fbId, /^fb_/, `${wfId}: ${fbId}`);
  }
});

test('FB_WIRE_MAP pins the fb_N ↔ wire PAIRING: wf_default off the REAL v1 row, every seed by loop role', () => {
  const t = byId['wf_clarify-implement'];
  assert.deepEqual({ ...FB_WIRE_MAP['wf_clarify-implement'] }, { fb_0: 'w9', fb_1: 'w5' });
  assert.deepEqual([t.wires.find((w) => w.id === 'w9').to.port, t.wires.find((w) => w.id === 'w5').to.port], ['fix', 'revise']);

  for (const [wfId, fbs] of Object.entries(EXPECTED_FB)) {
    const tpl = byId[wfId];
    assert.deepEqual(Object.keys(FB_WIRE_MAP[wfId]).sort(), Object.keys(fbs).sort(), `${wfId}: fb ids`);
    for (const [fbId, loop] of Object.entries(fbs)) {
      const [fromKey, toKey] = LOOP_OF[loop];
      const from = tpl.nodes.find((n) => n.key === fromKey).id;
      const to = tpl.nodes.find((n) => n.key === toKey).id;
      assert.equal(FB_WIRE_MAP[wfId][fbId], resolveWireId(tpl, from, to), `${wfId}.${fbId} is the ${loop} loop`);
    }
  }

  const v1 = {
    steps: [
      [{ id: 's_clarify', key: 'clarify' }],
      [{ id: 's0_0', key: 'planner' }],
      [{ id: 's1_0', key: 'refiner' }],
      [{ id: 's2_0', key: 'implementer' }],
      [{ id: 's3_0', key: 'reviewer' }],
    ],
    feedbacks: [
      { id: 'fb_refine', from: 's1_0', to: 's1_0' },
      { id: 'fb_review', from: 's3_0', to: 's2_0' },
    ],
  };
  const nodeMap = NODE_ID_MAP.wf_default;
  assert.deepEqual(Object.keys(nodeMap).sort(), v1.steps.flat().map((n) => n.id).sort());
  for (const n of v1.steps.flat()) {
    assert.equal(node(GRAPH_DEFAULT_WORKFLOW, nodeMap[n.id]).key, n.key, `${n.id} keeps its agent key`);
  }
  assert.deepEqual(Object.keys(FB_WIRE_MAP.wf_default).sort(), v1.feedbacks.map((f) => f.id).sort());
  for (const fb of v1.feedbacks) {
    assert.equal(
      FB_WIRE_MAP.wf_default[fb.id],
      resolveWireId(GRAPH_DEFAULT_WORKFLOW, nodeMap[fb.from], nodeMap[fb.to]),
      `${fb.id} resolves from the real (from,to)`,
    );
  }
});

test('the shipping constants are deep-frozen', () => {
  assert.ok(Object.isFrozen(SEED_TEMPLATES) && Object.isFrozen(NODE_ID_MAP) && Object.isFrozen(FB_WIRE_MAP));
  assert.ok(Object.isFrozen(GRAPH_DEFAULT_WORKFLOW));
  for (const t of ALL) {
    assert.ok(Object.isFrozen(t.nodes) && Object.isFrozen(t.nodes[0]) && Object.isFrozen(t.nodes[0].config));
    assert.ok(Object.isFrozen(t.wires) && Object.isFrozen(t.wires[0].from));
  }
  assert.throws(() => { SEED_TEMPLATES[0].nodes[0].x = 999; }, TypeError);
  const o = deepFreeze({ a: { b: 1 } });
  assert.ok(Object.isFrozen(o.a));
  assert.equal(deepFreeze(5), 5);
});

const LOOP_WIRES = {
  'wf_full': ['w12', 'w15', 'w5'],
  'wf_no-clarify': ['w10', 'w3'],
  'wf_provided-plan': ['w12', 'w2', 'w9'],
  'wf_full-no-decompose': ['w10', 'w13', 'w5'],
  'wf_quick-fix': ['w5'],
  'wf_clarify-implement': ['w5', 'w9'],
  'wf_clarify-quick-fix': ['w7'],
  'wf_default': ['w5', 'w9'],
};
const allGraphs = () => [...SEED_TEMPLATES, GRAPH_DEFAULT_WORKFLOW];

test('every seed graph validates against the REAL sidecars: 0 errors, 0 warnings', () => {
  const portsFn = realPortsFn();
  const graphs = allGraphs();
  assert.equal(graphs.length, 8);
  for (const tpl of graphs) {
    const { ok, errors, warnings } = validateGraph(tpl, portsFn);
    assert.deepEqual(errors, [], `${tpl.id} errors: ${JSON.stringify(errors, null, 1)}`);
    assert.deepEqual(warnings, [], `${tpl.id} warnings: ${JSON.stringify(warnings, null, 1)}`);
    assert.equal(ok, true);
  }
});

test('loop wires are exactly the budgeted feedback wires (Amendment f pins)', () => {
  const portsFn = realPortsFn();
  for (const tpl of allGraphs()) {
    const { loopWireIds } = classifyLoops(tpl, portsFn);
    assert.deepEqual([...loopWireIds].sort(), LOOP_WIRES[tpl.id], `${tpl.id} loop wires`);
    for (const w of tpl.wires) {
      const budgeted = !!(w.config && w.config.maxCycles !== undefined);
      assert.equal(budgeted, loopWireIds.has(w.id), `${tpl.id}.${w.id} budget placement`);
    }
  }
});

test('FB_WIRE_MAP names exactly the loop wires of each seed', () => {
  const portsFn = realPortsFn();
  for (const tpl of SEED_TEMPLATES) {
    const mapped = Object.values(FB_WIRE_MAP[tpl.id] || {}).sort();
    assert.deepEqual(mapped, [...classifyLoops(tpl, portsFn).loopWireIds].sort(), tpl.id);
  }
  assert.deepEqual(Object.values(FB_WIRE_MAP.wf_default).sort(),
    [...classifyLoops(GRAPH_DEFAULT_WORKFLOW, realPortsFn()).loopWireIds].sort());
});
