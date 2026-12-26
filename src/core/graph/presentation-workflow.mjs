import { deepFreeze } from './builtin-workflows.mjs';

export const PRESENTATION_WORKFLOW_ID = 'wf_presentation';

// Why: New nodes or wires: append the old fingerprint and bump SCHEMA_VERSION, or old installs break.
export const GRAPH_PRESENTATION_WORKFLOW = deepFreeze({
  id: PRESENTATION_WORKFLOW_ID,
  name: 'Presentation',
  version: 2,
  domain: 'presentation',
  createdAt: '2026-09-15T00:00:00.000Z',
  updatedAt: '2026-09-15T00:00:00.000Z',
  nodes: [
    { id: 'n_task', kind: 'task', x: 40, y: 200, config: {} },
    { id: 'n_clarify', kind: 'agent', key: 'deckClarify', x: 320, y: 200, config: {} },
    { id: 'n_narr', kind: 'agent', key: 'deckNarrative', x: 600, y: 200, config: { askQuestions: true } },
    { id: 'n_system', kind: 'agent', key: 'deckSystem', x: 880, y: 200, config: { askQuestions: true } },
    { id: 'n_build', kind: 'agent', key: 'deckBuilder', x: 1160, y: 200, config: { awaitAll: true } },
    { id: 'n_audit', kind: 'agent', key: 'deckAudit', x: 1440, y: 200, config: {} },
    { id: 'n_review', kind: 'agent', key: 'deckReviewer', x: 1720, y: 200, config: {} },
    { id: 'n_outputs', kind: 'agent', key: 'deckOutputs', x: 320, y: 430, config: { askQuestions: true } },
    { id: 'n_pdf', kind: 'script', key: 'deckPdf', x: 2000, y: 200, config: {} },
    { id: 'n_audio', kind: 'script', key: 'deckAudio', x: 2280, y: 200, config: {} },
    { id: 'n_bundle', kind: 'script', key: 'deckBundle', x: 2560, y: 200, config: {} },
    { id: 'n_export', kind: 'agent', key: 'deckExport', x: 2840, y: 200, config: {} },
    { id: 'n_or', kind: 'or', x: 1580, y: 430, config: { arity: 6 } },
    { id: 'n_end', kind: 'end', x: 3120, y: 200, config: {} },
  ],
  wires: [
    { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_clarify', port: 'task' } },
    { id: 'w2', from: { node: 'n_task', port: 'task' }, to: { node: 'n_narr', port: 'task' } },
    { id: 'w3', from: { node: 'n_clarify', port: 'answers' }, to: { node: 'n_narr', port: 'answers' } },
    { id: 'w4', from: { node: 'n_narr', port: 'spine' }, to: { node: 'n_system', port: 'spine' } },
    { id: 'w5', from: { node: 'n_narr', port: 'spine' }, to: { node: 'n_build', port: 'spine' } },
    { id: 'w6', from: { node: 'n_system', port: 'system' }, to: { node: 'n_build', port: 'system' } },
    { id: 'w7', from: { node: 'n_system', port: 'system' }, to: { node: 'n_review', port: 'system' } },
    { id: 'w8', from: { node: 'n_build', port: 'built' }, to: { node: 'n_audit', port: 'built' } },
    { id: 'w9', from: { node: 'n_audit', port: 'pass' }, to: { node: 'n_review', port: 'await' } },
    { id: 'w12', from: { node: 'n_audit', port: 'findings' }, to: { node: 'n_or', port: 'in1' }, config: { maxCycles: 3 } },
    { id: 'w14', from: { node: 'n_review', port: 'review' }, to: { node: 'n_or', port: 'in2' }, config: { maxCycles: 3 } },
    { id: 'w15', from: { node: 'n_or', port: 'out' }, to: { node: 'n_build', port: 'fixes' } },
    { id: 'w17', from: { node: 'n_build', port: 'built' }, to: { node: 'n_export', port: 'built' } },
    { id: 'w18', from: { node: 'n_task', port: 'task' }, to: { node: 'n_export', port: 'task' } },
    { id: 'w19', from: { node: 'n_export', port: 'findings' }, to: { node: 'n_or', port: 'in3' }, config: { maxCycles: 2 } },
    { id: 'w20', from: { node: 'n_export', port: 'pass' }, to: { node: 'n_end', port: 'result' } },
    { id: 'w21', from: { node: 'n_task', port: 'task' }, to: { node: 'n_review', port: 'task' } },
    { id: 'w22', from: { node: 'n_audio', port: 'pass' }, to: { node: 'n_bundle', port: 'await' } },
    { id: 'w23', from: { node: 'n_build', port: 'built' }, to: { node: 'n_bundle', port: 'built' } },
    { id: 'w24', from: { node: 'n_bundle', port: 'pass' }, to: { node: 'n_export', port: 'await' } },
    { id: 'w25', from: { node: 'n_bundle', port: 'findings' }, to: { node: 'n_or', port: 'in4' }, config: { maxCycles: 2 } },
    { id: 'w26', from: { node: 'n_task', port: 'task' }, to: { node: 'n_outputs', port: 'task' } },
    { id: 'w27', from: { node: 'n_review', port: 'pass' }, to: { node: 'n_pdf', port: 'await' } },
    { id: 'w28', from: { node: 'n_build', port: 'built' }, to: { node: 'n_pdf', port: 'built' } },
    { id: 'w30', from: { node: 'n_pdf', port: 'pass' }, to: { node: 'n_audio', port: 'await' } },
    { id: 'w31', from: { node: 'n_build', port: 'built' }, to: { node: 'n_audio', port: 'built' } },
    { id: 'w37', from: { node: 'n_outputs', port: 'answers' }, to: { node: 'n_build', port: 'answers' } },
    { id: 'w35', from: { node: 'n_pdf', port: 'findings' }, to: { node: 'n_or', port: 'in5' }, config: { maxCycles: 2 } },
    { id: 'w36', from: { node: 'n_audio', port: 'findings' }, to: { node: 'n_or', port: 'in6' }, config: { maxCycles: 2 } },
  ],
});

// Why: A config-only change keeps this fingerprint, so existing installs never get it.
export function presentationGraphFingerprint(graph) {
  const nodes = [...(graph?.nodes || []).map((n) => n && n.id).filter(Boolean)].sort().join(',');
  const wires = [...(graph?.wires || []).map((w) => w && w.id).filter(Boolean)].sort().join(',');
  return `${nodes}|${wires}`;
}

export const PRESENTATION_SHIPPED_FINGERPRINTS = Object.freeze([
  'n_audit,n_build,n_clarify,n_end,n_narr,n_or,n_review,n_system,n_task'
    + '|w1,w12,w14,w15,w16,w2,w3,w4,w5,w6,w7,w8,w9',
  'n_audit,n_build,n_clarify,n_end,n_export,n_narr,n_or,n_review,n_system,n_task'
    + '|w1,w12,w14,w15,w16,w17,w18,w19,w2,w20,w21,w3,w4,w5,w6,w7,w8,w9',
  'n_audit,n_build,n_bundle,n_clarify,n_end,n_export,n_narr,n_or,n_review,n_system,n_task|w1,w12,w14,w15,w17,w18,w19,w2,w20,w21,w22,w23,w24,w25,w3,w4,w5,w6,w7,w8,w9',
]);
