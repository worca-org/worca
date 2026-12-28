import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GRAPH_DEFAULT_WORKFLOW } from '../src/core/graph/builtin-workflows.mjs';
import { LIMITS } from '../src/shared/graph/constants.mjs';
import { validateGraph } from '../src/shared/graph/validate.mjs';
import { realPortsFn } from './helpers/graph-ports.mjs';
import { checkRows } from './helpers/rows.mjs';

const portsFn = realPortsFn();
const wire = (id, from, to, config) => {
  const [a, b] = [from, to].map((end) => { const [node, port] = end.split('.'); return { node, port }; });
  return { id, from: a, to: b, ...(config ? { config } : {}) };
};
const card = (id, kind, key, config = {}) => ({ id, kind, ...(key ? { key } : {}), x: 0, y: 0, config });
const shell = (config) => card('n_shell', 'script', 'shell', { ports: { inputs: [{ id: 'note', type: 'md', required: false }], outputs: [] }, ...config });

function changed(change) {
  const t = structuredClone(GRAPH_DEFAULT_WORKFLOW);
  change({
    node: (id) => t.nodes.find((n) => n.id === id),
    add: (...nodes) => t.nodes.push(...nodes),
    join: (...wires) => { for (const w of wires) { t.wires = t.wires.filter((x) => x.id !== w.id); t.wires.push(w); } },
    cut: (id) => { t.wires = t.wires.filter((w) => w.id !== id); },
    drop: (id) => { t.nodes = t.nodes.filter((n) => n.id !== id); },
  });
  return t;
}

const codesOf = (template) => {
  const { errors, warnings } = validateGraph(template, portsFn);
  return { errors: [...new Set(errors.map((e) => e.code))], warnings: [...new Set(warnings.map((w) => w.code))] };
};

test('the rules of a workflow: a table of broken graphs, each refused for its reason', async () => {
  const good = changed((g) => { g.add(shell({ params: { command: 'npm test' } })); g.join(wire('w11', 'n_plan.plan', 'n_shell.note')); });
  assert.deepEqual(codesOf(good), { errors: [], warnings: [] }, 'the graph every row starts from is good');
  await checkRows([
    ['an agent nobody has', 'V4', (g) => { g.node('n_clarify').key = 'nobody'; }],
    ['no wire into an input the step needs', 'V9', (g) => g.cut('w6')],
    ['a wire from an output that is not there', 'V5', (g) => g.join(wire('w8', 'n_impl.finished', 'n_review.done'))],
    ['a wire into an input that is not there', 'V5', (g) => g.join(wire('w8', 'n_impl.done', 'n_review.finished'))],
    ['a list of answers joined to a plan', 'V8', (g) => g.join(wire('w7', 'n_clarify.answers', 'n_review.plan'))],
    ['two wires into one input', 'V7', (g) => g.join(wire('w11', 'n_plan.plan', 'n_impl.plan'))],
    ['two Task cards', 'V20', (g) => { g.add(card('n_task2', 'task'), card('n_ask2', 'agent', 'clarify')); g.join(wire('w11', 'n_task2.task', 'n_ask2.task')); }],
    ['no End card', 'V21', (g) => { g.drop('n_end'); g.cut('w_discard'); }],
    ['two End cards', 'V21', (g) => { g.add(card('n_end2', 'end')); g.join(wire('w11', 'n_plan.plan', 'n_end2.result')); }],
    ['nothing leads to the End card', 'V21', (g) => g.cut('w_discard')],
    ['a step that sends its own result back to itself every time', 'V10', (g) => g.join(wire('w11', 'n_plan.plan', 'n_plan.revise'))],
    ['two steps that always send each other on', 'V10', (g) => g.join(wire('w11', 'n_refine.plan', 'n_plan.revise'))],
    ['a second way back that no review stops', 'V10', (g) => {
      g.add(card('n_or', 'or', null, { arity: 2 }), card('n_note', 'agent', 'planner'));
      g.join(wire('w9', 'n_review.review', 'n_or.in1', { maxCycles: 3 }), wire('w11', 'n_impl.done', 'n_note.await'),
        wire('w12', 'n_note.plan', 'n_or.in2'), wire('w13', 'n_or.out', 'n_impl.fix'), wire('w14', 'n_task.task', 'n_note.task'));
    }],
    ['a loop where every step waits for the other', 'V11', (g) => { g.cut('w4'); g.cut('w5'); g.cut('w2');
      g.join(wire('w5', 'n_refine.revise', 'n_plan.task'), wire('w4', 'n_plan.plan', 'n_refine.plan')); }],
    ['a limit on a wire that is no loop', 'V13', (g) => { g.join(wire('w4', 'n_plan.plan', 'n_refine.plan', { maxCycles: 3 })); }],
    ['a loop limit of nothing', 'V13', (g) => g.join(wire('w9', 'n_review.review', 'n_impl.fix', { maxCycles: 0 }))],
    ['a command script without its command', 'V22', (g) => { g.add(shell({})); g.join(wire('w11', 'n_plan.plan', 'n_shell.note')); }],
    ['more steps than allowed', 'V1', (g) => { for (let i = 0; i <= LIMITS.maxNodes; i += 1) g.add(card(`n_x${i}`, 'agent', 'clarify')); }],
    ['more wires than allowed', 'V1', (g) => { for (let i = 0; i <= LIMITS.maxWires; i += 1) g.join(wire(`w_x${i}`, 'n_task.task', 'n_plan.task')); }],
  ].map(([name, code, change]) => ({ name, run: () => assert.deepEqual(codesOf(changed(change)).errors, [code]) })));
  assert.deepEqual(codesOf(changed((g) => g.add(shell({ params: { command: 'npm test' } })))),
    { errors: [], warnings: ['V15'] }, 'a step nothing leads to is named, and the workflow still starts');
});
