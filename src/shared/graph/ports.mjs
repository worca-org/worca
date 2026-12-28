import { AWAIT_PORT, PARAMS_PORT, FLOW_KINDS, gatePorts, TASK_PORTS, END_PORTS, PORT_ID_RE } from './constants.mjs';
import { hasBlocking, isStopped } from './verdict.mjs';
import { readConfigPorts, hasParamsPort } from './script-meta.mjs';
import { roleReviewOf } from './role-review-step.mjs';

export function flowPorts(node) {
  const kind = node?.kind;
  if (!FLOW_KINDS.includes(kind)) return undefined;
  if (kind === 'task') return { known: true, ported: true, inputs: [], outputs: [...TASK_PORTS.outputs] };
  if (kind === 'end') return { known: true, ported: true, inputs: [...END_PORTS.inputs], outputs: [] };
  if (kind === 'and' || kind === 'or' || kind === 'combine') {
    const arity = Number.isInteger(node?.config?.arity) ? node.config.arity : 2;
    const { inputs, outputs } = gatePorts(kind, Math.max(2, arity));
    return { known: true, ported: true, inputs, outputs };
  }
  return undefined;
}

export const ROLE_REVIEW_PORTS = Object.freeze({
  inputs: Object.freeze([
    Object.freeze({ id: 'plan', type: 'md' }),
    Object.freeze({ id: 'revise', type: 'md', required: false, loop: true,
      directive: 'Review the REVISED plan below (it replaces the first plan). Judge it as your role only.' }),
  ]),
  outputs: Object.freeze([
    Object.freeze({ id: 'findings', type: 'md', when: 'always', filename: '{base}-role-findings-r{cycle}.md', store: 'run' }),
    Object.freeze({ id: 'plan', type: 'md', when: 'always' }),
  ]),
});

export const ROLE_REVIEW_DIFF_PORTS = Object.freeze({
  inputs: Object.freeze([
    Object.freeze({ id: 'plan', type: 'md' }),
    Object.freeze({ id: 'done', type: 'void', required: false, as: 'worktree' }),
  ]),
  outputs: Object.freeze([
    Object.freeze({ id: 'review', type: 'md', when: 'blocking', filename: '{base}-code-role-findings-r{cycle}.md', store: 'run' }),
    Object.freeze({ id: 'pass', type: 'void', when: 'clean' }),
  ]),
});

export const ROLE_REVIEW_REQUIREMENTS_PORTS = Object.freeze({
  inputs: Object.freeze([
    Object.freeze({ id: 'requirements', type: 'md' }),
    Object.freeze({ id: 'revise', type: 'md', required: false, loop: true,
      directive: 'Review the REVISED requirements below (they replace the first draft). Judge them as your role only.' }),
  ]),
  outputs: Object.freeze([
    Object.freeze({ id: 'findings', type: 'md', when: 'always', filename: '{base}-requirements-findings-r{cycle}.md', store: 'run' }),
    Object.freeze({ id: 'requirements', type: 'md', when: 'always' }),
  ]),
});

const ROLE_PORTS_BY_TARGET = Object.freeze({ diff: ROLE_REVIEW_DIFF_PORTS, requirements: ROLE_REVIEW_REQUIREMENTS_PORTS });

export const EXTRA_INPUTS_MAX = 4;

export function extraInputsOf(config, ownIds = []) {
  const list = Array.isArray(config?.extraInputs) ? config.extraInputs.slice(0, EXTRA_INPUTS_MAX) : [];
  const seen = new Set(ownIds);
  const out = [];
  for (const e of list) {
    if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !PORT_ID_RE.test(e.id) || e.type !== 'md' || seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(Object.freeze({ id: e.id, type: 'md', required: false, extra: true }));
  }
  return out;
}

export const rolePortsOf = (target) => (Object.hasOwn(ROLE_PORTS_BY_TARGET, String(target)) ? ROLE_PORTS_BY_TARGET[target] : ROLE_REVIEW_PORTS);

const toIndex = (v) => (v instanceof Map ? v : new Map(Object.entries(v && typeof v === 'object' ? v : {})));

export function portsFnFor(agentsByKey, scriptsByKey = {}) {
  const agents = toIndex(agentsByKey);
  const scripts = toIndex(scriptsByKey);
  return (node) => {
    if (!node || typeof node !== 'object') return undefined;
    if (node.kind === 'agent') return sidecarPorts(agents.get(node.key), node);
    if (node.kind === 'script') return scriptPorts(scripts.get(node.key), node);
    return flowPorts(node);
  };
}

