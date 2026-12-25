// src/core/ask/proposal-kinds.mjs — the settings cards the chat can propose, one row per validator.
//
// A card starts as a tool call. The MCP child validates it so the model can correct itself; the parent validates the same
// input again and only then mints the card. events.mjs hands the tool's result to the turn under the row's `hook`, and
// turn.mjs builds the card from the row: a new kind takes no copy of that path.
//
// A new kind is its name (PROPOSAL_CARD_TYPES in src/shared/chat-card-types.mjs), its row here, and one row on each side:
//   the server  ui/server/card-kinds.mjs: whether a chat app may answer it, the words the chat reads then, and what Apply does
//   the page    ui/public/chat/change-cards.mjs: its words, its rows and its buttons
// Everything that lists the kinds reads the name or a row. Tests go over this table and fail for a kind that lacks one of them.
// Beside the rows it brings what it is made of: its tool (tools.mjs, tool-deps.mjs, the line the chat shows while it runs in
// events.mjs labelForTool, and run-events.mjs for a turn a run's end starts) and its validator (turn.mjs's deps).
//
//   type         the card's type
//   tools        the chat tools (without their server prefix) that propose it; with more than one, the hook gets the name
//   hook         the turn reducer's callback for their results
//   label        what a refusal reads in the chat, before the reason
//   validateKey  the turn's validator in its deps; null for the script card, which has no validator: the child answers
//                "pending" and the card shows the program itself
//
// The proxy has two rows: the settings and the switch that turns the feature on are checked by two validators.
//
// Nothing but the names is imported: the browser-facing reducer and the store read this file, and neither may load a
// validator. That is why the words and the steps, which stand on the kinds' own modules, are a table of the server's.
import { PROPOSAL_CARD_TYPES } from '../../shared/chat-card-types.mjs';

const kind = (type, tools, hook, label, validateKey) => Object.freeze({ type, tools: Object.freeze(tools), hook, label, validateKey });

export const PROPOSAL_KINDS = Object.freeze([
  kind('metrics', ['propose_metrics_change'], 'onMetricsProposal', 'Metrics change rejected: ', 'validateMetricsChange'),
  kind('policy', ['propose_policy_change'], 'onPolicyProposal', 'Policy change rejected: ', 'validatePolicyChange'),
  kind('away', ['propose_away_mode_change'], 'onAwayProposal', 'Away mode change rejected: ', 'validateAwayChange'),
  kind('schedule', ['propose_schedule_change'], 'onScheduleProposal', 'Schedule change rejected: ', 'validateScheduleChange'),
  kind('model', ['propose_model_change'], 'onModelProposal', 'Model change rejected: ', 'validateModelChange'),
  kind('web', ['propose_web_access'], 'onWebProposal', 'Web access request rejected: ', 'validateWebProposal'),
  kind('clone', ['propose_clone_project'], 'onCloneProposal', 'Clone rejected: ', 'validateCloneProposal'),
  kind('project', ['propose_project_change'], 'onProjectProposal', 'Project change rejected: ', 'validateProjectProposal'),
  kind('workspace', ['propose_workspace_change'], 'onWorkspaceProposal', 'Workspace change rejected: ', 'validateWorkspaceChange'),
  kind('actions', ['propose_actions_change'], 'onActionsProposal', 'Actions change rejected: ', 'validateActionsChange'),
  kind('mcp', ['propose_mcp_change'], 'onMcpProposal', 'MCP server change rejected: ', 'validateMcpChange'),
  kind('proxy', ['propose_network_proxy_change'], 'onProxyProposal', 'Proxy change rejected: ', 'validateProxyChange'),
  kind('proxy', ['propose_corporate_proxy_on'], 'onProxyFlagProposal', 'Proxy change rejected: ', 'validateProxyFlagOn'),
  kind('environment', ['propose_environment_spec_change', 'propose_environment_build'], 'onEnvProposal', 'Environment change rejected: ', 'validateEnvProposal'),
  kind('script-approval', ['save_script', 'test_script'], 'onScriptApproval', 'Script card not shown: ', null),
]);

/** The card types whose stored `card` a later patch may add to (store.mjs updateCardBlock): an outcome, an answer, a
 *  saved id. Every settings card, and the others one by one: a list of its own, not the types the header names
 *  (CARD_TYPES), as `ship`, `route` and `req-change` are never patched, while `workflow`, `command`, `question` and
 *  `design-gate` are. A run card is not here, because its `card` never changes; a `progress` card takes a patch only when
 *  it follows a pull request fix run, which the store checks. */
export const PATCHABLE_CARD_TYPES = new Set([
  ...PROPOSAL_CARD_TYPES,
  'receipt', 'run-stop', 'pull-request', 'changes', 'sequence-stop', 'scope-switch', 'command', 'question', 'run-question',
  'workflow', 'canvas-edit', 'workflow-build', 'agent-draft', 'script-draft',
  'design-round', 'design-questions', 'design-sound', 'design-gate',
]);
