import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepOrder, loopSpans } from '../src/shared/graph/steps.mjs';
import { KEYED_KINDS } from '../src/shared/graph/constants.mjs';
import { shipped, shippedGraphs, fixer, fixerFirst } from './helpers/run-line-fixtures.mjs';

const labelsOf = (stepper) => {
  const label = new Map(stepper.graph.nodes.map((n) => [n.id, n.label]));
  return stepOrder(stepper).map((s) => label.get(s.id));
};
const colsOf = (stepper) => stepOrder(stepper).map((s) => s.col);

const ORDERS = {
  wf_default: ['Clarify', 'Plan', 'Refine Plan', 'Implementation', 'Review Implementation'],
  'wf_provided-plan': ['Refine Plan', 'Decompose', 'Implementation', 'Review Implementation', 'Manual Tests Checklist',
    'Manual web UI testing'],
  wf_presentation: ['Deck Clarify', 'Deck Outputs', 'Narrative Spine', 'Visual System', 'Deck Builder', 'Deck Audit',
    'Deck Review', 'Deck PDF', 'Deck audio', 'Deck bundle', 'Deck Export'],
  wf_promo_video: ['Promo: setup', 'Prerequisites', 'Promo: brand references', 'Prerequisites check', 'Promo: explore',
    'Promo: voices', 'Promo: voice', 'Promo: brand', 'Promo: script', 'Promo: narrate', 'Promo: capture', 'Promo: mascot',
    'Promo: scenes', 'Promo: review', 'Promo: render'],
};

const handGraph = (extraNodes, extraWires) => {
  const base = fixer();
  const keep = new Set(['n_task', 'n_plan', 'n_build', 'n_review']);
  return { version: 2, graph: {
    nodes: [...base.graph.nodes.filter((n) => keep.has(n.id)), ...extraNodes],
    wires: [...base.graph.wires.filter((w) => ['w1', 'w2', 'w3'].includes(w.id)), ...extraWires],
  } };
};
const node = (id, kind, label, x = 0, y = 0) => ({ id, kind, label, x, y });
const wire = (id, from, to, loop = false) => ({ id, from: { node: from, port: 'out' }, to: { node: to, port: 'in' }, loop });

const fixerWithGhost = () => {
  const m = fixer();
  m.graph.wires.push(wire('w_ghost', 'n_ghost', 'n_fixer', true));
  return m;
};

const reordered = (m, f) => ({ ...m, graph: { ...m.graph, nodes: f(m.graph.nodes), wires: f(m.graph.wires) } });
const rotations = (list) => list.map((_, i) => (xs) => [...xs.slice(i % xs.length), ...xs.slice(0, i % xs.length)]);

test('stepOrder: the shipped workflows, in their own order', () => {
  for (const [id, labels] of Object.entries(ORDERS)) assert.deepEqual(labelsOf(shipped(id)), labels, id);
});

