// test/helpers/run-line-fixtures.mjs
// Graphs for the run page's one-line status bar and the step helpers under it (src/shared/graph/steps.mjs): every
// shipped workflow built the way a run builds it, and small hand graphs with a fix loop.
import * as BUILTINS from '../../src/core/graph/builtin-workflows.mjs';
import { GRAPH_PRESENTATION_WORKFLOW } from '../../src/core/graph/presentation-workflow.mjs';
import { GRAPH_PROMO_VIDEO_WORKFLOW } from '../../src/core/graph/promo-video-workflow.mjs';
import { GRAPH_ARCHITECTURE_WORKFLOW } from '../../src/core/graph/architecture-workflow.mjs';
import { SEED_TEMPLATES } from '../../src/core/graph/seed-templates.mjs';
import { buildGraphManifest } from '../../src/shared/graph/manifest.mjs';
import { loadAgentRegistry } from '../../src/core/agent-registry.mjs';
import { loadScriptRegistry } from '../../src/core/script-registry.mjs';

/**
 * Every shipped workflow template, one per id: the built-ins with a graph (the auto stub has none), the presentation,
 * promo video and architecture workflows, and the seed templates.
 * @returns {object[]}
 */
export function shippedGraphs() {
  const all = [
    ...Object.values(BUILTINS).filter((v) => v && typeof v === 'object' && typeof v.id === 'string' && Array.isArray(v.nodes)),
    GRAPH_PRESENTATION_WORKFLOW, GRAPH_PROMO_VIDEO_WORKFLOW, GRAPH_ARCHITECTURE_WORKFLOW,
    ...SEED_TEMPLATES,
  ];
  const byId = new Map();
  for (const tpl of all) if (!byId.has(tpl.id)) byId.set(tpl.id, tpl);
  return [...byId.values()];
}

let registries = null;
/** The shipped agents and scripts, no user folders and no plugins (built once). */
function shippedRegistries() {
  if (!registries) {
    const agents = loadAgentRegistry(undefined, { userAgentsDir: null, includePlugins: false });
    const scripts = loadScriptRegistry({ userScriptsDir: null, includePlugins: false, agentKeys: Object.keys(agents) });
    registries = { agents, scripts };
  }
  return registries;
}

/**
 * The manifest a run of the shipped workflow `id` carries. Built with the script registry: without it a script card
 * has no ports, and every loop wire leaving a script is lost.
 * @param {string} id
 * @returns {object}
 */
export function shipped(id) {
  const tpl = shippedGraphs().find((t) => t.id === id);
  if (!tpl) throw new Error(`no shipped workflow ${id}`);
  const { agents, scripts } = shippedRegistries();
  return buildGraphManifest(tpl, agents, { scripts });
}

const card = (id, kind, label, x, y) => ({ id, kind, label, x, y });
const wire = (id, from, to, loop = false) => ({
  id, from: { node: from, port: 'out' }, to: { node: to, port: loop ? 'fix' : 'in' }, loop,
});

/** Plan → Build → Review; Review → Fixer is the only loop wire and the only wire into Fixer; Fixer → Review is forward. */
export function fixer() {
  return { version: 2, graph: {
    nodes: [card('n_task', 'task', 'Task', 0, 0), card('n_plan', 'agent', 'Plan', 200, 0),
      card('n_build', 'agent', 'Build', 400, 0), card('n_review', 'agent', 'Review', 600, 0),
      card('n_fixer', 'agent', 'Fixer', 600, 200)],
    wires: [wire('w1', 'n_task', 'n_plan'), wire('w2', 'n_plan', 'n_build'), wire('w3', 'n_build', 'n_review'),
      wire('w4', 'n_review', 'n_fixer', true), wire('w5', 'n_fixer', 'n_review')],
  } };
}

/** Impl → Review; Review → Fix is the only loop wire and the only wire into Fix; Fix → Impl is forward. */
export function fixerFirst() {
  return { version: 2, graph: {
    nodes: [card('n_task', 'task', 'Task', 0, 0), card('n_impl', 'agent', 'Impl', 200, 0),
      card('n_review', 'agent', 'Review', 400, 0), card('n_fix', 'agent', 'Fix', 200, 200)],
    wires: [wire('w1', 'n_task', 'n_impl'), wire('w2', 'n_impl', 'n_review'), wire('w3', 'n_review', 'n_fix', true),
      wire('w4', 'n_fix', 'n_impl')],
  } };
}
