// src/shared/chat-card-types.mjs — the chat card types the assistant reads as one summary line.
//
// The turn's context header lists the chat's cards, and each of these types reads `<type> <id> <state> "<summary>"`.
// The list was kept by hand in the server, the prompt and the chat panel, and the copies drifted: a model change or a
// script approval read as a run with no workflow (`<id> <state> ( on )`). One set now, read by all three.
//
// Not in it, on purpose: a run card (its own line names the workflow and the target), `workflow` and `run-sequence`
// (lines of their own), `command` (a command group, never in the header), and `files` and `design-gate` (no summary).

export const CARD_TYPES = new Set([
  'metrics', 'policy', 'schedule', 'clone', 'web', 'workspace', 'actions', 'mcp', 'away', 'proxy', 'environment',
  // Workflows chat: a composer card's line may add its saved workflow id.
  'canvas-edit', 'workflow-build', 'agent-draft', 'script-draft',
  // Things the chat did, or offers to do, about a run: the summary is built from the card.
  'receipt', 'run-stop', 'pull-request', 'ship', 'changes', 'route', 'req-change', 'sequence-stop',
  'scope-switch', 'project', 'design-round', 'design-questions', 'design-sound', 'run-question',
  'model', 'script-approval',
]);
