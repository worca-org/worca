import { TEMPLATE_VERSION, AWAIT_PORT, DEFAULT_MAX_CYCLES, FLOW_LABEL, KEYED_KINDS } from './constants.mjs';
import { portsFnFor, portsOf, resolveOrOutType } from './ports.mjs';
import { classifyLoops } from './loops.mjs';
import { rankNodes } from './layout.mjs';
import { pickTemplateExtras, normalizeSessions } from './template.mjs';
import { isIconImageUrl } from './agent-icon.mjs';
import { sanitizeIcon } from './icon-sanitize.mjs';
export { sanitizeIcon };

export const UI_PHASE = Object.freeze({
  clarify: 'clarify',
  planner: 'plan', refiner: 'refine', decomposer: 'decompose', implementer: 'implement', reviewer: 'review',
  manualTestsChecklist: 'manual-checklist', manualWebUiTesting: 'manual-web', planReviewer: 'plan-review',
  workspaceReviewer: 'review',
});

const isNode = (n) => Boolean(n) && typeof n === 'object' && !Array.isArray(n) && typeof n.id === 'string';
const isWire = (w) => Boolean(w) && typeof w === 'object' && !Array.isArray(w)
  && typeof w?.from?.node === 'string' && typeof w?.to?.node === 'string';

export function buildGraphManifest(tpl, agentsByKey, opts = {}) {
  const overlays = opts.overlays || {};
  const runEngine = typeof opts.engine === 'string' && opts.engine ? opts.engine : 'claude';
  const scripts = opts.scripts || {};
  const nodeOverlays = overlays.nodes || {};
  const wireOverlays = overlays.wires || {};
  const portsFn = portsFnFor(agentsByKey, scripts);
  const nodes = (Array.isArray(tpl?.nodes) ? tpl.nodes : []).filter(isNode);
  const wires = (Array.isArray(tpl?.wires) ? tpl.wires : []).filter(isWire);
  const loops = classifyLoops(tpl, portsFn);
  const ranks = rankNodes(tpl, loops);
  const launchIndex = new Map(loops.launchOrder.map((id, i) => [id, i]));
  const isWired = new Set(wires.map((w) => `${w?.to?.node}.${w?.to?.port}`));

  const manifestNodes = nodes.map((node) => {
    const resolved = portsOf(portsFn, node);
    const keyed = KEYED_KINDS.includes(node.kind);
    const meta = node.kind === 'agent' ? (agentsByKey?.[node.key] || null)
      : node.kind === 'script' ? (scripts?.[node.key] || null) : null;
    const over = nodeOverlays[node.id] || {};
    const cfg = node.config || {};
    const outType = (port) => (node.kind === 'or' && (!port.type || port.type === 'any')
      ? (resolveOrOutType(tpl, portsFn, node.id) || 'any') : port.type);
    const cell = {
      id: node.id,
      kind: node.kind,
      key: keyed ? node.key : null,
      x: Number(node.x) || 0,
      y: Number(node.y) || 0,
      label: keyed ? (meta?.displayName || node.key) : (FLOW_LABEL[node.kind] || node.kind),
      uiPhase: node.kind === 'agent' ? (UI_PHASE[node.key] || node.key) : keyed ? node.key : node.kind,
      config: { ...(node.config || {}) },
      ports: {
        inputs: resolved.inputs.filter((p) => !p.synthetic).map((p) => ({
          id: p.id, type: p.type, required: p.required !== false, loop: !!p.loop, expands: !!p.expands,
          ...(p.engine ? { engine: p.engine } : {}) })),
        outputs: resolved.outputs.map((p) => ({ id: p.id, type: outType(p), when: p.when || 'always' })),
        await: resolved.inputs.some((p) => p.synthetic),
      },
    };
    if (node.kind === 'agent') {
      cell.color = meta?.color || '';
      cell.icon = sanitizeIcon(meta?.icon);
      if (isIconImageUrl(meta?.iconImage)) cell.iconImage = meta.iconImage;
      cell.model = over.model ?? cfg.model ?? '';
      // Why: An undefined effort means none: the template's would go to a model it was not chosen for on resume.
      cell.effort = Object.hasOwn(over, 'effort') ? (over.effort ?? '') : (cfg.effort ?? '');
      const stepEngine = over.engine ?? (typeof cfg.model === 'string' && cfg.model ? cfg.engine : undefined);
      if (typeof stepEngine === 'string' && stepEngine && stepEngine !== runEngine) cell.engine = stepEngine;
      cell.askQuestions = !!(over.askQuestions ?? cfg.askQuestions ?? meta?.questionsDefault ?? false);
      cell.awaitAll = !!(over.awaitAll ?? cfg.awaitAll ?? false);
      cell.fanOut = !!(over.fanOut ?? cfg.fanOut ?? meta?.fanOut ?? false);
      cell.subagentModel = over.subagentModel ?? cfg.subagentModel ?? '';
      cell.subagentEffort = over.subagentEffort ?? cfg.subagentEffort ?? '';
      if (over.roles && typeof over.roles === 'object' && Object.keys(over.roles).length) cell.roles = over.roles;
      if (over.wanted && typeof over.wanted === 'object') cell.wanted = over.wanted;
      if (over.modelSource !== undefined) cell.modelSource = over.modelSource;
      if (meta?.progressStage) cell.progressStage = meta.progressStage;
      if (meta?.writesProject === false) cell.writesProject = false;
    }
    if (node.kind === 'script') {
      cell.color = meta?.color || '';
      cell.icon = sanitizeIcon(meta?.icon);
      cell.runtime = meta?.runtime || '';
      cell.awaitAll = !!(over.awaitAll ?? cfg.awaitAll ?? false);
    }
    if (node.kind === 'and' || node.kind === 'or' || node.kind === 'combine') {
      cell.arity = Number.isInteger(cfg.arity) ? cfg.arity : 2;
    }
    return cell;
  });

  const manifestWires = wires.map((w) => {
    const loop = loops.loopWireIds.has(w.id);
    const cell = { id: w.id, from: { node: w.from.node, port: w.from.port },
      to: { node: w.to.node, port: w.to.port }, loop };
    if (loop) cell.maxCycles = coerceCycles(wireOverlays[w.id]?.maxCycles ?? w.config?.maxCycles);
    if (loop && w.config?.onExhausted !== undefined) cell.onExhausted = w.config.onExhausted;
    return cell;
  });

  const byRank = new Map();
  for (const node of manifestNodes) {
    const r = ranks[node.id] ?? 0;
    if (!byRank.has(r)) byRank.set(r, []);
    byRank.get(r).push(node);
  }
  const agentCells = [...byRank.keys()].sort((a, b) => a - b).map((r) => ({
    kind: 'agents',
    nodes: byRank.get(r)
      .sort((a, b) => (launchIndex.get(a.id) ?? 0) - (launchIndex.get(b.id) ?? 0))
      .map((n) => ({
        id: n.id,
        key: n.key,
        uiPhase: n.uiPhase,
        label: n.label,
        color: n.color || '',
        sub: (n.key && (agentsByKey?.[n.key] || scripts?.[n.key])?.description) || '',
        cycles: n.ports.inputs.some((p) => p.loop && isWired.has(`${n.id}.${p.id}`)),
        model: n.model || '',
        effort: n.effort || '',
      })),
  }));

  const extras = pickTemplateExtras(tpl, Array.isArray(tpl?.nodes) ? tpl.nodes : []);
  delete extras.canvas;
  return {
    version: 2,
    template: { id: tpl?.id ?? '', name: tpl?.name ?? '' },
    graph: { nodes: manifestNodes, wires: manifestWires },
    bookends: { preflight: true, done: true },
    steps: [
      { kind: 'preflight', nodes: [{ id: 'preflight', label: 'Preflight', sub: 'checks' }] },
      ...agentCells,
      { kind: 'done', nodes: [{ id: 'done', label: 'Done', sub: 'complete' }] },
    ],
    feedbacks: manifestWires.filter((w) => w.loop)
      .map((w) => ({ id: w.id, from: w.from.node, to: w.to.node, maxCycles: w.maxCycles })),
    ...extras,
  };
}

