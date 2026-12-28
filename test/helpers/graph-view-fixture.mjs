import { JSDOM } from 'jsdom';

export function fixture() {
  return {
    id: 'wf_t', name: 'T', version: 2, domain: 'coding',
    nodes: [
      { id: 'n_task', kind: 'task', x: 60, y: 143, config: {} },
      { id: 'n_agent', kind: 'agent', key: 'planner', x: 400, y: 80, config: {} },
      { id: 'n_end', kind: 'end', x: 760, y: 143, config: {} },
    ],
    wires: [
      { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_agent', port: 'task' } },
      { id: 'w2', from: { node: 'n_agent', port: 'plan' }, to: { node: 'n_end', port: 'result' } },
    ],
  };
}

export function loopFixture() {
  const tpl = fixture();
  tpl.nodes.push({ id: 'n_rev', kind: 'agent', key: 'planner', x: 400, y: 400, config: {} });
  tpl.wires.push({ id: 'w3', from: { node: 'n_agent', port: 'plan' }, to: { node: 'n_rev', port: 'task' } });
  tpl.wires.push({ id: 'w4', from: { node: 'n_rev', port: 'review' }, to: { node: 'n_agent', port: 'fix' }, config: { maxCycles: 2 } });
  return tpl;
}

const BASE = {
  task: { inputs: [], outputs: [{ id: 'task', type: 'md', when: 'always' }] },
  agent: {
    inputs: [{ id: 'task', type: 'md', required: true }, { id: 'fix', type: 'md', required: false, loop: true }],
    outputs: [{ id: 'plan', type: 'md', when: 'always' }, { id: 'review', type: 'md', when: 'blocking' }],
  },
  end: { inputs: [{ id: 'result', type: 'any', required: true }], outputs: [] },
  and: { inputs: [], outputs: [{ id: 'out', type: 'void', when: 'always' }] },
  script: { inputs: [{ id: 'done', type: 'void', required: false }], outputs: [{ id: 'log', type: 'md', when: 'always' }] },
};

export function portsFn(node) {
  const base = BASE[node.kind] || { inputs: [], outputs: [] };
  const inputs = base.inputs.map((p) => ({ ...p }));
  if (node.kind === 'and' || node.kind === 'or' || node.kind === 'combine') {
    const n = Number.isInteger(node.config?.arity) ? node.config.arity : 2;
    for (let i = 1; i <= n; i += 1) inputs.push({ id: `in${i}`, type: 'any', required: true });
  }
  const out = { inputs, outputs: base.outputs.map((p) => ({ ...p })), known: true, ported: true };
  if (node.kind === 'agent' || node.kind === 'script') inputs.push({ id: 'await', type: 'any', required: false, synthetic: true });
  if (node.kind === 'agent') out.verdict = { filename: 'review-cycle{cycle}.json' };
  return out;
}

export function boot() {
  const dom = new JSDOM('<!doctype html><body><div id="host"></div></body>', { url: 'http://localhost:4317/' });
  const q = [];
  const raf = (fn) => { q.push(fn); return q.length; };
  const flush = () => { const list = q.splice(0, q.length); for (const fn of list) fn(); return list.length; };
  return { dom, win: dom.window, doc: dom.window.document, host: dom.window.document.getElementById('host'), raf, flush, q };
}

export const AGENTS = { planner: { key: 'planner', displayName: 'Plan', color: 'violet', icon: '<path d="M4 4h8"/>', origin: 'builtin' } };

export function scriptFixture() {
  const tpl = fixture();
  tpl.nodes.push({ id: 'n_sh', kind: 'script', key: 'shell', x: 400, y: 400, config: { params: { command: 'npm test' } } });
  tpl.wires.push({ id: 'w5', from: { node: 'n_agent', port: 'plan' }, to: { node: 'n_sh', port: 'await' } });
  return tpl;
}
export const SCRIPTS = { shell: { key: 'shell', displayName: 'Shell', color: 'amber', runtime: 'shell', icon: '' },
  gitDiff: { key: 'gitDiff', displayName: 'Git diff', color: 'green', runtime: 'node', icon: '<path d="M1 1"/>', origin: 'builtin' } };
