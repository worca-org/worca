import { isAbsolute, join } from 'node:path';
import { GUARDRAIL_PRESETS, guardrailsToPermissionRules, mergePermissionRules } from '../guardrails.mjs';
import { REQUIREMENTS_READ_DENY_RULES } from '../ask/deny-rules.mjs';
import { CLAUDE_AI_TOOLS, READ_WRITE_TOOLS, INVESTIGATOR_TOOLS, effectiveAllowedTools } from '../phases.mjs';
import { SHELL_TOOLS } from '../workflow-tests/try-guard.mjs';

const SECURE_DENY = guardrailsToPermissionRules(GUARDRAIL_PRESETS.secure)?.deny || [];

const STAYS_READABLE = new Set(['Read(//**/.worca-cc/store/**)', 'Read(//**/.worca-cc/runs/**)', 'Read(//**/.worca-cc/plugins/**)']);

export const SECRET_READ_DENY = Object.freeze([...new Set([
  ...SECURE_DENY.filter((r) => r.startsWith('Read(')),
  ...REQUIREMENTS_READ_DENY_RULES.filter((r) => r.startsWith('Read(') && !STAYS_READABLE.has(r)),
  'Read(//**/secrets.json)',
  'Read(~/Library/Keychains/**)',
  'Read(~/.claude.json)',
  'Read(~/.codex/**)', 'Read(~/.qwen/**)', 'Read(~/.gemini/**)', 'Read(~/.copilot/**)', 'Read(~/.cursor/**)',
  'Read(~/.config/opencode/**)', 'Read(~/.local/share/opencode/**)', 'Read(~/.config/goose/**)',
  'Read(//**/.worca-cc/engines/**)', 'Read(//**/.worca-cc/ui.json)',
  'Read(//proc/**)',
  'Read(~/.zshrc)', 'Read(~/.zshenv)', 'Read(~/.zprofile)', 'Read(~/.bashrc)', 'Read(~/.bash_profile)', 'Read(~/.profile)',
  'Read(//**/.*_history)', 'Read(~/Library/Application Support/**)',
  'Read(~/.claude/settings*.json)', 'Read(~/.claude/projects/**)', 'Read(~/.claude/history.jsonl)', 'Read(~/.claude/shell-snapshots/**)',
  'Read(~/.terraform.d/**)', 'Read(~/.pypirc)', 'Read(~/.cargo/credentials*)', 'Read(~/.gem/credentials)', 'Read(~/.m2/settings*.xml)',
  'Read(~/.vault-token)',
])]);

export const HOST_WRITE_DENY = Object.freeze([...new Set([
  ...SECURE_DENY.filter((r) => r.startsWith('Edit(')),
  'Edit(//**/.worca-cc/plugins/**)', 'Edit(//**/.worca-cc/scripts/**)', 'Edit(//**/.worca-cc/agents/**)',
  'Edit(//**/.worca-cc/workflows/**)', 'Edit(//**/.worca-cc/policy/**)', 'Edit(//**/.worca-cc/engines/**)',
  'Edit(~/.zshrc)', 'Edit(~/.zshenv)', 'Edit(~/.zprofile)', 'Edit(~/.zlogin)', 'Edit(~/.bashrc)', 'Edit(~/.bash_profile)',
  'Edit(~/.profile)', 'Edit(~/.local/**)', 'Edit(~/bin/**)', 'Edit(~/.config/**)', 'Edit(~/Library/LaunchAgents/**)',
  'Edit(~/.claude/**)', 'Edit(~/.claude.json)', 'Edit(//**/.claude/**)', 'Edit(//**/.git/**)',
])]);

const WORCA_HOME_SECRETS = Object.freeze([
  'settings.json', 'mcp/**', 'engines/**', 'proxy-login.json', 'ui.json', 'ask/**', 'terminal/**', 'runs/*/mcp.json',
  'plugins/*/data/**', 'worca-cc.db*',
]);

const LOCKED_DENY = Object.freeze(['Bash', 'WebFetch', 'WebSearch', 'Grep', 'Skill', CLAUDE_AI_TOOLS, ...SECRET_READ_DENY, ...HOST_WRITE_DENY]);
const TOOLS = Object.freeze(['Read', 'Write', 'Glob']);

export const AGENT_LOCKDOWN = Object.freeze({
  prerequisites: Object.freeze({
    tools: TOOLS,
    deny: LOCKED_DENY,
    writes: Object.freeze([]),
    reads: null,
    why: "it names the run's secrets",
  }),
  promoBrand: Object.freeze({
    tools: TOOLS,
    deny: LOCKED_DENY,
    writes: Object.freeze(['promo/brand.md', 'promo/brand-offer.json']),
    reads: Object.freeze(['.']),
    why: 'it reads a brand guide fetched from outside',
  }),
});

export class LockdownError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LockdownError';
    this.code = 'LOCKDOWN';
  }
}