function sidecarPorts(meta, node = null) {
  if (!meta) return undefined;
  const spec = roleReviewOf(node?.config);
  const own = spec ? rolePortsOf(spec.target) : meta;
  if (!Array.isArray(own.inputs) || !Array.isArray(own.outputs)) {
    return { ...meta, known: true, ported: false, inputs: [], outputs: [] };
  }
  const extra = extraInputsOf(node?.config, own.inputs.map((p) => p?.id));
  return { ...meta, known: true, ported: true, inputs: [...own.inputs, ...extra, AWAIT_PORT], outputs: [...own.outputs] };
}

const engineInputs = (meta, node) => (hasParamsPort(meta, node?.config) ? [PARAMS_PORT, AWAIT_PORT] : [AWAIT_PORT]);

function scriptPorts(meta, node) {
  if (!meta) return undefined;
  if (meta.ports !== 'config') {
    const p = sidecarPorts(meta);
    return p.ported ? { ...p, inputs: [...meta.inputs, ...engineInputs(meta, node)] } : p;
  }
  const cfg = node?.config?.ports;
  if (cfg === undefined) return { ...meta, known: true, ported: false, configPortsMissing: true, inputs: [], outputs: [] };
  const { ports, errors } = readConfigPorts(cfg, { hasVerdict: !!meta.verdict });
  if (!ports) return { ...meta, known: true, ported: false, configPortsInvalid: true, configPortsErrors: errors, inputs: [], outputs: [] };
  return { ...meta, known: true, ported: true, inputs: [...ports.inputs, ...engineInputs(meta, node)], outputs: [...ports.outputs] };
}

export function portsOf(portsFn, node) {
  let resolved = null;
  try { resolved = typeof portsFn === 'function' ? portsFn(node) : null; } catch { resolved = null; }
  if (!resolved || typeof resolved !== 'object') {
    return { known: false, ported: false, inputs: [], outputs: [], meta: null };
  }
  const ported = resolved.ported !== false && Array.isArray(resolved.inputs);
  return {
    known: resolved.known !== false,
    ported,
    inputs: ported && Array.isArray(resolved.inputs) ? resolved.inputs : [],
    outputs: ported && Array.isArray(resolved.outputs) ? resolved.outputs : [],
    meta: resolved,
  };
}

export function findPort(ports, portId, dir) {
  const list = dir === 'out' ? ports?.outputs : ports?.inputs;
  return (Array.isArray(list) ? list : []).find((p) => p?.id === portId) || null;
}

export function typeCompatible(outType, inType) {
  if (outType === null || outType === undefined) return true;
  return inType === 'any' || outType === inType;
}

export function resolveOrOutType(tpl, portsFn, orId, seen = new Set()) {
  if (!orId || seen.has(orId)) return null;
  seen.add(orId);
  const nodes = Array.isArray(tpl?.nodes) ? tpl.nodes : [];
  const byId = new Map(nodes.filter((n) => n && typeof n === 'object').map((n) => [n.id, n]));
  const inbound = inboundWires(tpl, orId)
    .sort((a, b) => portIndex(a.to.port) - portIndex(b.to.port) || compareIds(a.id, b.id));
  for (const w of inbound) {
    const src = byId.get(w?.from?.node);
    if (!src) continue;
    const out = findPort(portsOf(portsFn, src), w.from.port, 'out');
    if (!out) continue;
    if (out.type && out.type !== 'any') return out.type;
    if (src.kind === 'or') {
      const through = resolveOrOutType(tpl, portsFn, src.id, seen);
      if (through) return through;
    }
  }
  return null;
}

export function inboundWires(tpl, nodeId, portId) {
  return (Array.isArray(tpl?.wires) ? tpl.wires : []).filter((w) => w?.to?.node === nodeId
    && (portId === undefined || w?.to?.port === portId));
}

export function outboundWires(tpl, nodeId, portId) {
  return (Array.isArray(tpl?.wires) ? tpl.wires : []).filter((w) => w?.from?.node === nodeId
    && (portId === undefined || w?.from?.port === portId));
}

export function firedOutputs(ports, verdict) {
  if (isStopped(verdict)) return [];
  const declared = Array.isArray(ports) ? ports : (Array.isArray(ports?.outputs) ? ports.outputs : []);
  const side = hasBlocking(verdict) ? 'blocking' : 'clean';
  return declared.filter((o) => {
    const when = o?.when || 'always';
    return when === 'always' || when === side;
  });
}

function portIndex(port) {
  const m = /^in(\d+)$/.exec(String(port ?? ''));
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
}

function compareIds(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  return x < y ? -1 : x > y ? 1 : 0;
}
