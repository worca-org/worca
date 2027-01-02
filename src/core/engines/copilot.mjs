import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { probeCli } from './exec-cli.mjs';
import { COPILOT_CLI } from './cli-specs.mjs';
import { join, dirname, resolve } from 'node:path';
import { readRegularTextSync } from '../regular-file.mjs';
import { worcaHome } from '../projects.mjs';
import { hostGuardEnabled, hostGuardSystemPrompt } from '../host-guard.mjs';
import { CAPABILITY_KEYS, describeUnattachableMcp, mcpProblems } from './capabilities.mjs';
import { composeSpawnEnv, cleanRunEnv, carryRunScratch, writableRootsInWorcaHome, storeProjectDirs } from './spawn.mjs';
import { runEngineTurn, readMcpConfig, turnCapOf } from './turn.mjs';
import { classifyEngineError } from '../recoverable-error.mjs';
import { mcpResultText } from './codex.mjs';
import { makeChatDescriptor } from './chat-descriptor.mjs';
import { copilotWireModel, COPILOT_EFFORTS } from '../model-env.mjs';
import { sandboxMcpConfig } from '../exec-env/policy.mjs';

export const copilotDefaultBin = () => process.env.WORCA_COPILOT_BIN || 'copilot';

export const COPILOT_INSTRUCTION_FILES = Object.freeze([
  '.github/copilot-instructions.md', 'AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md', 'GEMINI.md',
]);
export const COPILOT_INSTRUCTION_GLOBS = Object.freeze(['.github/instructions/**/*.instructions.md']);

export const COPILOT_SESSION_PREFIX = 'copilot:';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function copilotSessionOf(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId.startsWith(COPILOT_SESSION_PREFIX)) return null;
  const id = sessionId.slice(COPILOT_SESSION_PREFIX.length);
  return UUID_RE.test(id) ? id : null;
}

const COPILOT_FALSE = new Set(['cost', 'hookTelemetry', 'turnBudget']);
export const copilotCapabilities = Object.freeze(Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, !COPILOT_FALSE.has(k)])));

export const COPILOT_NODE_AGENT = 'worca-node';
export const COPILOT_INVESTIGATOR_AGENT = 'worca-investigator';
const DEFAULT_INVESTIGATOR_PROMPT = 'You are a read-only investigator dispatched by a worca pipeline agent. Investigate exactly what you were asked, in the directories you were given. Never edit, write, commit, branch or spawn sub-agents. Report concrete findings with file paths, then stop.';
const DEFAULT_NODE_PROMPT = 'You are an agent of a worca pipeline. Follow the task you are given.';

// Why: Copilot reads an empty --available-tools as no limit: the model would get every tool.
export const COPILOT_NO_TOOLS = 'worca_no_tools';

export const COPILOT_COMMAND_RULE_REACH = 'they catch the command wherever it sits in a shell line (a chain, a redirect, a substitution), but not one run through `bash -c "…"` or another interpreter';