export function lockdownFor(key) {
  return typeof key === 'string' && Object.hasOwn(AGENT_LOCKDOWN, key) ? AGENT_LOCKDOWN[key] : null;
}

export const lockedAgentNode = (nc) => !!nc && typeof nc === 'object' && (!nc.kind || nc.kind === 'agent') && !!lockdownFor(nc.key);

export const lockedNodeKey = (nodes) => (nodes || []).find(lockedAgentNode)?.key || null;

const absPipe = (ctx) => (typeof ctx?.pipelineDir === 'string' && isAbsolute(ctx.pipelineDir) ? ctx.pipelineDir : null);
const underPipe = (pipe, rel) => (rel === '.' ? pipe : join(pipe, ...rel.split('/')));

export function lockdownWriteFiles(ctx, lock) {
  const pipe = absPipe(ctx);
  const files = [
    ...Object.values(ctx?.outputs || {}).flatMap((o) => [o?.path, o?.mdPath, o?.jsonPath]),
    ctx?.verdict?.path,
    ctx?.questionsFile,
    ctx?.formRepair?.file,
    ...(pipe ? (lock?.writes || []).map((rel) => underPipe(pipe, rel)) : []),
  ];
  return [...new Set(files.filter((f) => typeof f === 'string' && isAbsolute(f)))];
}

export function lockdownReadRoots(ctx, lock) {
  if (!Array.isArray(lock?.reads)) return null;
  const pipe = absPipe(ctx);
  if (!pipe) throw new LockdownError('a locked-down step needs an absolute pipeline dir for its read guard');
  return lock.reads.map((rel) => underPipe(pipe, rel));
}

export function lockdownSpawnDeny({ cwd, writableDirs = [], memoryDirs = [], worcaHome = null, runRoot = null, claudeConfigDir = null } = {}) {
  const abs = (d) => (typeof d === 'string' && d.startsWith('/') && !/[*?[\]{}]/.test(d) ? d.replace(/\/+$/, '') : null);
  const out = [];
  const c = abs(cwd);
  if (c && !(writableDirs || []).some((w) => abs(w) && (abs(w) === c || abs(w).startsWith(`${c}/`)))) out.push(`Edit(/${c}/**)`);
  for (const m of memoryDirs || []) { const a = abs(m); if (a) out.push(`Edit(/${a}/**)`); }
  const h = abs(worcaHome);
  if (h) for (const p of WORCA_HOME_SECRETS) out.push(`Read(/${h}/${p})`, `Edit(/${h}/${p})`);
  const r = abs(runRoot);
  if (r) out.push(`Read(/${r}/mcp.json)`);
  const cfg = abs(claudeConfigDir);
  if (cfg) out.push(`Read(/${cfg}/**)`);
  return out;
}

export const OUTPUTS_WRITER_TOOLS = Object.freeze(READ_WRITE_TOOLS.filter((t) => !SHELL_TOOLS.includes(t)));

export const writesOutputsNode = (nc) => !!nc && typeof nc === 'object' && (!nc.kind || nc.kind === 'agent')
  && !lockdownFor(nc.key) && nc.meta?.writes === 'outputs';

export const writesOutputsNodeKey = (nodes) => (nodes || []).find(writesOutputsNode)?.key || null;

