import { PORT_ID_RE, KINDS, KEYED_KINDS, NODE_ID_RE, LIMITS, PARAMS_PORT, SESSION_ID_RE, SESSION_MODES, SESSION_LABEL_MAX,
  SESSION_SETTING_KEYS, MAX_SESSION_MEMBERS, SESSION_MIN_MEMBERS } from './constants.mjs';
import { portsFnFor, portsOf, findPort, resolveOrOutType, EXTRA_INPUTS_MAX } from './ports.mjs';
import { classifyLoops } from './loops.mjs';
import { sessionsOf, consecutiveIssue } from './sessions.mjs';
import { roleReviewOf, roleReviewIssues } from './role-review-step.mjs';
import { lintShell } from '../shell-lint.mjs';
import { MODEL_ENGINE_NAMES } from '../engine-switch.mjs';
import { paramValueError, effectiveScriptParams, mockErrors, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS, pythonMissingSentence, wirableParams, WIRABLE_PARAM_TYPES } from './script-meta.mjs';
import { GONE_AGENT_KEY, goneStepText } from '../workflow-capabilities.mjs';
import { isObj } from '../is.mjs';

const ARITY_SET = new Set(['and', 'or', 'combine']);
const IN_PORT_RE = /^in\d+$/;
const WHENS = new Set(['always', 'blocking', 'clean']);
const AWAIT_PORT_ID = 'await';

const KNOWN_CONFIG = {
  agent: new Set(['model', 'effort', 'engine', 'fanOut', 'askQuestions', 'awaitAll', 'subagentModel', 'subagentEffort',
    'approve', 'maxQuestions', 'promptHints', 'roleReview', 'timeLimitMinutes', 'idleLimitMinutes', 'verdictOptional', 'session', 'extraInputs']),
  script: new Set(['params', 'ports', 'timeoutMs', 'awaitAll', 'mock', 'paramsPort']),
  task: new Set(['planStoreSeed']),
  and: new Set(['arity']),
  or: new Set(['arity']),
  combine: new Set(['arity']),
  end: new Set(),
};
const KNOWN_WIRE_CONFIG = new Set(['maxCycles', 'onExhausted']);

export const AGENT_TUNABLES = ['model', 'effort', 'fanOut', 'askQuestions', 'subagentModel', 'engine'];

export function nodeLimitError(value) {
  if (value === undefined || (typeof value === 'number' && Number.isFinite(value) && value > 0)) return null;
  return 'Enter minutes above 0, or leave it empty for no limit.';
}

const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

export function validateGraph(tpl, portsFn, opts = {}) {
  const limits = { ...LIMITS, ...(isObj(opts?.limits) ? opts.limits : {}) };
  const over = limitIssue(tpl, limits);
  if (over) return { ok: false, errors: [over], warnings: [] };
  const ctx = buildContext(tpl, portsFn, limits);
  ctx.allowUnplaceable = opts?.allowUnplaceable === true;
  const errors = [];
  const warnings = [];
  for (const rule of RULES) {
    const sink = rule.level === 'W' ? warnings : errors;
    rule.check(ctx, (message, extra = {}) => sink.push({ code: rule.code, message, ...extra }));
  }
  return { ok: errors.length === 0, errors, warnings };
}

export function formatIssue(issue) {
  const where = issue?.wireId ? ` (wire ${issue.wireId})` : issue?.nodeId ? ` (node ${issue.nodeId})` : '';
  return `${issue?.code || '?'}: ${issue?.message || ''}${where}`;
}

export const blocksSaving = (issue) => issue?.gone !== true;

const GONE_STEP_PORTS = portsFnFor({ [GONE_AGENT_KEY]: { inputs: [{ id: 'task', type: 'md' }], outputs: [{ id: 'report', type: 'md' }, { id: 'done', type: 'void' }] } });

function withGonePorts(portsFn) {
  return (node) => {
    const gone = node?.kind === 'agent' && goneStepText(node.key) && !portsOf(portsFn, node).known;
    return gone ? { ...GONE_STEP_PORTS(node), known: false } : portsFn(node);
  };
}

function limitIssue(template, limits) {
  const n = Array.isArray(template?.nodes) ? template.nodes.length : 0;
  const w = Array.isArray(template?.wires) ? template.wires.length : 0;
  if (n > limits.maxNodes) return { code: 'V1', message: `template has ${n} nodes; the limit is ${limits.maxNodes}` };
  if (w > limits.maxWires) return { code: 'V1', message: `template has ${w} wires; the limit is ${limits.maxWires}` };
  return null;
}

