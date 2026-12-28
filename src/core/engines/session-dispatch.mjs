export const SESSION_HOST_CODES = Object.freeze(['SESSION_HOST_NO_DISPATCH', 'SESSION_HOST_MULTI_DISPATCH', 'SESSION_HOST_STRAY_TOOL',
  'SESSION_HOST_VANISHED', 'SESSION_HOST_CAP', 'SESSION_HOST_BUDGET']);

export class SessionHostError extends Error {
  constructor(code, message, detail = {}) {
    super(message);
    this.name = 'SessionHostError';
    this.code = code;
    this.detail = detail;
    this.errorClass = 'session_host';
  }
}

export const isSessionHostError = (e) => e instanceof SessionHostError;

export const HOST_MAX_TURNS = 4;
export const HOST_TOOLS_MODE = 'union';
export const DROP_DEFINITION_FIELDS = [];
export const CHILD_INHERITS_PARENT = Object.freeze({ model: true, effort: true });
export const MEMBER_BASE_TOOLS = Object.freeze(['TodoWrite']);
export const BRIEF_DIVIDER = '\n\n<!-- worca: step brief -->\n\n';
export const CHILD_PROMPT = 'Begin your step.';

export const HOST_CONTRACT = [
  'You are the main agent of a worca session. You never do the work yourself.',
  'Each user message names exactly one sub-agent. Call the Agent tool exactly once, in the foreground, with that subagent_type, '
    + 'a short description and the prompt "Begin your step.", and with no other parameter. Never call any other tool. '
    + 'Never run it in the background. Never summarize, check or redo its work, and never answer from earlier turns: when a '
    + 'message says to dispatch, dispatch, even if an earlier attempt exists. When the sub-agent returns, reply with the '
    + 'single word DONE and call nothing else.',
].join('\n');

const HOST_DISPATCH_TOOLS = Object.freeze(['Agent', 'Task']);
const RUN_LEVEL_FIELDS = Object.freeze(['cwd', 'mcpConfigPath', 'mcpServerGrants', 'mcpjsonProjectDir', 'noGit', 'workspaceWriteTargets',
  'permissionMode', 'addDirs', 'writableDirs', 'modelEnv', 'redactValues', 'disallowedTools', 'appendSubagentSystemPrompt', 'pluginDirs',
  'memoryLoadLog', 'permissionRules', 'envScrub', 'envAllowlist', 'readGuard', 'asAgent', 'bin', 'engine', 'mock',
  'pluginsOff', 'runLoadsUserSettings', 'tryGuard',
  'noCheckoutSettings',
  'thinkingDisplay',
  'subagentPromptFile']);
const TRY_HOST_FIELDS = Object.freeze(['settingSources', 'strictMcpConfig', 'extraSettings', 'noSettingSources', 'disableSlashCommands']);
const KEEP_DEFINITION_FIELDS = new Set(['description', 'prompt', 'tools']);
const uniq = (...lists) => [...new Set(lists.flat().filter((t) => typeof t === 'string' && t))];

export const agentTypeFor = (executionId, attempt) => `worca-${String(executionId).replace(/[^A-Za-z0-9_-]+/g, '-')}-a${attempt}`;
export const dispatchIdFor = (executionId, attempt) => `d:${executionId}:a${attempt}`;
export const turnIdFor = (sid, n) => `t:${sid}:${n}`;
export const dispatchMessage = ({ agentType, label }) =>
  `Dispatch sub-agent ${agentType} (${label}) now: call the Agent tool once, in the foreground, with subagent_type "${agentType}", `
  + `a short description, the prompt "${CHILD_PROMPT}" and no other parameter. Dispatch again even if an earlier attempt exists. Then reply DONE.`;

export function memberDefinition(opts, { executionId, attempt, label }, { dropFields = DROP_DEFINITION_FIELDS, baseTools = MEMBER_BASE_TOOLS } = {}) {
  const o = opts || {};
  const agentType = agentTypeFor(executionId, attempt);
  const def = {
    description: `${label} (worca step)`,
    prompt: `${o.systemPrompt || ''}${BRIEF_DIVIDER}${o.prompt || ''}`,
    tools: uniq(o.allowedTools || [], o.mcpServerGrants || [], baseTools || []),
    ...(o.model ? { model: o.model } : {}),
    ...(o.effort ? { effort: o.effort } : {}),
  };
  for (const f of dropFields || []) if (!KEEP_DEFINITION_FIELDS.has(f)) delete def[f];
  return { agentType, definitions: { ...(o.agents || {}), [agentType]: def } };
}

export function hostFlagsFor({ settings, firstMemberModel, member, inherits = CHILD_INHERITS_PARENT } = {}) {
  const s = settings || {};
  const m = member || {};
  const model = s.hostModel ? s.hostModel : (!m.model && inherits.model ? undefined : (firstMemberModel || undefined));
  const effort = s.hostEffort ? s.hostEffort : (!m.effort && inherits.effort ? undefined : 'low');
  return { model, effort };
}

export const SHARED_SESSION_PREAMBLE = 'You are working through a worca pipeline in one conversation. Each user message gives you your role for that step and its task. Follow the latest role only.';
export const SHARED_ROLE_HEADING = '## Your role for this step\n\n';

export function sharedTurnOpts(memberOpts, { hostSessionId } = {}) {
  const m = memberOpts || {};
  return { ...m, systemPrompt: SHARED_SESSION_PREAMBLE, prompt: `${SHARED_ROLE_HEADING}${m.systemPrompt || ''}\n\n${m.prompt || ''}`,
    resumeSessionId: hostSessionId || undefined, shared: true };
}

export function hostSpawnOpts(memberOpts, { hostSessionId, hostModel, hostEffort, definitions, maxBudgetUsd, hostToolsMode = HOST_TOOLS_MODE,
  mainThreadGuard = null, dispatchText } = {}) {
  const m = memberOpts || {};
  const out = {};
  for (const k of RUN_LEVEL_FIELDS) if (m[k] !== undefined) out[k] = m[k];
  if (m.pluginsOff === true || m.tryGuard || m.noCheckoutSettings === true) for (const k of TRY_HOST_FIELDS) if (m[k] !== undefined) out[k] = m[k];
  const agentOnly = hostToolsMode === 'agent-only';
  if (agentOnly) delete out.mcpServerGrants;
  return Object.assign(out, {
    systemPrompt: HOST_CONTRACT,
    prompt: dispatchText,
    resumeSessionId: hostSessionId || undefined,
    model: hostModel || undefined,
    effort: hostEffort || undefined,
    allowedTools: agentOnly ? [...HOST_DISPATCH_TOOLS] : uniq(HOST_DISPATCH_TOOLS, m.allowedTools || []),
    ...(agentOnly ? { tools: [...HOST_DISPATCH_TOOLS] } : {}),
    spawnEnv: { ...(m.spawnEnv || {}), CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' },
    agents: definitions,
    agentsViaFile: true,
    forwardSubagentText: true,
    maxTurns: HOST_MAX_TURNS,
    ...(typeof maxBudgetUsd === 'number' && Number.isFinite(maxBudgetUsd) && maxBudgetUsd > 0 ? { maxBudgetUsd } : {}),
    ...(mainThreadGuard ? { mainThreadGuard } : {}),
  });
}
