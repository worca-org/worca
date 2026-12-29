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

export const PATCHABLE_CARD_TYPES = new Set([
  ...PROPOSAL_CARD_TYPES,
  'receipt', 'run-stop', 'pull-request', 'changes', 'sequence-stop', 'scope-switch', 'command', 'question', 'run-question',
  'workflow', 'canvas-edit', 'workflow-build', 'agent-draft', 'script-draft',
  'design-round', 'design-questions', 'design-sound', 'design-gate', 'memory',
]);