function buildContext(template, readPorts, limits) {
  const portsFn = withGonePorts(readPorts);
  const nodes = (Array.isArray(template?.nodes) ? template.nodes : []).filter(isObj);
  const wires = (Array.isArray(template?.wires) ? template.wires : []).filter(isObj);
  const nodeById = new Map();
  for (const n of nodes) if (typeof n.id === 'string' && !nodeById.has(n.id)) nodeById.set(n.id, n);

  const resolved = new Map();
  for (const n of nodes) if (!resolved.has(n.id)) resolved.set(n.id, portsOf(portsFn, n));

  const portsFor = (id) => resolved.get(id) || { known: false, ported: false, inputs: [], outputs: [], meta: null };
  const metaOf = (id) => (portsFor(id).ported ? portsFor(id).meta : null);
  const inputsOf = (id) => portsFor(id).inputs;
  const outputsOf = (id) => portsFor(id).outputs;
  const inputPort = (id, port) => findPort(portsFor(id), port, 'in');
  const outputPort = (id, port) => findPort(portsFor(id), port, 'out');

  const liveWires = wires.filter((w) => nodeById.has(w?.from?.node) && nodeById.has(w?.to?.node)
    && outputPort(w.from.node, w.from.port) && inputPort(w.to.node, w.to.port));
  const inboundByInput = new Map();
  for (const w of liveWires) {
    const key = `${w.to.node}.${w.to.port}`;
    if (!inboundByInput.has(key)) inboundByInput.set(key, w);
  }

  const loops = classifyLoops(template, portsFn);
  const { loopWireIds, loopInputs, sccOf } = loops;
  const components = [];
  for (const [id, i] of sccOf) { (components[i] = components[i] || []).push(id); }
  const selfWired = new Set(wires
    .filter((w) => nodeById.has(w?.from?.node) && w.from.node === w?.to?.node).map((w) => w.from.node));
  const cycles = components.filter(Boolean).map((c) => [...c].sort())
    .filter((c) => c.length > 1 || selfWired.has(c[0]));

  const sessions = sessionsOf(template, portsFn, { loops });

  return {
    template, portsFn, limits, nodes, wires, nodeById, metaOf, inputsOf, outputsOf,
    inputPort, outputPort, liveWires, loopWireIds, cycles, loops, sessions,
    portsFor,
    isWired: (id, port) => inboundByInput.has(`${id}.${port}`),
    inboundOf: (id, port) => inboundByInput.get(`${id}.${port}`) || null,
    isLoopInput: (id, port) => loopInputs.has(`${id}.${port}`),
  };
}

function sourceTypeOf(ctx, sourceNode, outPort) {
  if (outPort?.type && outPort.type !== 'any') return outPort.type;
  if (sourceNode?.kind === 'or') return resolveOrOutType(ctx.template, ctx.portsFn, sourceNode.id);
  return outPort?.type ?? null;
}

