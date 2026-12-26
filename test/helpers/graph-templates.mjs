import { writeGraphWorkflow } from '../../src/core/workflows.mjs';
import { SEED_TEMPLATES } from '../../src/core/graph/seed-templates.mjs';
import { GRAPH_DEFAULT_WORKFLOW } from '../../src/core/workflows.mjs';
import { buildGraphManifest } from '../../src/shared/graph/manifest.mjs';
import { loadAgentRegistry } from '../../src/core/agent-registry.mjs';

export async function writeSeedGraph(seedId, id = seedId) {
  const t = SEED_TEMPLATES.find((s) => s.id === seedId);
  if (!t) throw new Error(`unknown seed template: ${seedId}`);
  return writeGraphWorkflow({ id, name: t.name, domain: t.domain, nodes: t.nodes, wires: t.wires });
}

export function graphResumePoint(over = {}) {
  const manifest = buildGraphManifest(GRAPH_DEFAULT_WORKFLOW, loadAgentRegistry());
  return {
    version: 2,
    snapshot: null,
    manifest,
    nodes: [],
    planVersion: 0,
    stepModels: null,
    workflowId: GRAPH_DEFAULT_WORKFLOW.id,
    checkpointRef: null,
    pausedAt: '2026-06-09T00:00:00Z',
    ...over,
  };
}
