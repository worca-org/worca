// src/core/graph/agent-lockdown.mjs
// Agents that run LOCKED DOWN: an exact built-in tool set, no MCP server, no set plugin, no extra directory, only the
// project's settings, and deny rules every engine is handed as permission rules.
//   prerequisites: names the run's secrets. No shell (`printenv`), no web, and no Read of secret files.
//   promoBrand:    reads a fetched brand guide or reference (untrusted text) and writes brand.md, which later steps with a
//                  shell follow. No shell, no web and no Read of secret files, so what the guide says can neither run
//                  anything nor copy a secret into brand.md for a later step to carry out.
// Writes go only to the step's own files, and promoBrand reads only inside the pipeline dir: allow-lists the Claude Code
// PreToolUse guards enforce (design/write-guard.mjs exact-file mode, file-read-guard.mjs roots mode), because no deny list
// names every place code or instructions are loaded from, or every file that holds a key. The deny rules stay as a second
// layer (Prerequisites, which must read the project and the plugins, has only them on the read side).
// The table is code keyed by agent key, never a meta field: a same-key user sidecar or plugin cannot turn it off.
// The executor applies it at spawn (executor.mjs spawnAgent -> applyLockdown); the engine gates refuse a run whose engine
// or sandbox cannot hold it (run-harness.mjs), never lifted by --allow-unguarded-engine.
import { isAbsolute, join } from 'node:path';
import { GUARDRAIL_PRESETS, guardrailsToPermissionRules, mergePermissionRules } from '../guardrails.mjs';
import { REQUIREMENTS_READ_DENY_RULES } from '../ask/deny-rules.mjs';
import { CLAUDE_AI_TOOLS } from '../phases.mjs';

const SECURE_DENY = guardrailsToPermissionRules(GUARDRAIL_PRESETS.secure)?.deny || [];

/** Requirements' read denies a locked step must NOT carry: Prerequisites reads the plugins' agent definitions, and both
 *  steps read the pipeline dir (under the store) and the run. */
const STAYS_READABLE = new Set(['Read(//**/.worca-cc/store/**)', 'Read(//**/.worca-cc/runs/**)', 'Read(//**/.worca-cc/plugins/**)']);

/** Read denies for secrets: the Secure preset's (which hold the secret floor), the `Read(` rules of the Requirements read
 *  denies (only those: that list also denies Edit and Write outright, which would forbid the steps' own outputs), and what
 *  neither has: the other engines' sign-ins, shell start files and histories, Claude Code's own transcripts and token files. */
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

/** Write denies (an Edit rule covers Write): the Secure preset's (worca's state among them), the code the worca server
 *  loads, the shell's start files and PATH folders, user and project agent settings (hooks run commands), and git. */
export const HOST_WRITE_DENY = Object.freeze([...new Set([
  ...SECURE_DENY.filter((r) => r.startsWith('Edit(')),
  'Edit(//**/.worca-cc/plugins/**)', 'Edit(//**/.worca-cc/scripts/**)', 'Edit(//**/.worca-cc/agents/**)',
  'Edit(//**/.worca-cc/workflows/**)', 'Edit(//**/.worca-cc/policy/**)', 'Edit(//**/.worca-cc/engines/**)',
  'Edit(~/.zshrc)', 'Edit(~/.zshenv)', 'Edit(~/.zprofile)', 'Edit(~/.zlogin)', 'Edit(~/.bashrc)', 'Edit(~/.bash_profile)',
  'Edit(~/.profile)', 'Edit(~/.local/**)', 'Edit(~/bin/**)', 'Edit(~/.config/**)', 'Edit(~/Library/LaunchAgents/**)',
  'Edit(~/.claude/**)', 'Edit(~/.claude.json)', 'Edit(//**/.claude/**)', 'Edit(//**/.git/**)',
])]);

/** Worca's own secret files, relative to its home. The rules above match a home only by its usual folder name `.worca-cc`
 *  (the Docker image's WORCA_HOME is /worca), so these are also written as absolute rules from the real home. */
const WORCA_HOME_SECRETS = Object.freeze([
  'settings.json', 'mcp/**', 'engines/**', 'proxy-login.json', 'ui.json', 'ask/**', 'terminal/**', 'runs/*/mcp.json',
  'plugins/*/data/**', 'worca-cc.db*',
]);

/** No shell, no web, no search tool (a Grep was seen ignoring Read denies on claude 2.1.241, src/core/ask/spawn.mjs),
 *  no skill (a skill's `!` shell runs at load), no claude.ai connector (the belt beside --strict-mcp-config, which may
 *  keep the person's signed-in connectors: phases.mjs CLAUDE_AI_TOOLS), no secret file. */
const LOCKED_DENY = Object.freeze(['Bash', 'WebFetch', 'WebSearch', 'Grep', 'Skill', CLAUDE_AI_TOOLS, ...SECRET_READ_DENY, ...HOST_WRITE_DENY]);
const TOOLS = Object.freeze(['Read', 'Write', 'Glob']);