export const RULES = [
  { code: 'V1', level: 'E', check({ template, limits }, add) {
    if (!isObj(template)) { add('template must be an object'); return; }
    if (template.version !== 2) add(`template version must be 2 (got ${JSON.stringify(template.version)})`);
    if (!Array.isArray(template.nodes) || template.nodes.length === 0) add('template must declare a non-empty nodes array');
    if (!Array.isArray(template.wires)) add('template must declare a wires array');
    (Array.isArray(template.nodes) ? template.nodes : []).forEach((entry, i) => {
      if (!isObj(entry)) add(`nodes[${i}] must be an object (got ${JSON.stringify(entry)})`);
    });
    (Array.isArray(template.wires) ? template.wires : []).forEach((entry, i) => {
      if (!isObj(entry)) add(`wires[${i}] must be an object (got ${JSON.stringify(entry)})`);
    });
    const over = limitIssue(template, limits);
    if (over) add(over.message);
  } },

  { code: 'V2', level: 'E', check({ nodes }, add) {
    const seen = new Set();
    for (const n of nodes) {
      const id = n.id;
      if (typeof id !== 'string' || !NODE_ID_RE.test(id)) {
        add(`node id ${JSON.stringify(id)} must match ${NODE_ID_RE}`, { nodeId: id });
      } else if (seen.has(id)) add(`duplicate node id '${id}'`, { nodeId: id });
      else seen.add(id);
      if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) {
        add(`node '${id}' must have finite x/y coordinates`, { nodeId: id });
      }
    }
  } },

  { code: 'V3', level: 'E', check({ nodes }, add) {
    for (const n of nodes) {
      if (!KINDS.includes(n.kind)) {
        add(`node '${n.id}' has unknown kind ${JSON.stringify(n.kind)}; expected one of ${[...KINDS].join(', ')}`, { nodeId: n.id });
      } else if (KEYED_KINDS.includes(n.kind) && !n.key) add(`${n.kind} node '${n.id}' must declare a key`, { nodeId: n.id });
      else if (!KEYED_KINDS.includes(n.kind) && n.key !== undefined) {
        add(`node '${n.id}' of kind '${n.kind}' must not declare a key`, { nodeId: n.id });
      }
    }
  } },

  { code: 'V4', level: 'E', check({ nodes, portsFor, allowUnplaceable }, add) {
    for (const n of nodes) {
      if (!KEYED_KINDS.includes(n.kind) || !n.key) continue;
      const p = portsFor(n.id);
      const what = n.kind;
      const gone = !p.known && what === 'agent' ? goneStepText(n.key) : null;
      if (gone) add(gone, { nodeId: n.id, gone: true });
      else if (!p.known) add(`unknown ${what} "${n.key}"; no such key in the registry`, { nodeId: n.id });
      else if (!p.ported && p.meta?.configPortsMissing) {
        add(`script "${n.key}" takes its ports per card; add them in the inspector`, { nodeId: n.id, incomplete: true });
      } else if (!p.ported && p.meta?.configPortsInvalid) {
        add(`script "${n.key}" has invalid ports in its config; fix them in the inspector`, { nodeId: n.id });
      } else if (!p.ported) add(`agent "${n.key}" has no v2 ports; port its sidecar to metaVersion 2`, { nodeId: n.id });
      else if (p.meta?.placeable === false && !allowUnplaceable) {
        add(`${what} "${n.key}" declares placeable: false and cannot be a graph node`, { nodeId: n.id });
      } else if (p.meta?.runtime === 'python' && p.meta?.runtimeMissing) {
        add(pythonMissingSentence(n.key), { nodeId: n.id });
      }
    }
  } },

  { code: 'V5', level: 'E', check({ wires, nodeById, metaOf, inputPort, outputPort }, add) {
    for (const w of wires) {
      const fromId = w?.from?.node;
      const toId = w?.to?.node;
      if (!nodeById.has(fromId)) add(`wire '${w.id}' starts at unknown node '${fromId}'`, { wireId: w.id });
      else if (metaOf(fromId) && !outputPort(fromId, w?.from?.port)) {
        add(`wire '${w.id}': '${fromId}.${w?.from?.port}' is not a declared output`, { wireId: w.id });
      }
      if (!nodeById.has(toId)) add(`wire '${w.id}' ends at unknown node '${toId}'`, { wireId: w.id });
      else if (metaOf(toId) && !inputPort(toId, w?.to?.port)) {
        add(`wire '${w.id}': '${toId}.${w?.to?.port}' is not a declared input`, { wireId: w.id });
      }
    }
  } },

  { code: 'V6', level: 'E', check({ wires }, add) {
    const seenIds = new Set();
    const seenPairs = new Set();
    for (const w of wires) {
      if (seenIds.has(w.id)) add(`duplicate wire id '${w.id}'`, { wireId: w.id });
      else seenIds.add(w.id);
      const pair = `${w?.from?.node}.${w?.from?.port} -> ${w?.to?.node}.${w?.to?.port}`;
      if (seenPairs.has(pair)) add(`duplicate wire ${pair}`, { wireId: w.id });
      else seenPairs.add(pair);
    }
  } },

  { code: 'V7', level: 'E', check({ wires }, add) {
    const byInput = new Map();
    for (const w of wires) {
      const key = `${w?.to?.node}.${w?.to?.port}`;
      if (!byInput.has(key)) byInput.set(key, []);
      byInput.get(key).push(w);
    }
    for (const [key, inbound] of byInput) {
      for (const w of inbound.slice(1)) {
        add(`input '${key}' already has an inbound wire; every input accepts at most one (fan in through an or card)`,
          { nodeId: w?.to?.node, portId: w?.to?.port, wireId: w.id });
      }
    }
  } },

  { code: 'V8', level: 'E', check(ctx, add) {
    const { liveWires, nodeById, inputPort, outputPort } = ctx;
    for (const w of liveWires) {
      const inPort = inputPort(w.to.node, w.to.port);
      if (inPort.type === 'any') continue;
      const sourceType = sourceTypeOf(ctx, nodeById.get(w.from.node), outputPort(w.from.node, w.from.port));
      if (sourceType === null) continue;
      if (sourceType !== inPort.type) {
        add(`wire '${w.id}' type mismatch: ${sourceType} -> ${inPort.type} `
          + `(${w.from.node}.${w.from.port} -> ${w.to.node}.${w.to.port})`, { wireId: w.id });
      }
    }
  } },

  { code: 'V9', level: 'E', check({ nodes, metaOf, inputsOf, isWired, isLoopInput }, add) {
    for (const n of nodes) {
      if (!KEYED_KINDS.includes(n.kind) || !metaOf(n.id)) continue;
      for (const inp of inputsOf(n.id)) {
        if (!inp?.required || inp.loop || isLoopInput(n.id, inp.id)) continue;
        if (!isWired(n.id, inp.id)) add(`required input '${n.id}.${inp.id}' is unwired`, { nodeId: n.id, portId: inp.id, incomplete: true });
      }
    }
  } },

  { code: 'V10', level: 'E', check({ cycles, liveWires, loopWireIds }, add) {
    for (const scc of cycles) {
      const members = new Set(scc);
      const inner = liveWires.filter((w) => members.has(w.from.node) && members.has(w.to.node));
      const free = inner.filter((w) => !loopWireIds.has(w.id));
      const indeg = new Map(scc.map((id) => [id, 0]));
      for (const w of free) indeg.set(w.to.node, indeg.get(w.to.node) + 1);
      const queue = scc.filter((id) => indeg.get(id) === 0);
      const drained = new Set();
      while (queue.length) {
        const id = queue.shift();
        drained.add(id);
        for (const w of free) if (w.from.node === id) { indeg.set(w.to.node, indeg.get(w.to.node) - 1); if (indeg.get(w.to.node) === 0) queue.push(w.to.node); }
      }
      if (drained.size === scc.length) continue;
      const stuck = scc.filter((id) => !drained.has(id));
      const wiresOf = free.filter((w) => !drained.has(w.from.node) && !drained.has(w.to.node));
      add(`cycle without a blocking-source edge: ${stuck.join(', ')} (wires ${wiresOf.map((w) => w.id).join(', ') || 'none'})`);
    }
  } },

  { code: 'V11', level: 'E', check({ cycles, metaOf, inputsOf, inboundOf, isLoopInput }, add) {
    for (const scc of cycles) {
      const members = new Set(scc);
      const canStart = scc.some((id) => {
        if (!metaOf(id)) return true;
        return inputsOf(id).every((inp) => {
          if (!inp?.required || inp.loop || isLoopInput(id, inp.id)) return true;
          const w = inboundOf(id, inp.id);
          return Boolean(w) && !members.has(w.from.node);
        });
      });
      if (!canStart) {
        add(`deadlock: no node in cycle ${scc.join(', ')} can start; every member's required inputs come from inside the cycle`);
      }
    }
  } },

  { code: 'V12', level: 'E', check(ctx, add) {
    const { nodes, metaOf, inputsOf, isWired, liveWires, nodeById, outputPort, limits } = ctx;
    for (const n of nodes) {
      if (!ARITY_SET.has(n.kind)) continue;
      const arity = n.config?.arity;
      if (arity !== undefined
        && (!Number.isInteger(arity) || arity < limits.minArity || arity > limits.maxArity)) {
        add(`${n.kind} node '${n.id}' needs an integer arity between ${limits.minArity} and ${limits.maxArity}`
          + ` (got ${JSON.stringify(arity)})`, { nodeId: n.id });
      }
      if (!metaOf(n.id)) continue;
      for (const inp of inputsOf(n.id)) {
        if (!isWired(n.id, inp.id)) {
          add(`${n.kind} node '${n.id}' has unwired input '${inp.id}'; every inK must be wired`,
            { nodeId: n.id, portId: inp.id });
        }
      }
      if (n.kind !== 'or') continue;
      const typed = [];
      for (const w of liveWires) {
        if (w.to.node !== n.id) continue;
        const type = sourceTypeOf(ctx, nodeById.get(w.from.node), outputPort(w.from.node, w.from.port));
        if (type !== null) typed.push({ wireId: w.id, type });
      }
      const distinct = [...new Set(typed.map((t) => t.type))];
      if (distinct.length < 2) continue;
      add(`or node '${n.id}' has heterogeneous inbound types (${distinct.join(', ')}); `
        + 'every wire into an or must carry the same payload type',
      { nodeId: n.id, wireIds: typed.map((t) => t.wireId) });
    }
  } },

  { code: 'V13', level: 'E', check({ nodes, wires, metaOf, outputsOf, loopWireIds }, add) {
    for (const n of nodes) {
      const meta = metaOf(n.id);
      if (!meta) continue;
      for (const out of outputsOf(n.id)) {
        const when = out?.when || 'always';
        if (!WHENS.has(when)) {
          add(`output '${n.id}.${out.id}' declares unknown when ${JSON.stringify(out.when)}`, { nodeId: n.id, portId: out.id });
        } else if (when !== 'always' && !meta.verdict) {
          add(`output '${n.id}.${out.id}' is when:'${when}' but the node produces no verdict`, { nodeId: n.id, portId: out.id });
        }
      }
    }
    for (const w of wires) {
      const budget = w?.config?.maxCycles;
      if (budget === undefined) continue;
      if (!Number.isInteger(budget) || budget < 1) {
        add(`wire '${w.id}' maxCycles must be an integer >= 1 (got ${JSON.stringify(budget)})`, { wireId: w.id });
      }
      if (!loopWireIds.has(w.id)) add(`wire '${w.id}' carries maxCycles but is not a loop wire`, { wireId: w.id });
    }
  } },

  { code: 'V14', level: 'E', check({ nodes, metaOf, inputsOf }, add) {
    for (const n of nodes) {
      if (!metaOf(n.id)) continue;
      for (const inp of inputsOf(n.id)) {
        if (inp?.expands && inp.type !== 'json') {
          add(`input '${n.id}.${inp.id}' declares expands but is '${inp.type}'; expands inputs must be json`,
            { nodeId: n.id, portId: inp.id });
        }
      }
    }
  } },

  { code: 'V15', level: 'W', check({ nodes, metaOf, inputsOf, liveWires }, add) {
    const out = new Map();
    for (const w of liveWires) {
      if (!out.has(w.from.node)) out.set(w.from.node, []);
      out.get(w.from.node).push(w.to.node);
    }
    const reached = new Set();
    const queue = nodes.filter((n) => metaOf(n.id) && inputsOf(n.id).length === 0).map((n) => n.id);
    for (const id of queue) reached.add(id);
    while (queue.length) {
      for (const next of out.get(queue.shift()) || []) {
        if (reached.has(next)) continue;
        reached.add(next);
        queue.push(next);
      }
    }
    for (const n of nodes) if (!reached.has(n.id)) add(`node '${n.id}' is unreachable from any entry`, { nodeId: n.id });
  } },

  { code: 'V16', level: 'W', check({ nodes, metaOf, inputsOf, isWired, isLoopInput }, add) {
    for (const n of nodes) {
      if (!KEYED_KINDS.includes(n.kind) || !n.config?.awaitAll || !metaOf(n.id)) continue;
      const wired = inputsOf(n.id).filter((inp) => !isLoopInput(n.id, inp.id) && isWired(n.id, inp.id));
      if (wired.length < 2) {
        add(`node '${n.id}' sets awaitAll but has ${wired.length} wired non-loop input(s); the barrier is a no-op`,
          { nodeId: n.id });
      }
    }
  } },

  { code: 'V17', level: 'W', check({ nodes, wires, template, sessions }, add) {
    for (const n of nodes) {
      const known = KNOWN_CONFIG[n.kind];
      if (!known) continue;
      for (const key of Object.keys(n.config || {})) {
        if (known.has(key) || key === 'session') continue;
        add(`node '${n.id}' has unknown config key '${key}' for kind '${n.kind}'; preserved and ignored`, { nodeId: n.id });
      }
    }
    for (const w of wires) {
      for (const key of Object.keys(w.config || {})) {
        if (KNOWN_WIRE_CONFIG.has(key)) continue;
        add(`wire '${w.id}' has unknown config key '${key}'; preserved and ignored`, { wireId: w.id });
      }
    }
    const map = isObj(template?.sessions) ? template.sessions : {};
    for (const s of sessions) {
      const raw = Object.hasOwn(map, s.sid) && isObj(map[s.sid]) ? map[s.sid] : {};
      for (const key of Object.keys(raw)) {
        if (SESSION_SETTING_KEYS.includes(key)) continue;
        add(`session '${s.sid}' has unknown setting '${key}'; preserved and ignored`, { nodeId: s.members[0], sessionId: s.sid });
      }
    }
  } },

  { code: 'V18', level: 'W', check({ nodes, nodeById, metaOf, inputsOf, inboundOf, outputPort, isLoopInput }, add) {
    for (const n of nodes) {
      if (!KEYED_KINDS.includes(n.kind) || n.config?.awaitAll || !metaOf(n.id)) continue;
      let paired = 0;
      for (const inp of inputsOf(n.id)) {
        if (inp.id === AWAIT_PORT_ID || inp.synthetic) continue;
        if (inp.type === 'void') continue;
        if (inp.loop || isLoopInput(n.id, inp.id)) continue;
        const w = inboundOf(n.id, inp.id);
        if (!w) continue;
        if (nodeById.get(w.from.node)?.kind === 'task') continue;
        if ((outputPort(w.from.node, w.from.port)?.when || 'always') !== 'always') continue;
        paired += 1;
      }
      if (paired >= 2) {
        add(`${n.kind} node '${n.id}' has ${paired} always-sourced payload inputs without awaitAll; `
          + 'it may double-fire on re-runs (enable Await-all or insert an AND card)', { nodeId: n.id });
      }
    }
  } },

  { code: 'V19', level: 'W', check({ liveWires, nodeById, outputPort, isLoopInput }, add) {
    for (const w of liveWires) {
      if (outputPort(w.from.node, w.from.port)?.when !== 'blocking') continue;
      if (isLoopInput(w.to.node, w.to.port)) continue;
      const target = nodeById.get(w.to.node);
      if ((target.kind === 'and' || target.kind === 'or') && IN_PORT_RE.test(w.to.port)) continue;
      if (target.kind === 'end' && w.to.port === 'result') continue;
      if (KEYED_KINDS.includes(target.kind) && w.to.port === AWAIT_PORT_ID) continue;
      add(`blocking output '${w.from.node}.${w.from.port}' is wired into '${w.to.node}.${w.to.port}', `
        + 'which is not a loop input', { wireId: w.id });
    }
  } },

  { code: 'V20', level: 'E', check({ nodes, metaOf, inputsOf, liveWires }, add) {
    const taskNodes = nodes.filter((n) => n.kind === 'task');
    if (taskNodes.length !== 1) add(`a template must declare exactly one task node (found ${taskNodes.length})`);
    for (const t of taskNodes) {
      if (!metaOf(t.id)) continue;
      if (inputsOf(t.id).length) add(`task node '${t.id}' must declare zero inputs`, { nodeId: t.id });
      if (!liveWires.some((w) => w.from.node === t.id && w.from.port === 'task')) {
        add(`task node '${t.id}' output 'task' must have at least one wire`, { nodeId: t.id, incomplete: true });
      }
    }
  } },

  { code: 'V21', level: 'E', check({ nodes, metaOf, outputsOf, isWired }, add) {
    const endNodes = nodes.filter((n) => n.kind === 'end');
    if (endNodes.length !== 1) add(`a template must declare exactly one end node (found ${endNodes.length})`);
    for (const e of endNodes) {
      if (!metaOf(e.id)) continue;
      if (outputsOf(e.id).length) add(`end node '${e.id}' must declare zero outputs`, { nodeId: e.id });
      if (!isWired(e.id, 'result')) add(`end node '${e.id}' input 'result' must be wired`, { nodeId: e.id, incomplete: true });
    }
  } },

  { code: 'V22', level: 'E', check({ nodes, portsFor, isWired }, add) {
    for (const n of nodes) {
      if (n.kind !== 'script' || !n.key) continue;
      const p = portsFor(n.id);
      if (!p.known) continue;
      const meta = p.meta || {};
      const cfg = isObj(n.config) ? n.config : {};
      const declared = Array.isArray(meta.params) ? meta.params : [];
      const byId = new Map(declared.map((d) => [d.id, d]));
      if (cfg.params !== undefined && !isObj(cfg.params)) add(`script node '${n.id}' config.params must be an object`, { nodeId: n.id });
      const values = isObj(cfg.params) ? cfg.params : {};
      for (const [id, value] of Object.entries(values)) {
        const d = byId.get(id);
        if (!d) {
          add(`script node '${n.id}' sets unknown param '${id}'; script "${n.key}" declares ${declared.length ? declared.map((x) => x.id).join(', ') : 'no params'}`, { nodeId: n.id });
          continue;
        }
        const bad = paramValueError(d, value);
        if (bad) add(`script node '${n.id}' param '${id}': ${bad}`, { nodeId: n.id });
      }
      const enginePort = p.ported && p.inputs.some((x) => x && x.id === PARAMS_PORT.id && x.engine === 'params');
      if (cfg.paramsPort !== undefined && typeof cfg.paramsPort !== 'boolean') {
        add(`script node '${n.id}' config.paramsPort must be true or false`, { nodeId: n.id });
      } else if (cfg.paramsPort === true && p.ported && !enginePort) {
        add(wirableParams(meta).length
          ? `script node '${n.id}' enables paramsPort but script "${n.key}" already declares an input named '${PARAMS_PORT.id}'`
          : `script node '${n.id}' enables paramsPort but script "${n.key}" declares no param a wire can set`, { nodeId: n.id });
      }
      const wireDelivers = enginePort && isWired(n.id, PARAMS_PORT.id);
      for (const d of declared) {
        if (wireDelivers && WIRABLE_PARAM_TYPES.includes(d.type)) continue;
        if (d.required && values[d.id] === undefined && d.default === undefined) {
          add(`script node '${n.id}' is missing required param '${d.id}'`, { nodeId: n.id, incomplete: true });
        }
      }
      if (meta.ports !== 'config' && cfg.ports !== undefined) {
        add(`script node '${n.id}' carries config.ports but script "${n.key}" declares its ports in its sidecar`, { nodeId: n.id });
      }
      if (cfg.mock !== undefined) {
        for (const e of mockErrors(cfg.mock, p.ported ? p.outputs : [])) add(`script node '${n.id}' config.mock: ${e}`, { nodeId: n.id });
      }
      if (cfg.timeoutMs !== undefined && (!Number.isInteger(cfg.timeoutMs) || cfg.timeoutMs < MIN_TIMEOUT_MS)) {
        add(`script node '${n.id}' timeoutMs must be an integer >= ${MIN_TIMEOUT_MS} ms (got ${JSON.stringify(cfg.timeoutMs)})`, { nodeId: n.id });
      } else if (cfg.timeoutMs > MAX_TIMEOUT_MS) {
        add(`script node '${n.id}' timeoutMs must be at most ${MAX_TIMEOUT_MS} ms (24 h) (got ${cfg.timeoutMs})`, { nodeId: n.id });
      }
    }
  } },

  { code: 'V23', level: 'E', check({ nodes }, add) {
    for (const n of nodes) {
      if (n.kind !== 'agent' || !isObj(n.config)) continue;
      const { maxQuestions, promptHints } = n.config;
      if (maxQuestions !== undefined && !(Number.isInteger(maxQuestions) && maxQuestions >= 1 && maxQuestions <= 8)) {
        add(`node '${n.id}' config.maxQuestions must be an integer from 1 to 8`, { nodeId: n.id });
      }
      if (promptHints !== undefined && typeof promptHints !== 'string') {
        add(`node '${n.id}' config.promptHints must be a string`, { nodeId: n.id });
      }
      for (const k of ['timeLimitMinutes', 'idleLimitMinutes']) {
        const err = nodeLimitError(n.config[k]);
        if (err) add(`node '${n.id}' config.${k}: ${err}`, { nodeId: n.id });
      }
      if (n.config.verdictOptional !== undefined && typeof n.config.verdictOptional !== 'boolean') {
        add(`node '${n.id}' config.verdictOptional must be true or false`, { nodeId: n.id });
      }
    }
  } },

  { code: 'V24', level: 'E', check({ wires, loopWireIds }, add) {
    for (const w of wires) {
      const mode = w?.config?.onExhausted;
      if (mode === undefined) continue;
      if (mode !== 'clean' && mode !== 'gate') {
        add(`wire '${w.id}' onExhausted must be 'clean' or 'gate' (got ${JSON.stringify(mode)})`, { wireId: w.id });
      }
      if (!loopWireIds.has(w.id)) add(`wire '${w.id}' carries onExhausted but is not a loop wire`, { wireId: w.id });
    }
  } },

  { code: 'V25', level: 'E', check({ nodes }, add) {
    for (const n of nodes) {
      const v = isObj(n.config) ? n.config.session : undefined;
      if (v === undefined || v === null) continue;
      if (typeof v !== 'string' || !SESSION_ID_RE.test(v)) {
        add(`node '${n.id}' config.session must be an id like 's_k3f9a2b1' (got ${JSON.stringify(v)})`, { nodeId: n.id, sessionId: null });
      } else if (n.kind === 'script') {
        add(`script node '${n.id}' cannot join session '${v}'; only agent steps can run in a session`, { nodeId: n.id, sessionId: null });
      } else if (n.kind !== 'agent' && KINDS.includes(n.kind)) {
        add(`${n.kind} node '${n.id}' cannot join session '${v}'; flow cards ride along, they are never members`, { nodeId: n.id, sessionId: null });
      }
    }
  } },

  { code: 'V26', level: 'E', check({ sessions }, add) {
    for (const s of sessions) {
      if (s.members.length <= MAX_SESSION_MEMBERS) continue;
      add(`session '${s.sid}' has ${s.members.length} steps; a session holds ${SESSION_MIN_MEMBERS} to ${MAX_SESSION_MEMBERS}`, { nodeId: s.members[0], sessionId: s.sid });
    }
  } },

  { code: 'V26', level: 'W', check({ sessions }, add) {
    for (const s of sessions) {
      if (s.members.length >= SESSION_MIN_MEMBERS) continue;
      add(`session '${s.sid}' has one step ('${s.members[0]}'); it runs as its own session`, { nodeId: s.members[0], sessionId: s.sid });
    }
  } },

  { code: 'V27', level: 'E', check({ template, portsFn, loops, sessions }, add) {
    for (const s of sessions) {
      if (s.members.length < SESSION_MIN_MEMBERS) continue;
      const i = consecutiveIssue(template, portsFn, s.members, { loops });
      if (!i) continue;
      add(i.kind === 'disconnected'
        ? `session '${s.sid}' is not consecutive; '${i.a}' and '${i.b}' are not wired together inside it`
        : `session '${s.sid}' is not consecutive; '${i.via}' runs between '${i.a}' and '${i.b}' but is outside the session`,
      { nodeId: s.members[0], sessionId: s.sid });
    }
  } },

  { code: 'V28', level: 'W', check({ wires, nodeById, sessions }, add) {
    for (const s of sessions) {
      if (s.members.length < SESSION_MIN_MEMBERS) continue;
      const members = new Set(s.members);
      const inC = new Set(s.closure);
      const reach = new Set(s.members);
      const todo = [...s.members];
      while (todo.length) {
        const id = todo.pop();
        for (const w of wires) {
          if (w?.from?.node !== id || !nodeById.has(w?.to?.node) || reach.has(w.to.node)) continue;
          reach.add(w.to.node);
          todo.push(w.to.node);
        }
      }
      for (const wid of s.crossingLoops) {
        const w = wires.find((x) => x?.id === wid && nodeById.has(x?.from?.node) && nodeById.has(x?.to?.node));
        const src = w ? nodeById.get(w.from.node) : null;
        if (!src || !members.has(w.to.node) || inC.has(src.id) || (src.kind !== 'agent' && src.kind !== 'script') || !reach.has(src.id)) continue;
        add(`loop wire '${w.id}' runs '${src.id}' outside session '${s.sid}'; the session waits for it`, { nodeId: w.to.node, sessionId: s.sid });
      }
    }
  } },

  { code: 'V29', level: 'W', check({ nodeById, inputsOf, isWired, sessions }, add) {
    for (const s of sessions) {
      if (s.members.length < SESSION_MIN_MEMBERS) continue;
      for (const m of s.members) {
        const fans = inputsOf(m).some((p) => p?.expands === true && isWired(m, p.id)) || roleReviewOf(nodeById.get(m)?.config) !== null;
        if (fans) add(`node '${m}' fans out ×N in session '${s.sid}'; its tasks run outside the session; fix rounds run inside`, { nodeId: m, sessionId: s.sid });
      }
    }
  } },

  { code: 'V30', level: 'E', check({ template, sessions }, add) {
    const map = isObj(template?.sessions) ? template.sessions : {};
    for (const s of sessions) {
      const raw = Object.hasOwn(map, s.sid) && isObj(map[s.sid]) ? map[s.sid] : null;
      if (!raw) continue;
      const at = { nodeId: s.members[0], sessionId: s.sid };
      const set = (k) => raw[k] !== undefined && raw[k] !== null;
      if (set('mode') && !SESSION_MODES.includes(raw.mode)) add(`session '${s.sid}' mode must be 'subagents' or 'shared' (got ${JSON.stringify(raw.mode)})`, at);
      if (set('label') && !(typeof raw.label === 'string' && raw.label.length >= 1 && raw.label.length <= SESSION_LABEL_MAX && !CONTROL_RE.test(raw.label))) {
        add(`session '${s.sid}' label must be 1 to ${SESSION_LABEL_MAX} characters with no control characters`, at);
      }
      for (const k of ['hostModel', 'hostEffort']) {
        if (set(k) && !(typeof raw[k] === 'string' && raw[k].trim())) add(`session '${s.sid}' ${k} must be a non-empty string`, at);
      }
    }
  } },

  { code: 'V31', level: 'E', check({ nodes }, add) {
    for (const n of nodes) {
      if (n.kind !== 'agent') continue;
      for (const issue of roleReviewIssues(n.config)) add(`node '${n.id}': ${issue}`, { nodeId: n.id });
    }
  } },

  { code: 'V32', level: 'E', check({ nodes, portsFn }, add) {
    for (const n of nodes) {
      if (n.kind !== 'agent' || !isObj(n.config) || n.config.extraInputs === undefined) continue;
      const list = n.config.extraInputs;
      const at = { nodeId: n.id };
      if (!Array.isArray(list)) { add(`node '${n.id}' config.extraInputs must be a list of { id, type: 'md' }`, at); continue; }
      if (list.length > EXTRA_INPUTS_MAX) { add(`node '${n.id}' config.extraInputs holds at most ${EXTRA_INPUTS_MAX} inputs`, at); continue; }
      const own = new Set(portsOf(portsFn, { ...n, config: { ...n.config, extraInputs: undefined } }).inputs.map((p) => p?.id));
      const seen = new Set();
      list.forEach((e, i) => {
        if (!isObj(e) || typeof e.id !== 'string' || !PORT_ID_RE.test(e.id)) { add(`node '${n.id}' config.extraInputs[${i}] must be { id, type: 'md' }`, at); return; }
        if (e.type !== 'md') add(`node '${n.id}' config.extraInputs '${e.id}' must be of type md`, at);
        else if (own.has(e.id)) add(`node '${n.id}' config.extraInputs '${e.id}' clashes with an input of this agent`, at);
        else if (seen.has(e.id)) add(`node '${n.id}' config.extraInputs '${e.id}' is declared twice`, at);
        seen.add(e.id);
      });
    }
  } },

  { code: 'V33', level: 'W', check({ nodes, portsFor }, add) {
    const counts = new Map();
    const countOf = (text) => {
      if (!counts.has(text)) counts.set(text, lintShell(text).length);
      return counts.get(text);
    };
    for (const n of nodes) {
      if (n.kind !== 'script' || !n.key) continue;
      const p = portsFor(n.id);
      if (!p.known) continue;
      const meta = p.meta || {};
      const commands = (Array.isArray(meta.params) ? meta.params : []).filter((d) => d && d.type === 'command');
      if (!commands.length) continue;
      const values = effectiveScriptParams(meta, isObj(n.config) ? n.config : {});
      let count = 0;
      for (const d of commands) if (typeof values[d.id] === 'string') count += countOf(values[d.id]);
      const issue = shellWarningIssue(n.id, count);
      if (issue) add(issue.message, { nodeId: n.id, count });
    }
  } },

  { code: 'V34', level: 'E', check({ nodes }, add) {
    for (const n of nodes) {
      if (n.kind !== 'agent' || !isObj(n.config) || n.config.engine === undefined) continue;
      if (!MODEL_ENGINE_NAMES.includes(n.config.engine)) add(`node '${n.id}' config.engine must be one of ${MODEL_ENGINE_NAMES.join(', ')}`, { nodeId: n.id });
      else if (!(typeof n.config.model === 'string' && n.config.model.trim())) add(`node '${n.id}' config.engine needs config.model beside it`, { nodeId: n.id });
    }
  } },

  { code: 'V35', level: 'E', check({ wires, metaOf, inputPort }, add) {
    for (const w of wires) {
      const fromId = w?.from?.node;
      const toId = w?.to?.node;
      if (metaOf(fromId)?.writes !== 'outputs') continue;
      if (!inputPort(toId, w?.to?.port)?.expands) continue;
      add(`node '${fromId}' writes only its own outputs, so its output '${w?.from?.port}' cannot feed the expanding input '${toId}.${w?.to?.port}'`, { nodeId: fromId, wireId: w.id });
    }
  } },
];

export function shellWarningIssue(nodeId, count) {
  if (!Number.isInteger(count) || count < 1) return null;
  return { code: 'V33', message: `script node '${nodeId}' has ${count} shell warning${count === 1 ? '' : 's'}`, nodeId, count };
}

export const CANVAS_WARNING_CODES = Object.freeze(['V16', 'V17', 'V18', 'V19', 'V33']);

export const SESSION_ISSUE_CODES = Object.freeze(['V25', 'V26', 'V27', 'V28', 'V29', 'V30']);