test('stepOrder: steps that run side by side share a column', () => {
  assert.deepEqual(colsOf(shipped('wf_presentation')), [0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(colsOf(shipped('wf_promo_video')), [0, 1, 1, 2, 3, 3, 4, 4, 5, 6, 6, 7, 8, 9, 10]);
});

test('stepOrder: every shipped graph lists each agent and script once and no helper card', () => {
  const graphs = shippedGraphs();
  assert.ok(graphs.length >= 18, `${graphs.length} shipped graphs`);
  for (const tpl of graphs) {
    const m = shipped(tpl.id);
    const ids = stepOrder(m).map((s) => s.id);
    const keyed = m.graph.nodes.filter((n) => KEYED_KINDS.includes(n.kind)).map((n) => n.id);
    assert.equal(new Set(ids).size, ids.length, `${tpl.id}: each step once`);
    assert.deepEqual([...ids].sort(), [...keyed].sort(), `${tpl.id}: the agents and scripts, no helper card`);
  }
});

test('stepOrder: a step fed only by loop wires sits just before the step that sends it work', () => {
  assert.deepEqual(labelsOf(fixer()), ['Plan', 'Build', 'Fixer', 'Review']);
  assert.deepEqual(labelsOf(fixerFirst()), ['Impl', 'Fix', 'Review']);
  const a = handGraph([node('n_or', 'or', 'OR'), node('n_fa', 'agent', 'FA'), node('n_fb', 'agent', 'FB')], [
    wire('w_l1', 'n_review', 'n_or', true), wire('w_a1', 'n_or', 'n_fa'), wire('w_a2', 'n_fa', 'n_fb'),
    wire('w_a3', 'n_fb', 'n_review'), wire('w_l2', 'n_review', 'n_fb', true)]);
  assert.deepEqual(labelsOf(a), ['Plan', 'Build', 'FA', 'FB', 'Review']);
  assert.deepEqual(colsOf(a), [0, 1, 2, 3, 4]);
  const b = handGraph([node('n_gated', 'agent', 'GatedFixer'), node('n_fixer2', 'agent', 'Fixer2')], [
    wire('w_l1', 'n_review', 'n_gated', true), wire('w_l2', 'n_gated', 'n_fixer2', true),
    wire('w_b1', 'n_fixer2', 'n_review')]);
  assert.deepEqual(labelsOf(b), ['Plan', 'Build', 'GatedFixer', 'Fixer2', 'Review']);
  assert.deepEqual(colsOf(b), [0, 1, 2, 3, 4]);
  const c = handGraph([node('n_review2', 'agent', 'Review 2'), node('n_fixer', 'agent', 'Fixer')], [
    wire('w_c1', 'n_review', 'n_review2'), wire('w_l1', 'n_review', 'n_fixer', true),
    wire('w_l2', 'n_review2', 'n_fixer', true), wire('w_c2', 'n_fixer', 'n_review')]);
  assert.deepEqual(labelsOf(c), ['Plan', 'Build', 'Fixer', 'Review', 'Review 2']);
  const d = handGraph([node('n_self', 'agent', 'Self')], [wire('w_l1', 'n_self', 'n_self', true),
    wire('w_d1', 'n_self', 'n_build')]);
  assert.deepEqual(labelsOf(d), ['Self', 'Plan', 'Build', 'Review']);
  const e = handGraph([node('n_u', 'agent', 'U', 0, 0), node('n_v', 'agent', 'V', 0, 100)], [
    wire('w_l1', 'n_u', 'n_v', true), wire('w_l2', 'n_v', 'n_u', true)]);
  assert.deepEqual(labelsOf(e), ['Plan', 'Build', 'Review', 'U', 'V']);
  assert.deepEqual(colsOf(e), [0, 1, 2, 3, 3]);
});

test('stepOrder: a cycle of loop-fed steps shares a column, and a step behind it comes after', () => {
  const m = handGraph([node('n_a', 'agent', 'A', 0, 0), node('n_b', 'agent', 'B', 0, 100), node('n_c', 'agent', 'C'),
    node('n_p', 'agent', 'P'), node('n_q', 'agent', 'Q', 0, 200)], [
    wire('w_l1', 'n_review', 'n_a', true), wire('w_l2', 'n_a', 'n_b', true), wire('w_l3', 'n_b', 'n_a', true),
    wire('w_c1', 'n_b', 'n_c'), wire('w_c2', 'n_c', 'n_review'), wire('w_l4', 'n_review', 'n_p', true),
    wire('w_p1', 'n_p', 'n_q')]);
  assert.deepEqual(labelsOf(m), ['Plan', 'Build', 'P', 'A', 'B', 'Q', 'C', 'Review']);
  assert.deepEqual(colsOf(m), [0, 1, 2, 3, 3, 3, 4, 5]);
  const three = handGraph([node('n_a', 'agent', 'A', 0, 0), node('n_b', 'agent', 'B', 0, 100),
    node('n_c', 'agent', 'C', 0, 200)], [wire('w_l1', 'n_review', 'n_a', true), wire('w_l2', 'n_a', 'n_b', true),
    wire('w_l3', 'n_b', 'n_c', true), wire('w_l4', 'n_c', 'n_a', true)]);
  for (const rot of rotations(three.graph.nodes)) {
    assert.deepEqual(labelsOf(reordered(three, rot)), ['Plan', 'Build', 'A', 'B', 'C', 'Review']);
    assert.deepEqual(colsOf(reordered(three, rot)), [0, 1, 2, 2, 2, 3]);
  }
});

const diamondChain = (width, stages) => {
  const nodes = [node('n_task', 'task', 'Task'), node('n_plan', 'agent', 'Plan', 300), node('n_rev', 'agent', 'Review', 600),
    node('n_end', 'end', 'End', 600, 400)];
  const wires = [wire('w1', 'n_task', 'n_plan'), wire('w2', 'n_plan', 'n_rev'), wire('w3', 'n_rev', 'n_end')];
  let prev = 'n_rev';
  for (let s = 0; s < stages; s++) {
    nodes.push(node(`n_or${s}`, 'or', `OR ${s}`, 1200 + s * 600));
    for (let k = 0; k < width; k++) {
      const id = `n_s${s}k${k}`;
      nodes.push(node(id, 'agent', `Check ${s}.${k}`, 900 + s * 600, k * 200));
      wires.push(wire(`w_${id}_in`, prev, id, s === 0), wire(`w_${id}_out`, id, `n_or${s}`, true));
    }
    prev = `n_or${s}`;
  }
  wires.push(wire('w_back', prev, 'n_rev'));
  return { version: 2, graph: { nodes, wires } };
};

test('stepOrder: a long chain of loop-fed steps costs little', () => {
  // Why: Wall time would count the load of the machine, and this limit would fail at random.
  const cpuMs = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };
  const t0 = cpuMs();
  stepOrder(diamondChain(2, 22));
  const spent = cpuMs() - t0;
  assert.ok(spent < 200, `22 stages took ${Math.round(spent)} ms of CPU`);
  const m = diamondChain(2, 30);
  const stages = Array.from({ length: 30 }, (_, s) => s);
  assert.deepEqual(labelsOf(m), ['Plan', ...stages.flatMap((s) => [`Check ${s}.0`, `Check ${s}.1`]), 'Review']);
  assert.deepEqual(colsOf(m), [0, ...stages.flatMap((s) => [s + 1, s + 1]), 31]);
});

test('stepOrder: the same order whatever the order of nodes and wires in the manifest', () => {
  const cases = [...Object.keys(ORDERS).map((id) => [id, shipped(id)]), ['fixer', fixer()], ['ghost', fixerWithGhost()]];
  for (const [name, m] of cases) {
    const want = stepOrder(m);
    assert.deepEqual(stepOrder(reordered(m, (xs) => [...xs].reverse())), want, `${name} reversed`);
    for (const rot of rotations([...m.graph.nodes, ...m.graph.wires])) {
      assert.deepEqual(stepOrder(reordered(m, rot)), want, `${name} rotated`);
      assert.deepEqual(stepOrder(reordered(m, (xs) => rot([...xs].reverse()))), want, `${name} reversed and rotated`);
    }
  }
  assert.deepEqual(stepOrder(fixerWithGhost()), stepOrder(fixer()), 'a wire from no node changes nothing');
});

test('stepOrder, loopSpans: nothing for a manifest without a graph', () => {
  const NONE = [null, undefined, {}, { version: 1, steps: [], feedbacks: [] }, { version: 2 }, { version: 2, graph: {} },
    { version: 2, graph: { nodes: null } }, { version: 2, graph: { nodes: [null], wires: [null] } }];
  for (const m of NONE) {
    assert.deepEqual(stepOrder(m), [], JSON.stringify(m));
    assert.deepEqual(loopSpans(m), [], JSON.stringify(m));
  }
  const holes = fixer();
  holes.graph.nodes.splice(2, 0, null);
  holes.graph.wires.splice(1, 0, null);
  assert.deepEqual(stepOrder(holes), stepOrder(fixer()));
  assert.deepEqual(loopSpans(holes), loopSpans(fixer()));
  const twice = handGraph([node('n_h', 'agent', 'H'), node('n_h', 'or', 'OR'), node('n_x', 'agent', 'X')], [
    wire('w_l1', 'n_review', 'n_h', true), wire('w_h1', 'n_h', 'n_x')]);
  assert.deepEqual(loopSpans(twice).map((s) => s.targets), [['n_h']]);
  const proto = { version: 2, graph: {
    nodes: [node('n_task', 'task', 'Task'), node('n_a', 'agent', 'A', 400), node('n_b', 'agent', 'B', 200),
      node('__proto__', 'agent', 'Proto'), node('n_mid', 'agent', 'Mid', 300)],
    wires: [wire('w1', 'n_task', 'n_a'), wire('w2', 'n_a', 'n_b'), wire('w3', 'n_a', '__proto__'), wire('w4', '__proto__', 'n_mid')],
  } };
  const want = stepOrder(proto);
  for (const rot of rotations([...proto.graph.nodes, ...proto.graph.wires])) {
    assert.deepEqual(stepOrder(reordered(proto, rot)), want, 'rotated');
    assert.deepEqual(stepOrder(reordered(proto, (xs) => rot([...xs].reverse()))), want, 'reversed and rotated');
  }
});

const spansByLabel = (stepper) => {
  const label = new Map(stepper.graph.nodes.map((n) => [n.id, n.label]));
  const l = (id) => label.get(id) ?? id;
  return loopSpans(stepper).map((s) => ({ ...s, from: l(s.from), to: l(s.to), senders: s.senders.map(l), targets: s.targets.map(l) }));
};

test('loopSpans: through helper cards to the real sender and target', () => {
  assert.deepEqual(spansByLabel(shipped('wf_provided-plan')), [
    { wireId: 'w2', from: 'Refine Plan', fromPort: 'revise', to: 'Refine Plan', senders: ['Refine Plan'],
      targets: ['Refine Plan'], maxCycles: 3, onExhausted: null },
    { wireId: 'w9', from: 'Review Implementation', fromPort: 'review', to: 'OR', senders: ['Review Implementation'],
      targets: ['Implementation'], maxCycles: 3, onExhausted: null },
    { wireId: 'w12', from: 'Manual web UI testing', fromPort: 'review', to: 'OR', senders: ['Manual web UI testing'],
      targets: ['Implementation'], maxCycles: 3, onExhausted: null },
  ]);
  const diamond = { version: 2, graph: {
    nodes: [node('n_task', 'task', 'Task'), node('n_r1', 'agent', 'R1'), node('n_r2', 'agent', 'R2'),
      node('n_or1', 'or', 'OR1'), node('n_or2', 'or', 'OR2'), node('n_and', 'and', 'AND'), node('n_impl', 'agent', 'Impl')],
    wires: [wire('w1', 'n_task', 'n_r1'), wire('w2', 'n_task', 'n_r2'), wire('w3', 'n_r1', 'n_or1'),
      wire('w4', 'n_r2', 'n_or1'), wire('w_loop', 'n_or1', 'n_or2', true), wire('w5', 'n_or2', 'n_and'),
      wire('w6', 'n_and', 'n_impl'), wire('w7', 'n_or2', 'n_impl')],
  } };
  assert.deepEqual(loopSpans(diamond), [{ wireId: 'w_loop', from: 'n_or1', fromPort: 'out', to: 'n_or2',
    senders: ['n_r1', 'n_r2'], targets: ['n_impl'], maxCycles: null, onExhausted: null }]);
  const deep = { version: 2, graph: {
    nodes: [node('n_task', 'task', 'Task'), node('n_r1', 'agent', 'R1'), node('n_and0', 'and', 'AND0'),
      node('n_or1', 'or', 'OR1'), node('n_or2', 'or', 'OR2'), node('n_and', 'and', 'AND'), node('n_impl', 'agent', 'Impl')],
    wires: [wire('w1', 'n_task', 'n_r1'), wire('w2', 'n_r1', 'n_and0'), wire('w3', 'n_and0', 'n_or1'),
      wire('w_loop', 'n_or1', 'n_or2', true), wire('w4', 'n_or2', 'n_and'), wire('w5', 'n_and', 'n_impl')],
  } };
  assert.deepEqual(loopSpans(deep).map((s) => [s.senders, s.targets]), [[['n_r1'], ['n_impl']]]);
  const ghost = loopSpans(fixerWithGhost()).find((s) => s.wireId === 'w_ghost');
  assert.deepEqual(ghost, { wireId: 'w_ghost', from: 'n_ghost', fromPort: 'out', to: 'n_fixer', senders: [],
    targets: ['n_fixer'], maxCycles: null, onExhausted: null });
});

test('loopSpans: Presentation, six wires, one target', () => {
  const rows = spansByLabel(shipped('wf_presentation')).map((s) => [s.wireId, s.maxCycles, s.senders, s.targets]);
  assert.deepEqual(rows, [
    ['w12', 3, ['Deck Audit'], ['Deck Builder']],
    ['w14', 3, ['Deck Review'], ['Deck Builder']],
    ['w19', 2, ['Deck Export'], ['Deck Builder']],
    ['w25', 2, ['Deck bundle'], ['Deck Builder']],
    ['w35', 2, ['Deck PDF'], ['Deck Builder']],
    ['w36', 2, ['Deck audio'], ['Deck Builder']],
  ]);
});

test('loopSpans: onExhausted rides along', () => {
  const spans = new Map(loopSpans(shipped('wf_default')).map((s) => [s.wireId, s]));
  assert.deepEqual({ maxCycles: spans.get('w5').maxCycles, onExhausted: spans.get('w5').onExhausted },
    { maxCycles: 1, onExhausted: 'clean' });
  assert.equal(spans.get('w9').onExhausted, null);
});

test('in every shipped graph a loop\'s target is not right of its sender', () => {
  for (const tpl of shippedGraphs()) {
    const m = shipped(tpl.id);
    const col = new Map(stepOrder(m).map((s) => [s.id, s.col]));
    for (const span of loopSpans(m)) {
      for (const t of span.targets) {
        for (const f of span.senders) {
          if (t === f) assert.ok(col.get(t) <= col.get(f), `${tpl.id} ${span.wireId}`);
          else assert.ok(col.get(t) < col.get(f), `${tpl.id} ${span.wireId}: ${t} (${col.get(t)}) must be left of ${f} (${col.get(f)})`);
        }
      }
    }
  }
});
