export const CAPABILITY_KEYS = Object.freeze([
  'resume', 'systemPromptFlag', 'allowedTools', 'effort', 'cost', 'subagents',
  'hookTelemetry', 'streamEvents', 'skills',
  'mcpTools', 'permissionRules', 'subagentSystemPrompt', 'turnBudget',
]);

export const MCP_NAME_RULE = 'only letters, digits, _ and -, at most 64 characters';
import { hasMcpRef } from './mcp-wrappers.mjs';

const MCP_REASON_ORDER = ['remote', 'reference', 'name', 'incomplete'];
const mcpReasonText = (reason, engine) => (reason === 'remote' ? `remote, and ${engine} attaches stdio servers only`
  : reason === 'reference' ? `remote with a stored secret or variable in its URL or headers, which ${engine} would have to write into the project`
  : reason === 'name' ? `a name ${engine} cannot use (${MCP_NAME_RULE})` : 'no command and no url');

export function mcpProblems(servers, { remote, nameRe = null, refuseRemoteRefs = false }) {
  const out = [];
  for (const [name, srv] of Object.entries(servers && typeof servers === 'object' ? servers : {})) {
    const stdio = typeof srv?.command === 'string';
    const reason = !stdio && typeof srv?.url !== 'string' ? 'incomplete'
      : !stdio && (remote === 'refuse' || (remote === 'refuse-sse' && srv.type === 'sse')) ? 'remote'
        : refuseRemoteRefs && !stdio && [srv.url, ...Object.values(srv.headers && typeof srv.headers === 'object' ? srv.headers : {})].some(hasMcpRef) ? 'reference'
          : nameRe && !nameRe.test(name) ? 'name' : null;
    if (reason) out.push({ name, reason });
  }
  return out;
}

export function describeUnattachableMcp(engine, problems) {
  const by = new Map();
  for (const p of Array.isArray(problems) ? problems : []) by.set(p.reason, [...(by.get(p.reason) || []), p.name]);
  return [...by.keys()].sort((a, b) => MCP_REASON_ORDER.indexOf(a) - MCP_REASON_ORDER.indexOf(b))
    .map((r) => `${mcpReasonText(r, engine)}: ${by.get(r).join(', ')}`).join('; ');
}

export const CAPABILITY_FALLBACKS = Object.freeze({
  resume: 'interrupted nodes re-run fresh; stored session ids are ignored',
  systemPromptFlag: 'the system prompt is folded into the user prompt behind a delimiter',
  allowedTools: 'the per-role tool restriction is dropped; the engine runs its own tool set',
  effort: 'the per-role effort hint is dropped',
  cost: 'cost cells stay blank and totals stay 0 (cost unknown, not free)',
  subagents: 'no sub-agent tool is granted; research fan-out runs serially',
  hookTelemetry: 'no per-sub-agent hook telemetry',
  streamEvents: 'no incremental output; progress shows when the node ends',
  skills: 'no Skill tool over .claude/skills; skills are not injected',
  mcpTools: 'no MCP servers are attached (a node that needs MCP tools is refused)',
  permissionRules: 'guardrail allow/deny rules and the host-guard hook cannot be enforced (the host-guard preamble still is)',
  subagentSystemPrompt: 'the lines of the memory reach the main agent only; sub-agents get none',
  turnBudget: "no harness-native turn or spend cap; worca's own caps still apply",
});
