import { DEFAULT_WORKFLOW_ID } from '../../shared/workflow-capabilities.mjs';

export const PRESET_PROPOSAL_ERRORS = Object.freeze({
  off: 'presetId cannot be read here — presets are not available to this validator',
  type: 'presetId must be a preset id (rp_…) from list_presets',
  unknown: (id) => `preset ${String(id).slice(0, 40)} not found — list_presets shows the ids`,
  permissive: (name) => `Preset "${name}" uses the Permissive guardrail set, which a proposed run cannot use — pass guardrailsId "normal" or a stricter set`,
  pinned: (name, scope) => `Preset "${name}" is pinned to ${scope.kind} ${scope.ref} — propose it for that ${scope.kind}`,
});

const FILL_KEYS = ['workflowId', 'engine', 'guardrailsId', 'tags', 'sameAsSource', 'sourceBranch', 'sourceBranchByKey', 'pr'];
const CARD_SETUP_KEYS = ['humanInLoop', 'nightMode', 'mcpOptOut', 'syncBeforeStart', 'mock'];
const given = (v) => v !== undefined && v !== null && v !== '';

export function presetProposalInput(preset, inp) {
  const s = preset.setup || {};
  const errors = [];
  const input = { ...inp };
  delete input.presetId;
  const scope = preset.scope || { kind: 'global', ref: null };
  const pk = String(inp.projectKey ?? '').trim();
  const ws = String(inp.workspaceId ?? '').trim();
  if (scope.kind !== 'global' && !pk && !ws) {
    input[scope.kind === 'project' ? 'projectKey' : 'workspaceId'] = scope.ref;
  } else if (scope.kind === 'project' ? pk !== scope.ref : scope.kind === 'workspace' && ws !== scope.ref) {
    errors.push(PRESET_PROPOSAL_ERRORS.pinned(preset.name, scope));
  }
  if (!given(inp.guardrailsId) && (s.guardrailsId || 'permissive') === 'permissive') errors.push(PRESET_PROPOSAL_ERRORS.permissive(preset.name));
  for (const k of FILL_KEYS) if (!given(inp[k]) && s[k] !== undefined) input[k] = structuredClone(s[k]);
  const presetWf = s.workflowId || DEFAULT_WORKFLOW_ID;
  const sameWf = (input.workflowId || DEFAULT_WORKFLOW_ID) === presetWf;
  if (sameWf && !given(inp.nodes) && s.overlay?.nodes) {
    input.nodes = {};
    for (const [id, pick] of Object.entries(s.overlay.nodes)) {
      const n = {};
      for (const k of ['model', 'effort', 'subagentModel']) if (typeof pick?.[k] === 'string' && pick[k]) n[k] = pick[k];
      // Why: A pick without a model would get the whole proposal refused, so it stays off the card.
      if (n.model) input.nodes[id] = n;
    }
  }
  const setup = {};
  for (const k of CARD_SETUP_KEYS) if (s[k] !== undefined) setup[k] = structuredClone(s[k]);
  if (sameWf && s.overlay) setup.overlay = structuredClone(s.overlay);
  return { input, errors, cardPreset: { id: preset.id, name: preset.name, workflowId: presetWf, setup } };
}
