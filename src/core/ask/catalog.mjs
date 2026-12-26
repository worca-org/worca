import { listProjects as realListProjects } from '../projects.mjs';
import { listWorkspaces as realListWorkspaces } from '../workspaces.mjs';
import { listWorkflows as realListWorkflows, GRAPH_DEFAULT_WORKFLOW, GRAPH_LEAN_WORKFLOW, GRAPH_MEMORY_DEFRAG_WORKFLOW } from '../workflows.mjs';
import { classifyLoops } from '../../shared/graph/loops.mjs';
import { rankNodes } from '../../shared/graph/layout.mjs';
import { registryPortsFn } from '../graph/registry-ports.mjs';
import { workflowTakesPlan } from '../../shared/graph/takes-plan.mjs';
import { workflowLeavesPlans } from '../../shared/graph/leaves-plans.mjs';
import { portsOf } from '../../shared/graph/ports.mjs';
import { PLAN_INDEX_FILE } from '../plan-index.mjs';
import { listModels as realListModels, modelCostConfig } from '../config.mjs';
import { modelFacts } from '../model-tiers.mjs';

function graphSteps(tpl, portsFn) {
  const ranks = rankNodes(tpl, classifyLoops(tpl, portsFn));
  const byRank = new Map();
  for (const node of tpl.nodes) {
    if (!node || node.kind !== 'agent') continue;
    const r = ranks[node.id] ?? 0;
    if (!byRank.has(r)) byRank.set(r, []);
    byRank.get(r).push(node);
  }
  return [...byRank.keys()].sort((a, b) => a - b).map((r) => byRank.get(r));
}
import { loadAgentRegistry as realLoadAgentRegistry } from '../agent-registry.mjs';
import { agentVocabulary } from '../auto/classify.mjs';

