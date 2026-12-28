export const TEMPLATE_VERSION = 2;

export const KINDS = Object.freeze(['agent', 'script', 'task', 'end', 'and', 'or', 'combine']);

export const FLOW_KINDS = Object.freeze(['task', 'end', 'and', 'or', 'combine']);

export const KEYED_KINDS = Object.freeze(['agent', 'script']);

export const FLOW_LABEL = Object.freeze({ task: 'Task', end: 'End', and: 'AND', or: 'OR', combine: 'Combine' });

export const PORT_TYPES = Object.freeze(['md', 'json', 'void', 'any']);

export const MAX_PORTS_PER_SIDE = 8;

export const DEFAULT_MAX_CYCLES = 3;

export const AWAIT_PORT = Object.freeze({ id: 'await', type: 'any', required: false, synthetic: true });

export const PARAMS_PORT = Object.freeze({ id: 'params', type: 'json', required: false, engine: 'params' });

export const TASK_PORTS = Object.freeze({
  inputs: Object.freeze([]),
  outputs: Object.freeze([Object.freeze({ id: 'task', type: 'md', when: 'always' })]),
});

export const END_PORTS = Object.freeze({
  inputs: Object.freeze([Object.freeze({ id: 'result', type: 'any', required: true, loop: false, expands: false })]),
  outputs: Object.freeze([]),
});

export function gatePorts(kind, arity) {
  const n = Math.min(MAX_PORTS_PER_SIDE, Math.max(2, Math.floor(Number(arity)) || 2));
  const inType = kind === 'combine' ? 'md' : 'any';
  const inputs = [];
  for (let i = 1; i <= n; i += 1) {
    inputs.push(Object.freeze({ id: `in${i}`, type: inType, required: true, loop: false, expands: false }));
  }
  const outType = kind === 'and' ? 'void' : kind === 'combine' ? 'md' : 'any';
  return Object.freeze({
    inputs: Object.freeze(inputs),
    outputs: Object.freeze([Object.freeze({ id: 'out', type: outType, when: 'always' })]),
  });
}

export const NODE_ID_RE = /^n_[a-z0-9]{1,32}$/;

export const WIRE_ID_RE = /^w_?[a-z0-9]{1,32}$/;

export const PORT_ID_RE = /^[a-z][A-Za-z0-9]{0,31}$/;

export const MAX_SESSION_MEMBERS = 4;
export const SESSION_MIN_MEMBERS = 2;
export const SESSION_ID_RE = /^s_[0-9a-z]{8}$/;
export const SESSION_MODES = Object.freeze(['subagents', 'shared']);
export const SESSION_LABEL_MAX = 60;
export const SESSION_SETTING_KEYS = Object.freeze(['label', 'mode', 'hostModel', 'hostEffort']);

export const BOOKEND_EXECUTION_IDS = Object.freeze(['x:preflight:1', 'x:done:1', 'x:sync:1']);

export const SYNC_EXECUTION_ID = 'x:sync:1';

export const LIMITS = Object.freeze({
  maxNodes: 80,
  maxWires: 200,
  maxPortsPerSide: MAX_PORTS_PER_SIDE,
  minArity: 2,
  maxArity: MAX_PORTS_PER_SIDE,
  maxCycles: 20,
  maxNameLen: 80,
});
