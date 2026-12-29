import { isAbsolute, join } from 'node:path';
import { GUARDRAIL_PRESETS, guardrailsToPermissionRules, mergePermissionRules } from '../guardrails.mjs';
import { REQUIREMENTS_READ_DENY_RULES } from '../ask/deny-rules.mjs';
import { CODEX_FILES_SERVER, writeFilesMcpConfig } from '../engines/codex-files-mcp.mjs';
import { CLAUDE_AI_TOOLS, effectiveAllowedTools, ctxFanOut } from '../phases.mjs';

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
  hindsight: Object.freeze({
    tools: TOOLS,
    deny: LOCKED_DENY,
    writes: Object.freeze([]),
    reads: Object.freeze(['.']),
    readsProject: true,
    othersByRules: true,
    shellOnCodex: false,
    why: 'it reads text that other agents wrote',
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

export const claudeOnlyNodeKey = (nodes) => (nodes || []).find((nc) => lockedAgentNode(nc) && !lockdownFor(nc.key).othersByRules)?.key || null;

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
  const roots = lock.reads.map((rel) => underPipe(pipe, rel));
  if (!lock.readsProject) return roots;
  if (typeof ctx.projectDir !== 'string' || !isAbsolute(ctx.projectDir)) throw new LockdownError('a locked-down step needs an absolute checkout for its read guard');
  return [...roots, ctx.projectDir];
}

export function lockdownSpawnDeny({ cwd, writableDirs = [], addedDirs = [], worcaHome = null, runRoot = null, claudeConfigDir = null } = {}) {
  const abs = (d) => (typeof d === 'string' && d.startsWith('/') && !/[*?[\]{}]/.test(d) ? d.replace(/\/+$/, '') : null);
  const out = [];
  const c = abs(cwd);
  if (c && !(writableDirs || []).some((w) => abs(w) && (abs(w) === c || abs(w).startsWith(`${c}/`)))) out.push(`Edit(/${c}/**)`);
  for (const d of addedDirs || []) { const a = abs(d); if (a) out.push(`Edit(/${a}/**)`); }
  const h = abs(worcaHome);
  if (h) for (const p of WORCA_HOME_SECRETS) out.push(`Read(/${h}/${p})`, `Edit(/${h}/${p})`);
  const r = abs(runRoot);
  if (r) out.push(`Read(/${r}/mcp.json)`);
  const cfg = abs(claudeConfigDir);
  if (cfg) out.push(`Read(/${cfg}/**)`);
  return out;
}

export const OUTPUTS_WRITER_TOOLS = Object.freeze(['Read', 'Write', 'Edit', 'MultiEdit', 'Grep', 'Glob', 'Skill']);

export const writesOutputsNode = (nc) => !!nc && typeof nc === 'object' && (!nc.kind || nc.kind === 'agent')
  && !lockdownFor(nc.key) && nc.meta?.writes === 'outputs';

export const writesOutputsNodeKey = (nodes) => (nodes || []).find(writesOutputsNode)?.key || null;

const toolName = (t) => String(t || '').replace(/\(.*$/s, '').trim();

export function outputsForeignTool({ tools, fanOut } = {}) {
  const allowed = new Set([...OUTPUTS_WRITER_TOOLS, ...(fanOut ? ['Task', 'Agent'] : [])]);
  for (const t of effectiveAllowedTools(OUTPUTS_WRITER_TOOLS, tools, fanOut)) {
    const name = toolName(t);
    if (name.startsWith('mcp__')) continue;
    if (!allowed.has(name)) return name;
  }
  return null;
}

export const writesOutputsToolMessage = (key, tool) => `node "${key}" may write only its own output files, so it may hold only Read, Write, Edit, MultiEdit, Grep, Glob and Skill, but it keeps the tool ${tool}. Remove the tool from the agent.`;

export function writesOutputsToolRefusal(nodes) {
  for (const nc of Array.isArray(nodes) ? nodes : []) {
    if (!writesOutputsNode(nc)) continue;
    const tool = outputsForeignTool({ tools: nc.tools, fanOut: !!nc.fanOut });
    if (tool) return writesOutputsToolMessage(nc.key, tool);
  }
  return null;
}

export function lockdownRefusal(nodes, engineName, engineOf) {
  if (!engineName || engineName === 'claude') return null;
  for (const nc of Array.isArray(nodes) ? nodes : []) {
    if (!nc || (nc.kind && nc.kind !== 'agent')) continue;
    const lock = lockdownFor(nc.key);
    if (lock ? lock.othersByRules : !writesOutputsNode(nc)) continue;
    const writes = !lock;
    const roles = nc.roles && typeof nc.roles === 'object' ? Object.keys(nc.roles) : [];
    if (![null, ...roles].some((r) => (r == null ? engineOf(nc) : engineOf(nc, r)) === engineName)) continue;
    if (writes) return `node "${nc.key}" may write only its own output files, a guard only Claude Code can hold. Run this workflow on Claude Code, or remove that step from a copy of the workflow.`;
    return `node "${nc.key}" runs locked down (${lock.why}: only Read, Write and Glob, with no shell, no web, no MCP server and no secret files), which only Claude Code can hold. Run this workflow on Claude Code, or remove that step from a copy of the workflow.`;
  }
  return null;
}

const CODEX_FILES_HINT = `You have no shell here. Read with the tools read_file and glob of the server ${CODEX_FILES_SERVER}; they take absolute paths. Write your files with apply_patch.`;

const codexKeepsShell = (lock, opts) => opts.engine === 'codex' && (lock.shellOnCodex === true || !!opts.execEnv?.remote);

const codexReadsByServer = (opts, roots, worcaHome) => ({
  mcpConfigPath: writeFilesMcpConfig({ dir: join(worcaHome, 'tmp', 'codex-roles'), roots, name: 'locked-step' }),
  systemPrompt: [opts.systemPrompt, CODEX_FILES_HINT].filter(Boolean).join('\n\n'),
});

export function applyLockdown(opts, full, { worcaHome = null, env = process.env } = {}) {
  const lock = lockdownFor(full?.meta?.key);
  if (!lock) return opts;
  const key = full.meta.key;
  const engine = opts?.engine || 'claude';
  const guarded = engine === 'claude' && !opts?.execEnv?.remote;
  if (engine !== 'claude' && !lock.othersByRules) throw new LockdownError(`the locked-down step "${key}" cannot run on ${engine}`);
  if (opts?.execEnv?.remote && !lock.othersByRules) throw new LockdownError(`the locked-down step "${key}" cannot run inside a remote sandbox`);
  if (full.sessionHost) throw new LockdownError(`the locked-down step "${key}" cannot join a session`);
  const roots = lockdownReadRoots(full, lock);
  const own = lockdownSpawnDeny({
    cwd: opts.cwd, writableDirs: opts.writableDirs, addedDirs: opts.addDirs, worcaHome, runRoot: full.runRoot,
    claudeConfigDir: env?.CLAUDE_CONFIG_DIR || null,
  });
  const checkoutFree = opts.noCheckoutSettings === true;
  const userSetup = guarded && (opts.settingSources === null || (checkoutFree && full.claudeSettingSources === null) || (opts.settingSources === undefined && full.claudeSettingSources === null));
  const keepsShell = codexKeepsShell(lock, opts);
  const deny = keepsShell ? lock.deny.filter((rule) => rule !== 'Bash') : lock.deny;
  return {
    ...opts,
    tools: [...lock.tools],
    disallowedTools: [...new Set([...(opts.disallowedTools || []), ...deny.filter((r) => !r.includes('('))])],
    permissionRules: mergePermissionRules(opts.permissionRules, { deny: [...deny, ...own] }),
    ...(guarded ? { writeGuard: { allowedFiles: lockdownWriteFiles(full, lock), ...(roots != null ? { readRoots: roots } : {}) } } : {}),
    mcpConfigPath: undefined,
    mcpServerGrants: undefined,
    pluginDirs: undefined,
    addDirs: undefined,
    strictMcpConfig: true,
    ...(checkoutFree ? { settingSources: [], noSettingSources: true } : { settingSources: ['project'] }),
    ...(userSetup ? { pluginsOff: true, runLoadsUserSettings: true } : {}),
    disableSlashCommands: true,
    extraSettings: { ...(opts.extraSettings || {}), disableSkillShellExecution: true },
    ...(engine === 'codex' && !keepsShell ? codexReadsByServer(opts, roots, worcaHome) : {}),
  };
}

export function applyOutputsGuard(opts, full) {
  if (lockdownFor(full?.meta?.key) || full?.meta?.writes !== 'outputs') return opts;
  const key = full.meta.key;
  const own = `the step "${key}" writes only its own outputs and`;
  if (opts?.engine && opts.engine !== 'claude') throw new LockdownError(`${own} cannot run on ${opts.engine}`);
  if (opts?.execEnv?.remote) throw new LockdownError(`${own} cannot run inside a remote sandbox`);
  if (full.sessionHost) throw new LockdownError(`${own} cannot join a session`);
  const fanOut = ctxFanOut(full);
  const foreign = outputsForeignTool({ tools: full.node?.tools, fanOut });
  if (foreign) throw new LockdownError(writesOutputsToolMessage(key, foreign));
  const allowedFiles = lockdownWriteFiles(full, null);
  if (!allowedFiles.length) throw new LockdownError(`${own} has no output file to write`);
  const onList = new Set([...OUTPUTS_WRITER_TOOLS, ...(fanOut ? ['Task', 'Agent'] : [])]);
  const keep = (list) => (Array.isArray(list) ? list.filter((t) => onList.has(toolName(t))) : list);
  const sub = ['Read', 'Grep', 'Glob', ...(opts?.readGuard != null ? [] : ['Skill'])];
  return {
    ...opts,
    tools: keep(opts?.tools),
    allowedTools: keep(opts?.allowedTools),
    ...(opts?.agents ? { agents: Object.fromEntries(Object.entries(opts.agents).map(([n, a]) => [n, { ...a, tools: [...sub] }])) } : {}),
    writeGuard: { allowedFiles },
    // Why: A granted MCP server can write anywhere and the write hook does not see it.
    mcpConfigPath: undefined,
    mcpServerGrants: undefined,
    strictMcpConfig: true,
    extraSettings: { ...(opts.extraSettings || {}), disableSkillShellExecution: true },
  };
}