export function shapeAgents(registry, { all = false } = {}) {
  const loops = (m) => {
    const outs = Array.isArray(m?.outputs) ? m.outputs : [];
    const blocking = outs.find((o) => o && o.when === 'blocking') || null;
    if (!blocking) return false;
    const ins = Array.isArray(m?.inputs) ? m.inputs.filter((p) => p && p.loop) : [];
    return ins.some((i) => i.type === 'any' || i.type === blocking.type);
  };
  return agentVocabulary(registry, all ? { limit: Infinity } : { domain: 'coding' })
    .map((c) => ({
      key: c.key, displayName: c.displayName, purpose: c.purpose, inputs: c.inputs, outputs: c.outputs,
      verifier: c.verifier, clarifier: c.clarifier, selfLoop: loops(registry[c.key]), fanOut: c.fanOut, asksQuestions: c.asksQuestions,
    }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

function leavesPlansOf(portsFn) {
  const outputFilesOf = (node) => portsOf(portsFn, node).outputs
    .map((o) => (o && typeof o.filename === 'string' ? o.filename : '')).filter(Boolean);
  return (tpl) => workflowLeavesPlans(tpl, { outputFilesOf, fileName: PLAN_INDEX_FILE });
}

export function planningPair(catalog) {
  const list = catalog && Array.isArray(catalog.workflows) ? catalog.workflows : [];
  const pick = (mark) => list.find((w) => w && typeof w.id === 'string' && w[mark] === true) || null;
  const planning = pick('leavesPlans');
  const build = pick('takesPlan');
  return planning && build ? { planning: { id: planning.id, name: planning.name }, build: { id: build.id, name: build.name } } : null;
}

export function catalogPlanning({ loadAgentRegistry = realLoadAgentRegistry, buildCatalog: build = null } = {}) {
  return {
    leaves(template) {
      let registry = {};
      try { registry = loadAgentRegistry() || {}; } catch { registry = {}; }
      try { return leavesPlansOf(registryPortsFn(registry))(template); } catch { return false; }
    },
    async possible() {
      try { return planningPair(await (build || buildCatalog)()) !== null; } catch { return false; }
    },
  };
}

export function shapeWorkflow(tpl, registry = {}) {
  if (tpl && tpl.version === 2 && Array.isArray(tpl.nodes)) {
    const portsFn = registryPortsFn(registry);
    const groups = graphSteps(tpl, portsFn);
    const { loopWireIds } = classifyLoops(tpl, portsFn);
    return {
      id: tpl.id,
      name: tpl.name,
      domain: typeof tpl.domain === 'string' && tpl.domain ? tpl.domain : 'general',
      origin: tpl.origin ?? null,
      steps: groups.map((group) => group.map((node) => {
        const meta = registry && registry[node.key] ? registry[node.key] : null;
        return {
          nodeId: node.id,
          key: node.key,
          displayName: meta && meta.displayName ? meta.displayName : node.key,
          description: meta && typeof meta.description === 'string' ? meta.description : '',
        };
      })),
      feedbacks: (tpl.wires || []).filter((w) => w && loopWireIds.has(w.id))
        .map((w) => ({ id: w.id, from: w.from.node, to: w.to.node })),
      ...(workflowTakesPlan(tpl) ? { takesPlan: true } : {}),
      ...(leavesPlansOf(portsFn)(tpl) ? { leavesPlans: true } : {}),
    };
  }
  const steps = Array.isArray(tpl.steps) ? tpl.steps : [];
  const feedbacks = Array.isArray(tpl.feedbacks) ? tpl.feedbacks : [];
  return {
    id: tpl.id,
    name: tpl.name,
    domain: typeof tpl.domain === 'string' && tpl.domain ? tpl.domain : 'general',
    origin: tpl.origin ?? null,
    steps: steps.map((group) => (Array.isArray(group) ? group : []).map((node) => {
      const meta = registry && node && registry[node.key] ? registry[node.key] : null;
      return {
        nodeId: node.id,
        key: node.key,
        displayName: meta && typeof meta.displayName === 'string' && meta.displayName ? meta.displayName : node.key,
        description: meta && typeof meta.description === 'string' ? meta.description : '',
      };
    })),
    feedbacks: feedbacks.map((f) => ({ id: f.id, from: f.from, to: f.to })),
  };
}

export function createCatalog({
  listProjects = realListProjects,
  listWorkspaces = realListWorkspaces,
  listWorkflows = realListWorkflows,
  defaultWorkflow = GRAPH_DEFAULT_WORKFLOW,
  builtinWorkflows = [GRAPH_LEAN_WORKFLOW, GRAPH_MEMORY_DEFRAG_WORKFLOW],
  loadAgentRegistry = realLoadAgentRegistry,
  listModels = realListModels,
  costOf = modelCostConfig,
} = {}) {
  async function buildCatalog() {
    const [projects, workspaces, workflows] = await Promise.all([listProjects(), listWorkspaces(), listWorkflows()]);
    let registry = {};
    try { registry = loadAgentRegistry() || {}; } catch { registry = {}; }
    // Why: A model catalog that cannot be read must not take down the whole chat prompt.
    let models = [];
    try { models = modelFacts(await listModels(''), { costOf }); } catch { models = []; }
    const builtins = [defaultWorkflow, ...builtinWorkflows];
    const builtinIds = new Set(builtins.map((t) => t.id));
    const templates = [
      ...builtins,
      ...workflows.filter((t) => t && !builtinIds.has(t.id)),
    ];
    return {
      projects: projects.map((p) => ({ key: p.key, name: p.name, path: p.path })),
      workspaces: workspaces.map((w) => ({ id: w.id, name: w.name, projectKeys: [...(w.projectKeys || [])] })),
      workflows: templates.map((t) => shapeWorkflow(t, registry)),
      agents: shapeAgents(registry),
      allAgents: shapeAgents(registry, { all: true }),
      models,
    };
  }
  return { buildCatalog };
}

export const buildCatalog = createCatalog().buildCatalog;