const toolName = (t) => String(t || '').replace(/\(.*$/s, '').trim();

function shellOf(tools, confineReads, deny) {
  if (!Array.isArray(tools)) return 'Bash';
  const names = tools.map((t) => String(t || '').trim());
  if (names.includes('*')) return 'Bash';
  const denied = new Set((deny || []).map((d) => String(d || '').trim()));
  for (const shell of SHELL_TOOLS) {
    if (!names.some((t) => toolName(t) === shell)) continue;
    if (confineReads || denied.has(shell) || denied.has(`${shell}(*)`)) continue;
    return shell;
  }
  return null;
}

export function shellToolOf({ tools, subagentTools = [], confineReads = false, deny = [] } = {}) {
  const own = shellOf(tools, confineReads, deny);
  if (own) return own;
  return shellOf(subagentTools, confineReads, deny);
}

export function writesOutputsShellRefusal(nodes, { confineReads = false, deny = [] } = {}) {
  for (const nc of Array.isArray(nodes) ? nodes : []) {
    if (!writesOutputsNode(nc)) continue;
    const tools = effectiveAllowedTools(OUTPUTS_WRITER_TOOLS, nc.tools, nc.fanOut);
    const own = shellToolOf({ tools, confineReads, deny });
    const sub = own ? null : shellToolOf({ tools: [], subagentTools: nc.fanOut ? INVESTIGATOR_TOOLS : [], confineReads, deny });
    const shell = own || sub;
    if (!shell) continue;
    return `node "${nc.key}" may write only its own output files, but ${own ? 'it keeps' : 'its sub-agents keep'} the tool ${shell}, which can write anywhere. Remove the tool from the agent, or run with the Confined set.`;
  }
  return null;
}

export function lockdownRefusal(nodes, engineName, engineOf) {
  if (!engineName || engineName === 'claude') return null;
  for (const nc of Array.isArray(nodes) ? nodes : []) {
    if (!nc || (nc.kind && nc.kind !== 'agent')) continue;
    const lock = lockdownFor(nc.key);
    const writes = !lock && writesOutputsNode(nc);
    if (!lock && !writes) continue;
    const roles = nc.roles && typeof nc.roles === 'object' ? Object.keys(nc.roles) : [];
    if (![null, ...roles].some((r) => (r == null ? engineOf(nc) : engineOf(nc, r)) === engineName)) continue;
    if (writes) return `node "${nc.key}" may write only its own output files, a guard only Claude Code can hold. Run this workflow on Claude Code, or remove that step from a copy of the workflow.`;
    return `node "${nc.key}" runs locked down (${lock.why}: only Read, Write and Glob, with no shell, no web, no MCP server and no secret files), which only Claude Code can hold. Run this workflow on Claude Code, or remove that step from a copy of the workflow.`;
  }
  return null;
}

export function applyLockdown(opts, full, { worcaHome = null, env = process.env } = {}) {
  const lock = lockdownFor(full?.meta?.key);
  if (!lock) return opts;
  const key = full.meta.key;
  if (opts?.engine && opts.engine !== 'claude') throw new LockdownError(`the locked-down step "${key}" cannot run on ${opts.engine}`);
  if (opts?.execEnv?.remote) throw new LockdownError(`the locked-down step "${key}" cannot run inside a remote sandbox`);
  if (full.sessionHost) throw new LockdownError(`the locked-down step "${key}" cannot join a session`);
  const roots = lockdownReadRoots(full, lock);
  const own = lockdownSpawnDeny({
    cwd: opts.cwd, writableDirs: opts.writableDirs, memoryDirs: opts.addDirs, worcaHome, runRoot: full.runRoot,
    claudeConfigDir: env?.CLAUDE_CONFIG_DIR || null,
  });
  const checkoutFree = opts.noCheckoutSettings === true;
  const userSetup = opts.settingSources === null || (checkoutFree && full.claudeSettingSources === null) || (opts.settingSources === undefined && full.claudeSettingSources === null);
  return {
    ...opts,
    tools: [...lock.tools],
    disallowedTools: [...new Set([...(opts.disallowedTools || []), ...lock.deny.filter((r) => !r.includes('('))])],
    permissionRules: mergePermissionRules(opts.permissionRules, { deny: [...lock.deny, ...own] }),
    writeGuard: { allowedFiles: lockdownWriteFiles(full, lock), ...(roots != null ? { readRoots: roots } : {}) },
    mcpConfigPath: undefined,
    mcpServerGrants: undefined,
    pluginDirs: undefined,
    addDirs: undefined,
    strictMcpConfig: true,
    // Why: The project source would bring back the checkout's own settings.
    ...(checkoutFree ? { settingSources: [], noSettingSources: true } : { settingSources: ['project'] }),
    ...(userSetup ? { pluginsOff: true, runLoadsUserSettings: true } : {}),
    disableSlashCommands: true,
    extraSettings: { ...(opts.extraSettings || {}), disableSkillShellExecution: true },
  };
}

export function applyOutputsGuard(opts, full) {
  if (lockdownFor(full?.meta?.key) || full?.meta?.writes !== 'outputs') return opts;
  const key = full.meta.key;
  const own = `the step "${key}" writes only its own outputs and`;
  if (opts?.engine && opts.engine !== 'claude') throw new LockdownError(`${own} cannot run on ${opts.engine}`);
  if (opts?.execEnv?.remote) throw new LockdownError(`${own} cannot run inside a remote sandbox`);
  if (full.sessionHost) throw new LockdownError(`${own} cannot join a session`);
  const shell = shellToolOf({
    tools: opts?.allowedTools,
    subagentTools: Object.values(opts?.agents || {}).flatMap((a) => (Array.isArray(a?.tools) ? a.tools : ['*'])),
    confineReads: opts?.readGuard != null,
    deny: [...(opts?.disallowedTools || []), ...(opts?.permissionRules?.deny || [])],
  });
  if (shell) throw new LockdownError(`${own} keeps the tool ${shell}, which can write anywhere`);
  const allowedFiles = lockdownWriteFiles(full, null);
  if (!allowedFiles.length) throw new LockdownError(`${own} has no output file to write`);
  return {
    ...opts,
    writeGuard: { allowedFiles },
    // Why: A granted MCP server can write anywhere and the write hook does not see it.
    mcpConfigPath: undefined,
    mcpServerGrants: undefined,
    strictMcpConfig: true,
    extraSettings: { ...(opts.extraSettings || {}), disableSkillShellExecution: true },
  };
}
