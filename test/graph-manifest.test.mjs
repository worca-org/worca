import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGraphManifest } from '../src/shared/graph/manifest.mjs';

const AGENTS = {
  planner: { key: 'planner', displayName: 'Planner', color: 'violet', icon: '<path d="M1 1"/>',
    inputs: [{ id: 'task', type: 'md', required: true }, { id: 'revise', type: 'md', required: false, loop: true }],
    outputs: [{ id: 'plan', type: 'md', when: 'always' }] },
  reviewer: { key: 'reviewer', displayName: 'Reviewer', color: 'blue', verdict: { filename: 'r.json' },
    inputs: [{ id: 'plan', type: 'md', required: true }],
    outputs: [{ id: 'review', type: 'md', when: 'blocking' }, { id: 'pass', type: 'void', when: 'clean' }] },
};
const TPL = { id: 'wf_t', name: 'T', version: 2, domain: 'coding',
  nodes: [{ id: 'n_task', kind: 'task', x: 60, y: 100, config: { planStoreSeed: true } },
    { id: 'n_plan', kind: 'agent', key: 'planner', x: 360, y: 100, config: { model: 'claude-sonnet-5', awaitAll: true } },
    { id: 'n_rev', kind: 'agent', key: 'reviewer', x: 660, y: 100, config: {} },
    { id: 'n_rev2', kind: 'agent', key: 'reviewer', x: 660, y: 300, config: {} },
    { id: 'n_or', kind: 'or', x: 960, y: 430, config: { arity: 2 } },
    { id: 'n_end', kind: 'end', x: 1260, y: 100, config: {} }],
  wires: [{ id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_plan', port: 'task' } },
    { id: 'w2', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_rev', port: 'plan' } },
    { id: 'w3', from: { node: 'n_rev', port: 'review' }, to: { node: 'n_or', port: 'in1' }, config: { maxCycles: 3 } },
    { id: 'w4', from: { node: 'n_plan', port: 'plan' }, to: { node: 'n_rev2', port: 'plan' } },
    { id: 'w5', from: { node: 'n_rev2', port: 'review' }, to: { node: 'n_or', port: 'in2' }, config: { maxCycles: 3 } },
    { id: 'w6', from: { node: 'n_or', port: 'out' }, to: { node: 'n_plan', port: 'revise' } },
    { id: 'w7', from: { node: 'n_rev', port: 'pass' }, to: { node: 'n_end', port: 'result' } }] };
const build = (over) => buildGraphManifest(TPL, AGENTS, over);

test('the icon is sanitized and dropped when oversized or script-ish', () => {
  const iconOf = (icon) => buildGraphManifest(TPL, { ...AGENTS, planner: { ...AGENTS.planner, icon } })
    .graph.nodes.find((n) => n.id === 'n_plan').icon;
  assert.equal(iconOf('<path onload="x()"/>'), '');
  assert.equal(iconOf(`<path d="${'M'.repeat(2100)}"/>`), '');
  assert.equal(iconOf('<svg/onload=alert(1)>'), '');
  assert.equal(iconOf('<path d="M1 1"onload=alert(1)/>'), '');
  assert.equal(iconOf('<image/href=x/onerror=alert(1)>'), '');
  assert.equal(iconOf('<a href="&#106;avascript:alert(1)">x</a>'), '');
  assert.equal(iconOf("<path d='M1 1'onmouseover='x()'/>"), '');
  assert.equal(iconOf('<path d="M1 1"/>trailing'), '', 'a text node is never markup an icon needs');
  assert.equal(iconOf('<foreignObject><script>x()</script></foreignObject>'), '');
  assert.equal(build().graph.nodes.find((n) => n.id === 'n_plan').icon, '<path d="M1 1"/>');
  assert.equal(iconOf('<circle cx="12" cy="17" r="0.7" fill="currentColor" stroke="none"/>'),
    '<circle cx="12" cy="17" r="0.7" fill="currentColor" stroke="none"/>');
  assert.equal(iconOf('<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9.5 4V2.8h5V4" stroke-linejoin="round"/>'),
    '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9.5 4V2.8h5V4" stroke-linejoin="round"/>');
});