export const AGENT_LOCKDOWN = Object.freeze({
  prerequisites: Object.freeze({
    tools: TOOLS,
    deny: LOCKED_DENY,
    writes: Object.freeze([]),
    reads: null,   // the project, its memory and the plugins' agent definitions: the deny rules only
    why: "it names the run's secrets",
  }),
  promoBrand: Object.freeze({
    tools: TOOLS,
    deny: LOCKED_DENY,
    // Beside its port file: the copy later steps and the kit read, and the directions it offered (a session started
    // after the answer reads them back).
    writes: Object.freeze(['promo/brand.md', 'promo/brand-offer.json']),
    // Everything it needs is in the pipeline dir (the fetched copies, product.md, the answers, the request).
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

/** The lockdown of an agent key, or null. */
export function lockdownFor(key) {
  return typeof key === 'string' && Object.hasOwn(AGENT_LOCKDOWN, key) ? AGENT_LOCKDOWN[key] : null;
}

const absPipe = (ctx) => (typeof ctx?.pipelineDir === 'string' && isAbsolute(ctx.pipelineDir) ? ctx.pipelineDir : null);
const underPipe = (pipe, rel) => (rel === '.' ? pipe : join(pipe, ...rel.split('/')));

/** The only files a locked-down spawn may write (the write guard's allow-list), absolute: its output ports, its verdict,
 *  this round's questions file, the form-repair file, and the lockdown's own `writes` (pipeline-relative). PURE, and run
 *  per spawn, so it sees the current question round's file. */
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

/** The only folders a locked-down spawn may Read and Glob in (the read guard's allow-list), absolute, or null when its
 *  lockdown has none (the deny rules alone). A pipeline dir that is not absolute throws: never `[]`, which a reader could
 *  take as "no read guard". PURE. */
export function lockdownReadRoots(ctx, lock) {
  if (!Array.isArray(lock?.reads)) return null;
  const pipe = absPipe(ctx);
  if (!pipe) throw new LockdownError('a locked-down step needs an absolute pipeline dir for its read guard');
  return lock.reads.map((rel) => underPipe(pipe, rel));
}

/** The spawn's own denies, as absolute rules (`//` + the path): Write of its working directory (the project checkout later
 *  steps build and run) unless a directory it must write sits inside it, and of the run's writable memory copy; Read and
 *  Write of worca's secret files under its real home (passed in: worcaHome() throws under node:test without WORCA_HOME);
 *  Read of the run root's merged MCP config (it can hold the env keys of the servers `~/.claude.json` lists); and, with
 *  CLAUDE_CONFIG_DIR set (the Docker image), Read of Claude Code's own folder there. A path with glob characters is
 *  skipped. */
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

/** The engine gate's refusal: null on Claude Code; else the first locked agent node (no `kind`, as a resume node, counts;
 *  a same-key script does not) whose own engine, or any of its roles' engines, is `engineName`. `engineOf(nc, roleKey?)`
 *  answers the harness a node (or one of its roles) runs on. A role run spawns with the step's key, so a role review on
 *  another engine is refused here, not mid-run. */
export function lockdownRefusal(nodes, engineName, engineOf) {
  if (!engineName || engineName === 'claude') return null;
  for (const nc of Array.isArray(nodes) ? nodes : []) {
    if (!nc || (nc.kind && nc.kind !== 'agent')) continue;
    const lock = lockdownFor(nc.key);
    if (!lock) continue;
    const roles = nc.roles && typeof nc.roles === 'object' ? Object.keys(nc.roles) : [];
    if (![null, ...roles].some((r) => (r == null ? engineOf(nc) : engineOf(nc, r)) === engineName)) continue;
    return `node "${nc.key}" runs locked down (${lock.why}: only Read, Write and Glob, with no shell, no web, no MCP server and no secret files), which only Claude Code can hold. Run this workflow on Claude Code, or remove that step from a copy of the workflow.`;
  }
  return null;
}

/**
 * The spawn options of a locked-down step: a NEW object (PURE); `opts` itself when the step has no lockdown. Throws
 * LockdownError on a non-Claude engine (absent = Claude), a remote sandbox or a session host: the gates should have
 * refused all three, so this is defence in depth.
 */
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
  // A run that loads the person's own Claude setup (setting sources null) keeps only its sign-in: a bare ['project']
  // would drop it, and the first step would fail. pluginsOff + runLoadsUserSettings is the runner's "carry only the
  // sign-in" path (workflow-tests/try-carry.mjs): no user hooks, plugins or skills.
  const userSetup = opts.settingSources === null || (opts.settingSources === undefined && full.claudeSettingSources === null);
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
    settingSources: ['project'],
    ...(userSetup ? { pluginsOff: true, runLoadsUserSettings: true } : {}),
    disableSlashCommands: true,
    extraSettings: { ...(opts.extraSettings || {}), disableSkillShellExecution: true },
  };
}