function shellRule(rule) {
  const m = /^Bash\((.+)\)$/.exec(String(rule).trim());
  if (!m) return null;
  const body = m[1].trim().replace(/(?::\*| \*)$/, '').trim();
  if (!body || /[*?"'`$\\()|;&<>]/.test(body)) return null;
  const words = body.split(/\s+/);
  // Why: Copilot never matches a flag: a rule with one would be reported as held and block nothing.
  if (words.some((w) => w.startsWith('-'))) return null;
  return words.length === 1 ? `shell(${words[0]}:*)` : `shell(${words.join(' ')})`;
}

function mcpRule(rule) {
  const m = /^mcp__([A-Za-z0-9_-]+?)(?:__([A-Za-z0-9_.-]+))?$/.exec(String(rule).trim());
  if (!m) return null;
  return m[2] && m[2] !== '*' ? `${m[1]}(${m[2]})` : m[1];
}

function writeRule(rule) {
  const m = /^(?:Edit|Write|MultiEdit|NotebookEdit)(?:\((.*)\))?$/.exec(String(rule).trim());
  if (!m) return null;
  const path = (m[1] ?? '').trim();
  if (!path) return 'write';
  if (/[*?[\]{}]/.test(path)) return null;
  return `write(${path.replace(/^\.\//, '')})`;
}

export function copilotRulePlan(permissionRules) {
  const out = { deny: [], excluded: [], enforced: [], partial: [], unenforced: [] };
  const deny = Array.isArray(permissionRules?.deny) ? permissionRules.deny : [];
  const add = (list, v) => { if (!list.includes(v)) list.push(v); };
  const denied = new Set(deny.map((r) => String(r).trim()));
  const noFetch = denied.has('Bash') && denied.has('WebSearch');
  for (const raw of deny) {
    const rule = String(raw).trim();
    if (!rule) continue;
    if (rule === 'Bash') { add(out.deny, 'shell'); out.enforced.push(rule); continue; }
    if (rule === 'WebSearch') { add(out.excluded, 'web_search'); out.enforced.push(rule); continue; }
    if (rule === 'WebFetch') { add(out.excluded, 'web_fetch'); (noFetch ? out.enforced : out.unenforced).push(rule); continue; }
    const mcp = mcpRule(rule);
    if (mcp) { add(out.deny, mcp); out.enforced.push(rule); continue; }
    const shell = shellRule(rule);
    if (shell) { add(out.deny, shell); out.partial.push(rule); continue; }
    const write = writeRule(rule);
    if (write) { add(out.deny, write); out.partial.push(rule); continue; }
    out.unenforced.push(rule);
  }
  return out;
}

export function unenforcedRules(permissionRules) { return copilotRulePlan(permissionRules).unenforced; }

export function partialRules(permissionRules) { return copilotRulePlan(permissionRules).partial; }

const SHELL_TOOLS = Object.freeze(['bash', 'read_bash', 'write_bash', 'stop_bash', 'list_bash']);

export function copilotToolPlan(allowedTools) {
  const out = { deny: [], excluded: [] };
  if (!Array.isArray(allowedTools)) return out;
  const has = (...names) => allowedTools.some((t) => names.includes(String(t).replace(/\(.*$/, '')));
  if (!has('Bash')) { out.deny.push('shell'); out.excluded.push(...SHELL_TOOLS); }
  if (!has('Edit', 'Write', 'MultiEdit', 'NotebookEdit')) out.deny.push('write');
  if (!has('Task', 'Agent')) out.excluded.push('task');
  if (!has('WebFetch')) out.excluded.push('web_fetch');
  if (!has('WebSearch')) out.excluded.push('web_search');
  return out;
}

const MCP_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const copilotMcpProblems = (servers) => mcpProblems(servers, { remote: 'allow', nameRe: MCP_NAME_RE });

export function copilotUnattachableMcp(servers) {
  return copilotMcpProblems(servers).map((p) => p.name);
}

export function copilotMcpServers(servers) {
  const out = {};
  for (const [name, srv] of Object.entries(servers && typeof servers === 'object' ? servers : {})) {
    if (!MCP_NAME_RE.test(name) || !srv || typeof srv !== 'object') continue;
    if (typeof srv.command === 'string') {
      out[name] = { type: 'local', command: srv.command, args: Array.isArray(srv.args) ? srv.args.map(String) : [],
        ...(srv.env && typeof srv.env === 'object' ? { env: srv.env } : {}), ...(typeof srv.cwd === 'string' ? { cwd: srv.cwd } : {}), tools: ['*'] };
    } else if (typeof srv.url === 'string') {
      out[name] = { type: srv.type === 'sse' ? 'sse' : 'http', url: srv.url,
        ...(srv.headers && typeof srv.headers === 'object' ? { headers: srv.headers } : {}), tools: ['*'] };
    }
  }
  return out;
}

export function mcpEnvRefNames(servers) {
  const names = new Set();
  const scan = (v) => {
    if (typeof v === 'string') for (const m of v.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) names.add(m[1]);
    else if (Array.isArray(v)) v.forEach(scan);
    else if (v && typeof v === 'object') Object.values(v).forEach(scan);
  };
  scan(servers);
  return [...names];
}

export function userCopilotMcpNames(env = process.env) {
  const home = (env.COPILOT_HOME && env.COPILOT_HOME.trim()) || join(homedir(), '.copilot');
  try {
    const doc = JSON.parse(readFileSync(join(home, 'mcp-config.json'), 'utf8'));
    return Object.keys(doc?.mcpServers && typeof doc.mcpServers === 'object' ? doc.mcpServers : {}).filter((n) => MCP_NAME_RE.test(n));
  } catch { return []; }
}

export function projectCopilotMcpNames(cwd) {
  const names = new Set();
  let dir = cwd ? resolve(cwd) : null;
  while (dir) {
    for (const f of [join(dir, '.mcp.json'), join(dir, '.github', 'mcp.json')]) {
      try {
        const doc = JSON.parse(readRegularTextSync(f, { follow: true }).replace(/^\uFEFF/, ''));
        for (const n of Object.keys(doc?.mcpServers && typeof doc.mcpServers === 'object' ? doc.mcpServers : {})) if (n && !/[\r\n]/.test(n)) names.add(n);
      } catch {}
    }
    if (existsSync(join(dir, '.git'))) break;
    const up = dirname(dir);
    dir = up === dir ? null : up;
  }
  return [...names].sort();
}

export function copilotAgentFile({ name, description, prompt, tools, model }) {
  const lines = ['---', `name: ${JSON.stringify(name)}`, `description: ${JSON.stringify(description)}`];
  if (Array.isArray(tools)) lines.push(`tools: ${JSON.stringify(tools)}`);
  if (typeof model === 'string' && model) lines.push(`model: ${JSON.stringify(model)}`);
  lines.push('---', '', String(prompt ?? '').trim() || DEFAULT_NODE_PROMPT, '');
  return lines.join('\n');
}

export function copilotInvestigatorAgent({ agents, subagentSystemPrompt } = {}) {
  const def = agents && typeof agents === 'object' ? Object.values(agents)[0] : null;
  const prompt = [typeof def?.prompt === 'string' && def.prompt.trim() ? def.prompt.trim() : DEFAULT_INVESTIGATOR_PROMPT,
    typeof subagentSystemPrompt === 'string' ? subagentSystemPrompt.trim() : ''].filter(Boolean).join('\n\n');
  return copilotAgentFile({ name: COPILOT_INVESTIGATOR_AGENT,
    description: typeof def?.description === 'string' && def.description ? def.description : 'Read-only investigator for one area; reports its findings to the agent that dispatched it.',
    prompt, tools: ['view', 'rg', 'glob', ...SHELL_TOOLS] });
}

const TASK_GATE_SOURCE = new URL('./copilot-task-gate.mjs', import.meta.url);

export function copilotTaskGatePlugin({ node = process.execPath } = {}) {
  const q = (s) => JSON.stringify(String(s).replaceAll('\\', '/'));
  const hook = { type: 'command', matcher: 'task',
    bash: `${q(node)} "$COPILOT_HOOK_DIR/task-gate.mjs" ${COPILOT_INVESTIGATOR_AGENT}`,
    powershell: `& ${q(node)} (Join-Path $env:COPILOT_HOOK_DIR 'task-gate.mjs') ${COPILOT_INVESTIGATOR_AGENT}` };
  return {
    'plugin.json': `${JSON.stringify({ name: 'worca-task-gate', version: '1.0.0', description: 'Lets the task tool start only the worca investigator, on the step model.', hooks: 'hooks/hooks.json' }, null, 2)}\n`,
    'hooks/hooks.json': `${JSON.stringify({ version: 1, hooks: { preToolUse: [hook] } }, null, 2)}\n`,
    'hooks/task-gate.mjs': readFileSync(TASK_GATE_SOURCE, 'utf8'),
  };
}

export function buildCopilotArgs({ sessionId, resume = false, model, effort, agent, addDirs, pluginDirs, mcpConfigFile, disableMcp, availableTools, excludedTools, deny, usageFile, readOnly = false, ask = false, allowMcp } = {}) {
  const allow = [...new Set([...(readOnly ? [] : ['shell', 'write']), ...(Array.isArray(allowMcp) ? allowMcp : [])])];
  const args = ['--output-format', 'json', ...allow.map((t) => `--allow-tool=${t}`), ...(readOnly ? [] : ['--allow-all-urls']),
    // Why: Without --disable-builtin-mcps its GitHub server would act with the person's GitHub sign-in.
    '--no-ask-user', '--no-auto-update', '--no-color', '--disable-builtin-mcps'];
  if (readOnly) args.push('--disallow-temp-dir');
  if (ask) args.push('--no-custom-instructions');
  if (sessionId) args.push(resume ? `--resume=${sessionId}` : `--session-id=${sessionId}`);
  if (model) args.push('--model', copilotWireModel(String(model)));
  if (effort && COPILOT_EFFORTS.includes(effort)) args.push('--reasoning-effort', effort);
  if (agent) args.push('--agent', agent);
  for (const d of [...new Set((Array.isArray(addDirs) ? addDirs : []).filter((x) => typeof x === 'string' && x))]) args.push('--add-dir', d);
  for (const d of Array.isArray(pluginDirs) ? pluginDirs : []) args.push('--plugin-dir', d);
  if (mcpConfigFile) args.push('--additional-mcp-config', `@${mcpConfigFile}`);
  for (const n of Array.isArray(disableMcp) ? disableMcp : []) args.push('--disable-mcp-server', n);
  if (Array.isArray(availableTools)) args.push(`--available-tools=${availableTools.length ? availableTools.join(',') : COPILOT_NO_TOOLS}`);
  if (Array.isArray(excludedTools) && excludedTools.length) args.push(`--excluded-tools=${[...new Set(excludedTools)].join(',')}`);
  for (const r of [...new Set(Array.isArray(deny) ? deny : [])]) args.push(`--deny-tool=${r}`);
  if (usageFile) args.push('--usage-output-file', usageFile);
  return args;
}

const ZERO_USAGE = Object.freeze({ input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0 });

export function readCopilotUsage(doc) {
  const metrics = doc && typeof doc === 'object' && doc.modelMetrics && typeof doc.modelMetrics === 'object' ? Object.values(doc.modelMetrics) : null;
  if (!metrics) return null;
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const out = { ...ZERO_USAGE };
  for (const m of metrics) {
    const u = m?.usage || {};
    out.input += n(u.inputTokens); out.cached += n(u.cacheReadTokens); out.cacheWrite += n(u.cacheWriteTokens);
    out.output += n(u.outputTokens); out.reasoning += n(u.reasoningTokens);
  }
  return out;
}

function diffUsage(now, prior) {
  const out = {};
  for (const k of Object.keys(ZERO_USAGE)) out[k] = Math.max(0, (now[k] || 0) - (prior?.[k] || 0));
  return out;
}

function claudeStyleUsage(d) {
  return {
    input_tokens: Math.max(0, d.input - d.cached), cache_read_input_tokens: d.cached,
    cache_creation_input_tokens: d.cacheWrite, output_tokens: d.output,
  };
}

const text = (v) => (typeof v === 'string' ? v : '');

const TOOL_NAMES = Object.freeze({
  bash: 'Bash', read_bash: 'Bash', write_bash: 'Bash', stop_bash: 'Bash', list_bash: 'Bash',
  view: 'Read', rg: 'Grep', grep: 'Grep', glob: 'Glob',
  apply_patch: 'Edit', edit: 'Edit', str_replace: 'Edit', str_replace_editor: 'Edit', create: 'Write', write: 'Write',
  web_fetch: 'WebFetch', web_search: 'WebSearch',
});

function toolCall(d) {
  const name = text(d.toolName);
  const input = d.arguments && typeof d.arguments === 'object' ? d.arguments : {};
  if (d.mcpServerName && d.mcpToolName) return { name: `mcp__${d.mcpServerName}__${d.mcpToolName}`, input, toolUseId: d.toolCallId };
  const mapped = TOOL_NAMES[name];
  if (mapped === 'Read' && typeof input.path === 'string') return { name: mapped, input: { ...input, file_path: input.path }, toolUseId: d.toolCallId };
  if ((mapped === 'Edit' || mapped === 'Write') && typeof input.path === 'string') return { name: mapped, input: { ...input, file_path: input.path }, toolUseId: d.toolCallId };
  return { name: mapped || name, input, toolUseId: d.toolCallId };
}

function resultText(d) {
  if (d.success === false) return text(d.error?.message) || 'tool failed';
  const r = d.result;
  if (typeof r === 'string') return r;
  if (r && typeof r.content === 'string') return r.content;
  if (r && Array.isArray(r.contents)) return mcpResultText({ content: r.contents });
  return r == null ? '' : JSON.stringify(r);
}

export function createCopilotNormalizer({ model = null, sessionId: qualifiedId = null } = {}) {
  const texts = [];
  let initSent = false;
  const agentParent = new Map();
  const subagentCalls = new Set();
  let error = null;
  let errorType = null;
  let sessionId = null;
  let exitCode = null;
  const mcpFailed = new Map();
  const reasoned = new Set();

  const parentOf = (evt) => {
    const d = evt.data || {};
    if (typeof d.parentToolCallId === 'string') return d.parentToolCallId;
    return typeof evt.agentId === 'string' && agentParent.has(evt.agentId) ? agentParent.get(evt.agentId) : null;
  };

  function push(line) {
    let evt = line;
    if (typeof line === 'string') {
      const t = line.trim();
      if (!t.startsWith('{')) return [];
      try { evt = JSON.parse(t); } catch { return []; }
    }
    if (!evt || typeof evt !== 'object') return [];
    const d = evt.data && typeof evt.data === 'object' ? evt.data : {};
    switch (evt.type) {
      case 'session.tools_updated':
        if (initSent || !qualifiedId) return [];
        initSent = true;
        return [{ type: 'session', sessionId: qualifiedId, model: text(d.model) || model || null, init: true }];
      case 'assistant.message': {
        const t = text(d.content);
        const parentId = parentOf(evt);
        const messageId = typeof d.messageId === 'string' ? { messageId: d.messageId } : {};
        const out = [];
        const r = text(d.reasoningText);
        if (r.trim()) { reasoned.add(text(d.apiCallId) || r); out.push({ type: 'thinking', text: r, parentId, ...messageId }); }
        if (!t) return out;
        if (parentId === null) texts.push(t);
        out.push({ type: 'text', text: t, parentId, from: 'assistant', blocks: [t], ...messageId });
        return out;
      }
      case 'assistant.reasoning': {
        const r = text(d.content);
        const key = text(d.apiCallId) || r;
        if (!r.trim() || reasoned.has(key)) return [];
        reasoned.add(key);
        return [{ type: 'thinking', text: r, parentId: parentOf(evt) }];
      }
      case 'tool.execution_start': {
        if (typeof d.toolCallId !== 'string') return [];
        if (d.toolName === 'task') { subagentCalls.add(d.toolCallId); return []; }
        return [{ type: 'tool', parentId: parentOf(evt), calls: [toolCall(d)] }];
      }
      case 'tool.execution_complete': {
        if (typeof d.toolCallId !== 'string' || subagentCalls.has(d.toolCallId)) return [];
        const exit = d.shellExecution && Number.isFinite(d.shellExecution.exitCode) ? d.shellExecution.exitCode : 0;
        const out = resultText(d);
        return [{ type: 'toolResult', parentId: parentOf(evt), meta: null,
          results: [{ toolUseId: d.toolCallId, isError: d.success === false || exit !== 0, text: out, content: out }] }];
      }
      case 'subagent.started': {
        if (typeof d.toolCallId !== 'string') return [];
        if (typeof evt.agentId === 'string') agentParent.set(evt.agentId, d.toolCallId);
        subagentCalls.add(d.toolCallId);
        const label = text(d.agentDescription) || text(d.agentDisplayName) || 'Copilot sub-agent';
        return [{ type: 'subagent', event: 'spawn', toolUseId: d.toolCallId, label, description: label,
          ...(text(d.agentName) ? { subagentType: d.agentName } : {}), ...(text(d.model) ? { model: d.model } : {}) }];
      }
      case 'subagent.completed':
        return typeof d.toolCallId === 'string' ? [{ type: 'subagent', event: 'finish', toolUseId: d.toolCallId,
          ...(Number.isFinite(d.durationMs) ? { durationMs: d.durationMs } : {}), ...(Number.isFinite(d.totalTokens) ? { tokens: d.totalTokens } : {}),
          ...(text(d.model) ? { resolvedModel: d.model } : {}) }] : [];
      case 'subagent.failed':
        return typeof d.toolCallId === 'string' ? [{ type: 'subagent', event: 'error', toolUseId: d.toolCallId,
          ...(text(d.error) ? { errorText: d.error } : {}), ...(Number.isFinite(d.durationMs) ? { durationMs: d.durationMs } : {}) }] : [];
      case 'model.call_failure':
        return [{ type: 'retry', parentId: parentOf(evt), httpStatus: Number.isFinite(d.statusCode) ? d.statusCode : null,
          reason: text(d.failureKind) || 'unknown' }];
      case 'assistant.turn_retry':
        return [{ type: 'retry', parentId: parentOf(evt), httpStatus: null, reason: text(d.reason) || 'unknown' }];
      case 'session.mcp_servers_loaded': {
        const out = [];
        for (const s of Array.isArray(d.servers) ? d.servers : []) {
          if (!s || typeof s.name !== 'string' || s.status !== 'failed' || mcpFailed.has(s.name)) continue;
          mcpFailed.set(s.name, text(s.error) || 'no reason given');
          out.push({ type: 'stderr', stream: 'err', text: `copilot: MCP server ${s.name} failed to start: ${mcpFailed.get(s.name)}` });
        }
        return out;
      }
      case 'session.warning':
        return text(d.message) ? [{ type: 'stderr', stream: 'err', text: `copilot: ${d.message}` }] : [];
      case 'session.error':
        error = text(d.message) || 'copilot reported an error';
        errorType = text(d.errorType) || null;
        return [{ type: 'stderr', stream: 'err', text: `copilot: ${error}` }];
      case 'result':
        if (typeof evt.sessionId === 'string') sessionId = evt.sessionId;
        if (Number.isFinite(evt.exitCode)) exitCode = evt.exitCode;
        return [];
      default:
        return [];
    }
  }

  const finalError = () => error || (exitCode != null && exitCode !== 0 ? `copilot exited with code ${exitCode}` : null);
  return { push, mcpFailure: (name) => mcpFailed.get(name) ?? null,
    finish: () => ({ text: texts.join('\n'), error: finalError(), errorType, sessionId, exitCode, model }) };
}

const ERROR_TYPES = Object.freeze({ authentication: 'auth', authorization: 'auth', quota: 'usage_limit', rate_limit: 'rate_limit' });

export const COPILOT_SIGNED_OUT_HINT = 'run `copilot login`, or set COPILOT_GITHUB_TOKEN in worca\'s environment, and check that your Copilot plan allows the CLI (github.com/settings/copilot)';

const COPILOT_ERRORS = Object.freeze({
  auth: /\b40[13]\b|unauthorized|not (?:logged|signed) in|authentication failed|copilot login|no authentication|invalid (?:api key|token)|not authorized to use copilot/i,
  usageLimit: /premium request|ai credits?|monthly (?:limit|quota)|usage limit|session limits? (?:reached|exhausted)|quota exceeded/i,
});

export function classifyCopilotError(err) {
  if (err && typeof err === 'object' && 'errorClass' in err && err.errorClass !== undefined) return err.errorClass;
  if (err && typeof err === 'object' && typeof err.errorType === 'string' && ERROR_TYPES[err.errorType]) return ERROR_TYPES[err.errorType];
  return classifyEngineError(String((err && err.message) || err || ''), COPILOT_ERRORS);
}

export const COPILOT_RESUME_NOT_FOUND_RE = /no session, task, or name matched/i;
export function copilotResumeNotFound(err) { return COPILOT_RESUME_NOT_FOUND_RE.test(String((err && err.message) || err || '')); }

export async function copilotPreflight({ bin = copilotDefaultBin(), timeoutMs = 15000 } = {}) {
  const r = await probeCli(COPILOT_CLI, bin, ['--version', '--no-auto-update'], { timeout: timeoutMs, env: { ...process.env, COPILOT_AUTO_UPDATE: 'false' } });
  if (r.refusal) return r;
  if (r.code === null) return { warning: `could not check ${bin} (${r.message})` };
  if (r.code) return { warning: `${bin} --version exited with code ${r.code}` };
  return /copilot/i.test(r.stdout) ? {} : { warning: `${bin} --version did not name GitHub Copilot CLI` };
}

const defaultUsageDir = () => join(worcaHome(), 'engines', 'copilot', 'usage');
const usageFileIn = (scratch) => join(scratch, 'usage.json');
const usageFileFor = (dir, session) => join(dir, `${session.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);

function loadUsage(dir, session) {
  try { return { ...ZERO_USAGE, ...JSON.parse(readRegularTextSync(usageFileFor(dir, session))) }; } catch { return null; }
}
function storeUsage(dir, session, usage) {
  try { mkdirSync(dir, { recursive: true }); writeFileSync(usageFileFor(dir, session), JSON.stringify(usage)); } catch {}
}

export const COPILOT_ASK_FLAGS = Object.freeze(['--available-tools', '--disable-builtin-mcps', '--disallow-temp-dir', '--no-custom-instructions', '--additional-mcp-config']);
export const COPILOT_ASK_MIN_VERSION = '1.0.100';
export const COPILOT_ASK_LOCKDOWN = true;
const ASK_MCP_SERVER = 'worca';

export async function copilotAskSupport({ bin = copilotDefaultBin(), timeoutMs = 15000 } = {}) {
  const r = await probeCli(COPILOT_CLI, bin, ['--help'], { timeout: timeoutMs, env: { ...process.env, COPILOT_AUTO_UPDATE: 'false' }, maxBuffer: 4 * 1024 * 1024 });
  if (r.refusal) return { refusal: r.refusal };
  if (r.code === null) return { refusal: `could not ask ${bin} which flags it has (${r.message})` };
  const missing = COPILOT_ASK_FLAGS.filter((f) => !new RegExp(`(^|\\s)${f.replace(/-/g, '\\-')}(\\s|=|$)`, 'm').test(r.stdout));
  return missing.length
    ? { refusal: `this copilot has no ${missing.join(', ')} to lock a chat down; update the GitHub Copilot CLI to ${COPILOT_ASK_MIN_VERSION} or newer` }
    : {};
}

export async function runCopilotProcess({
  cwd = process.cwd(), systemPrompt = '', prompt = '', model, effort, onEvent, signal,
  bin = copilotDefaultBin(), resumeSessionId, addDirs, writableDirs, sandbox, envScrub, envAllowlist, asAgent, usageDir = defaultUsageDir(),
  mcpConfigPath, spawnEnv: runSpawnEnv, redactValues, maxTurns, askLockdown,
  permissionRules, allowedTools, agents, appendSubagentSystemPrompt, scratchBase = join(worcaHome(), 'tmp', 'copilot'), tryGuard = null, execEnv,
} = {}) {
  const ask = !!askLockdown;
  const readOnly = sandbox === 'read-only' || ask;
  const remote = execEnv?.remote ? execEnv : null;
  let sessionId = null; let session = null; let scratch = null; let priorUsage = null;
  let delta = null;
  return runEngineTurn({
    cli: COPILOT_CLI, name: 'copilot', sessionOf: copilotSessionOf, sessionKind: 'a Copilot session', classify: classifyCopilotError,
    namesSession: true,
    prepare: async ({ session: stored, emit, defer }) => {
      session = stored ?? randomUUID();
      sessionId = COPILOT_SESSION_PREFIX + session;
      if (!readOnly) {
        const inHome = writableRootsInWorcaHome({ cwd, roots: [...(addDirs || []), ...(writableDirs || [])] });
        if (inHome.length) throw new Error(`${bin}: refusing to start copilot; it would be able to write ${inHome.join(', ')}, inside Worca's home (${worcaHome()}), where Worca keeps its database, settings and plugins; copilot cannot hold the rules that protect them`);
      }
      if (remote && !model) throw Object.assign(new Error('Copilot in a sandbox needs a model; pick one for this step.'), { errorClass: 'config' });
      if (remote && bin !== 'copilot') emit({ type: 'stderr', stream: 'err', text: `[worca] copilot: ${bin} (this machine's binary) is ignored; the ${remote.label} runs its own pinned copilot` });
      const exe = remote ? 'copilot' : bin;
      const guardOn = hostGuardEnabled() && !remote;
      const sys = guardOn ? [hostGuardSystemPrompt(process.pid), systemPrompt].filter(Boolean).join('\n\n') : String(systemPrompt || '');

      const envOpts = { envScrub: envScrub || readOnly, envAllowlist, prefixes: ['COPILOT_'], hostPid: guardOn ? process.pid : null };
      let mcpServers = null;
      if (mcpConfigPath) {
        let doc = readMcpConfig(mcpConfigPath, bin);
        if (remote) doc = sandboxMcpConfig(doc).config;
        const all = doc && typeof doc.mcpServers === 'object' ? doc.mcpServers : {};
        const skipped = copilotMcpProblems(all);
        if (skipped.length) emit({ type: 'stderr', stream: 'err', text: `[worca] MCP servers not attached on copilot: ${describeUnattachableMcp('copilot', skipped)}` });
        mcpServers = copilotMcpServers(all);
      }
      const refEnv = {};
      if (mcpServers) {
        const from = composeSpawnEnv({ ...envOpts, runEnv: cleanRunEnv(runSpawnEnv) }).env;
        for (const n of mcpEnvRefNames(mcpServers)) if (typeof from[n] === 'string') refEnv[n] = from[n];
      }
      const askEnv = ask ? cleanRunEnv(runSpawnEnv) : null;
      const runEnv = { ...refEnv, ...(askEnv ?? {}) };
      const { env } = composeSpawnEnv({ ...envOpts, ...(Object.keys(runEnv).length ? { runEnv } : {}), ...(tryGuard ? { tryGuard } : {}) });
      carryRunScratch(env, runSpawnEnv);
      env.COPILOT_AUTO_UPDATE = 'false';
      delete env.COPILOT_ALLOW_ALL;
      delete env.COPILOT_ASSISTED_APPROVAL;
      let childEnv = env;
      let route = null;
      if (remote) {
        route = remote.openEngineRoute('copilot', { spawnEnv: { ...env, ...cleanRunEnv(runSpawnEnv) }, model: copilotWireModel(String(model)) });
        defer(() => remote.closeEngineRoute(route.id, emit));
        childEnv = remote.envFor(env, { engine: 'copilot', keep: Object.keys(refEnv), route });
        await remote.ensureCli(exe);
      }

      scratch = join(scratchBase, `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
      defer(() => rmSync(scratch, { recursive: true, force: true }));
      const agentsDir = join(scratch, '.github', 'agents');
      mkdirSync(agentsDir, { recursive: true });
      let mcpConfigFile = null;
      let gateDir = null;
      try {
        writeFileSync(join(agentsDir, `${COPILOT_NODE_AGENT}.agent.md`), copilotAgentFile({ name: COPILOT_NODE_AGENT, description: 'The worca pipeline agent for this call.', prompt: sys }), { mode: 0o600 });
        const fanOut = !readOnly && Array.isArray(allowedTools) && allowedTools.some((t) => t === 'Agent' || t === 'Task');
        if (fanOut) {
          writeFileSync(join(agentsDir, `${COPILOT_INVESTIGATOR_AGENT}.agent.md`), copilotInvestigatorAgent({ agents, subagentSystemPrompt: appendSubagentSystemPrompt }), { mode: 0o600 });
          gateDir = `${scratch}-gate`;
          defer(() => rmSync(gateDir, { recursive: true, force: true }));
          for (const [rel, body] of Object.entries(copilotTaskGatePlugin(remote ? { node: 'node' } : {}))) {
            mkdirSync(dirname(join(gateDir, rel)), { recursive: true });
            writeFileSync(join(gateDir, rel), body, { mode: 0o600 });
          }
        }
        if (mcpServers && Object.keys(mcpServers).length) {
          mcpConfigFile = join(scratch, 'mcp-config.json');
          writeFileSync(mcpConfigFile, `${JSON.stringify({ mcpServers }, null, 2)}\n`, { mode: 0o600 });
        }
      } catch (err) {
        throw new Error(`${bin}: cannot prepare the spawn: ${err.message}`);
      }

      const rules = copilotRulePlan(permissionRules);
      const tools = readOnly ? { deny: [], excluded: [] } : copilotToolPlan(allowedTools);
      const includeDirs = readOnly ? [] : [...new Set([...(addDirs || []), ...(writableDirs || [])].filter((d) => typeof d === 'string' && d))];
      for (const p of storeProjectDirs(includeDirs)) if (!includeDirs.includes(p)) includeDirs.push(p);
      const args = buildCopilotArgs({
        sessionId: session, resume: !!stored, model, effort, agent: COPILOT_NODE_AGENT,
        addDirs: [scratch, ...includeDirs], pluginDirs: gateDir ? [gateDir] : [],
        mcpConfigFile, disableMcp: [...new Set([...(remote ? [] : userCopilotMcpNames(env)), ...projectCopilotMcpNames(cwd)])].filter((n) => !Object.hasOwn(mcpServers || {}, n)),
        availableTools: readOnly ? Object.keys(mcpServers || {}) : undefined,
        excludedTools: [...rules.excluded, ...tools.excluded], deny: [...rules.deny, ...tools.deny], usageFile: usageFileIn(scratch), readOnly, ask,
        allowMcp: Object.keys(mcpServers || {}),
      });
      priorUsage = stored ? loadUsage(usageDir, session) : null;

      return {
        file: exe, cwd, env: childEnv, stdin: String(prompt ?? ''), cap: turnCapOf(maxTurns), execEnv: remote,
        asAgent: remote ? false : asAgent, stagedDir: remote ? [scratch, gateDir].filter(Boolean) : (asAgent ? [{ dir: scratch, writable: true }, ...(gateDir ? [{ dir: gateDir }] : [])] : null),
        ...(route ? { wrapEvents: (on) => remote.meteredEvents(route.id, on) } : {}),
        attempt: () => {
          // Why: Emitted later, a step paused before copilot's first line could not resume its session.
          emit({ type: 'session', sessionId });
          return { args, normalizer: createCopilotNormalizer({ model: model || null, sessionId }) };
        },
      };
    },
    onLine: ({ normalizer }) => {
      const why = ask ? normalizer.mcpFailure(ASK_MCP_SERVER) : null;
      return why ? Object.assign(new Error(`${bin}: worca's tools did not start on Copilot, so this chat cannot answer: ${why}`), { errorClass: null }) : null;
    },
    classifyFinal: (final) => classifyCopilotError({ errorType: final.errorType, message: final.error }),
    afterAttempt: () => remote?.removeUploaded(scratch),
    settle: () => {
      let total = null;
      try { total = readCopilotUsage(JSON.parse(readRegularTextSync(usageFileIn(scratch)))); } catch {}
      if (!total) return;
      storeUsage(usageDir, session, total);
      delta = diffUsage(total, priorUsage);
    },
    finish: ({ text, emit }) => emit({ type: 'result', text, isError: false, sessionId, ...(delta ? { usage: claudeStyleUsage(delta) } : {}) }),
  }, { bin, signal, onEvent, redactValues, resumeSessionId, askLockdown });
}