function coerceCycles(value) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 1 ? n : DEFAULT_MAX_CYCLES;
}

export function manifestPortsFn(manifest) {
  const byId = new Map((manifest?.graph?.nodes || []).map((n) => [n.id, n]));
  return (node) => {
    const cell = byId.get(node?.id);
    if (!cell) return undefined;
    return {
      known: true,
      ported: true,
      inputs: cell.ports.await ? [...cell.ports.inputs, AWAIT_PORT] : [...cell.ports.inputs],
      outputs: [...cell.ports.outputs],
      displayName: cell.label,
      color: cell.color,
      icon: cell.icon,
      ...(cell.iconImage ? { iconImage: cell.iconImage } : {}),
      runtime: cell.runtime,
      verdict: cell.ports.outputs.some((p) => p.when && p.when !== 'always') ? { filename: '' } : undefined,
    };
  };
}

export function manifestTemplate(manifest) {
  const nodes = (manifest?.graph?.nodes || []).map((n) => {
    const node = { id: n.id, kind: n.kind, x: n.x, y: n.y, config: { ...(n.config || {}) } };
    if (KEYED_KINDS.includes(n.kind)) node.key = n.key;
    return node;
  });
  const sessions = normalizeSessions(manifest?.sessions, nodes);
  return {
    id: manifest?.template?.id ?? '',
    name: manifest?.template?.name ?? '',
    version: TEMPLATE_VERSION,
    domain: '',
    nodes,
    wires: (manifest?.graph?.wires || []).map((w) => {
      const wire = { id: w.id, from: { ...w.from }, to: { ...w.to } };
      if (w.loop && w.maxCycles !== undefined) wire.config = { maxCycles: w.maxCycles };
      if (w.loop && w.onExhausted !== undefined) wire.config = { ...(wire.config || {}), onExhausted: w.onExhausted };
      return wire;
    }),
    ...(sessions ? { sessions } : {}),
  };
}

export function manifestEngines(manifest) {
  const out = new Set();
  for (const n of Array.isArray(manifest?.graph?.nodes) ? manifest.graph.nodes : []) {
    if (!n || typeof n !== 'object') continue;
    if (typeof n.engine === 'string' && n.engine) out.add(n.engine);
    for (const r of Object.values(n.roles && typeof n.roles === 'object' ? n.roles : {})) {
      if (r && typeof r.engine === 'string' && r.engine) out.add(r.engine);
    }
  }
  return [...out].sort();
}

export function manifestWithoutEngines(manifest) {
  const copy = structuredClone(manifest);
  for (const n of Array.isArray(copy?.graph?.nodes) ? copy.graph.nodes : []) {
    if (!n || typeof n !== 'object') continue;
    delete n.engine;
    for (const r of Object.values(n.roles && typeof n.roles === 'object' ? n.roles : {})) if (r && typeof r === 'object') delete r.engine;
  }
  return copy;
}
