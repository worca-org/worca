export const PROPOSAL_CARD_TYPES = new Set([
  'metrics', 'policy', 'schedule', 'clone', 'web', 'workspace', 'actions', 'mcp', 'away', 'proxy', 'environment',
  'project', 'model', 'script-approval',
]);

export const CARD_TYPES = new Set([
  ...PROPOSAL_CARD_TYPES,
  'canvas-edit', 'workflow-build', 'agent-draft', 'script-draft',
  'receipt', 'run-stop', 'pull-request', 'ship', 'changes', 'route', 'req-change', 'sequence-stop',
  'scope-switch', 'design-round', 'design-questions', 'design-sound', 'run-question', 'memory',
]);