export const copilotChat = makeChatDescriptor({
  engine: 'copilot',
  lockdown: () => COPILOT_ASK_LOCKDOWN,
  bin: copilotDefaultBin,
  noLockdownMessage: 'Chat on Copilot is unavailable: this copilot cannot be locked down for a chat. Use a Claude chat.',
  askSupport: (o, impl = copilotAskSupport) => impl(o),
  preflight: (_ctx, impl = copilotPreflight) => impl(),
  resumeNotFound: copilotResumeNotFound,
  shellTrippedMessage: 'GitHub Copilot tried to run a shell command although it was given none; worca stopped the turn.',
  titles: true,
  suggestionModel: 'gpt-5-mini',
  signIn: () => ['COPILOT_', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_HOST'],
  prompt: {
    cli: "the GitHub Copilot CLI with Copilot's own sign-in",
    webOff: "Copilot's own web tools stay off.",
    attachments: 'Image and PDF attachments are different: read_attachment returns the image or PDF itself, as a block of its result beside its kind and size, and Copilot hands it to your model right after the result only when the model can view that kind — read one to look at it; when it does not reach you, tell the user this Copilot model cannot view it.',
    composerBinary: 'For an image or PDF, read_attachment returns the image or PDF itself as a block of its result, which Copilot hands on only to a model that can view that kind: read it to look at it; when it does not reach you, say this Copilot model cannot view it.',
  },
});
