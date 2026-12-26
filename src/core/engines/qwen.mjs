import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { readRegularTextSync } from '../regular-file.mjs';
import { worcaHome } from '../projects.mjs';
import { hostGuardEnabled, hostGuardSystemPrompt } from '../host-guard.mjs';
import { classifyEngineError } from '../recoverable-error.mjs';
import { QWEN_CLI } from './cli-specs.mjs';
import { probeCli } from './exec-cli.mjs';
import { CAPABILITY_KEYS } from './capabilities.mjs';
import { createClaudeNormalizer } from './claude-events.mjs';
import { composeSpawnEnv, cleanRunEnv, writableRootsInWorcaHome, storeProjectDirs } from './spawn.mjs';
import { runEngineTurn, storedSessionOf, readMcpServers, foldSystemPrompt, commandRuleBody, turnCapOf } from './turn.mjs';
import { makeChatDescriptor } from './chat-descriptor.mjs';
import { QWEN_EFFORTS } from '../model-env.mjs';
import { chatSelfTest, SELF_TEST_MODEL } from './chat-selftest.mjs';

const str = (v) => (typeof v === 'string' ? v : '');
const isPlain = (v) => v && typeof v === 'object' && !Array.isArray(v);

export const qwenDefaultBin = () => process.env.WORCA_QWEN_BIN || 'qwen';
export const QWEN_SESSION_PREFIX = 'qwen:';
export const QWEN_INSTRUCTION_FILES = Object.freeze(['QWEN.md', 'AGENTS.md']);

const QWEN_FALSE = new Set(['allowedTools', 'cost', 'subagents', 'hookTelemetry', 'skills', 'subagentSystemPrompt', 'turnBudget']);
export { QWEN_EFFORTS };
const QWEN_EFFORT_SET = new Set(QWEN_EFFORTS);
export const qwenCapabilities = Object.freeze(Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, !QWEN_FALSE.has(k)])));

export const QWEN_BUILTIN_TOOLS = Object.freeze([
  'exec', 'edit', 'write_file', 'read_file', 'zoom_image', 'grep_search', 'glob', 'run_shell_command', 'todo_write',
  'save_memory', 'manage_memory', 'search_memory', 'agent', 'skill', 'exit_plan_mode', 'enter_plan_mode', 'web_fetch',
  'web_search', 'image_gen', 'list_directory', 'lsp', 'ask_user_question', 'cron_create', 'cron_list', 'cron_delete',
  'loop_wakeup', 'create_sub_session', 'list_agents', 'task_stop', 'task_create', 'task_update', 'task_list',
  'team_create', 'team_delete', 'team_plan_approval', 'request_shutdown', 'send_message', 'structured_output', 'monitor',
  'notebook_edit', 'tool_call', 'tool_search', 'read_mcp_resource', 'advisor', 'enter_worktree', 'exit_worktree',
  'workflow', 'artifact', 'record_artifact', 'record_source', 'report_findings', 'get_goal', 'update_goal',
  'omni_downsample_image', 'omni_downscale_video', 'omni_downsample_audio', 'omni_extract_keyframes', 'omni_extract_audio',
  'omni_clip_video', 'omni_convert_image', 'omni_transcribe_audio', 'omni_clip_image', 'omni_clip_audio',
  'omni_caption_image', 'omni_caption_audio', 'omni_ocr_image', 'omni_understand_video_segments',
  'omni_recall_media_memory', 'propose_goal', 'display_image',
]);
export const QWEN_NO_CORE_TOOL = '__worca_no_core_tool__';
// Why: Qwen's memory agents, hooks and tool commands ignore the tool flags: only these settings stop them.
export const QWEN_ASK_SETTINGS = Object.freeze({
  tools: { toolSearch: { enabled: false }, discoveryCommand: '', callCommand: '' },
  mcp: { serverCommand: '' },
  memory: { enableManagedAutoMemory: false, enableManagedAutoDream: false, enableAutoSkill: false, enableTeamMemory: false, enableTeamMemorySync: false, enableStructuredRecall: false, mem0: null },
  disableAllHooks: true,
});
// Why: Qwen fills an unset or empty name from ~/.qwen/.env: one left out here could give a chat file tools.
// Why: Qwen Code fills each unset name from ~/.qwen/.env, and one of these starts an
// agent with file tools: keep every switch set, also one that is off.
export const QWEN_ASK_ENV = Object.freeze({
  QWEN_CODE_SAFE_MODE: '0', QWEN_CODE_MEMORY_TEAM: '0', QWEN_CODE_MEMORY_TEAM_SYNC: '0', QWEN_CODE_MEMORY_STRUCTURED_RECALL: '0',
  QWEN_CODE_ENABLE_AGENT_TEAM: '0', QWEN_CODE_ENABLE_AGENT_COLLABORATION: '0', QWEN_CODE_ENABLE_WORKFLOWS: '0',
  QWEN_CODE_DISABLE_WORKFLOWS: '1', QWEN_CODE_ENABLE_ARTIFACT: '0', QWEN_CODE_DISABLE_ARTIFACT: '1', QWEN_CODE_ENABLE_OMNI: '0',
  QWEN_CODE_DISABLE_CRON: '1',
});
export const QWEN_ASK_LOCKDOWN = Object.freeze({ coreTools: [QWEN_NO_CORE_TOOL], excludeTools: QWEN_BUILTIN_TOOLS, settings: QWEN_ASK_SETTINGS, env: QWEN_ASK_ENV });
export const QWEN_ASK_FLAGS = Object.freeze(['--core-tools', '--exclude-tools', '--allowed-mcp-server-names']);
export const QWEN_ASK_MIN_VERSION = '0.26.1';

export const QWEN_RULE_TERMS = Object.freeze({
  kind: 'command and file-write rules',
  reach: 'Qwen Code matches a command rule against the start of the command, so a wrapper (env, a VAR= prefix) or another program gets past it, and an Edit or Write rule stops Qwen Code\'s file tools, not its shell',
});

export const QWEN_RESUME_NOT_FOUND_RE = /No saved session found/i;
export const QWEN_SIGNED_OUT_HINT = 'run `qwen` once in a terminal and choose how to sign in, or set a whole provider in worca\'s environment (for example OPENAI_API_KEY, OPENAI_BASE_URL and OPENAI_MODEL)';

export const QWEN_SYSTEM_SETTINGS_PATHS = Object.freeze({
  darwin: '/Library/Application Support/QwenCode/settings.json', win32: 'C:\\ProgramData\\qwen-code\\settings.json', linux: '/etc/qwen-code/settings.json',
});

const TOOL_NAMES = Object.freeze({
  run_shell_command: 'Bash', read_file: 'Read', read_many_files: 'Read', write_file: 'Write', replace: 'Edit', edit: 'Edit',
  grep_search: 'Grep', search_file_content: 'Grep', glob: 'Glob', list_directory: 'LS', web_fetch: 'WebFetch',
  google_web_search: 'WebSearch', web_search: 'WebSearch', write_todos: 'TodoWrite', todo_write: 'TodoWrite',
});

function claudeToolName(name, mcpNames = []) {
  const n = str(name);
  if (n.startsWith('mcp__')) return n;
  if (n.startsWith('mcp_')) {
    const rest = n.slice(4);
    const server = [...mcpNames].sort((a, b) => b.length - a.length).find((s) => rest.startsWith(`${s}_`) && rest.length > s.length + 1);
    if (server) return `mcp__${server}__${rest.slice(server.length + 1)}`;
    const cut = rest.indexOf('_');
    if (cut > 0 && cut < rest.length - 1) return `mcp__${rest.slice(0, cut)}__${rest.slice(cut + 1)}`;
    return n;
  }
  return TOOL_NAMES[n] || n;
}

const PATH_KEYS = Object.freeze(['file_path', 'dir_path', 'path', 'absolute_path']);
function absolutePaths(input, cwd) {
  if (!cwd || !input || typeof input !== 'object' || Array.isArray(input)) return input;
  let out = input;
  for (const k of PATH_KEYS) {
    const v = input[k];
    if (typeof v === 'string' && v && !isAbsolute(v) && !v.startsWith('~')) out = { ...out, [k]: resolve(cwd, v) };
  }
  return out;
}

const QWEN_RULE_TOOLS = new Set(['Bash', 'Read', 'Edit', 'Write', 'WebFetch', 'WebSearch', 'Glob', 'Grep', 'NotebookEdit', 'Agent', 'Task', 'Skill']);

export function qwenRulePlan(permissionRules) {
  const out = { deny: [], partial: [], unenforced: [] };
  for (const raw of Array.isArray(permissionRules?.deny) ? permissionRules.deny : []) {
    let rule = String(raw).trim();
    if (!rule) continue;
    if (/^MultiEdit(?:\(|$)/.test(rule)) rule = `Edit${rule.slice('MultiEdit'.length)}`;
    const head = /^([A-Za-z_]+)(?:\(.*\))?$/s.exec(rule)?.[1];
    if (!rule.startsWith('mcp__') && !QWEN_RULE_TOOLS.has(head)) { out.unenforced.push(String(raw).trim()); continue; }
    if (!out.deny.includes(rule)) out.deny.push(rule);
    if (head === 'Bash' && rule !== 'Bash' && commandRuleBody(rule) !== '') out.partial.push(String(raw).trim());
    else if (/^(?:Edit|Write|NotebookEdit)\(.*\S.*\)$/s.test(rule)) out.partial.push(String(raw).trim());
  }
  return out;
}
export function unenforcedRules(permissionRules) { return qwenRulePlan(permissionRules).unenforced; }
export function partialRules(permissionRules) { return qwenRulePlan(permissionRules).partial; }

export function qwenSystemSettings({ base, mcpServers = {}, deny = [] }) {
  const b = base && typeof base === 'object' ? base : {};
  const out = { ...b };
  if (Object.keys(mcpServers).length) out.mcpServers = { ...(b.mcpServers && typeof b.mcpServers === 'object' ? b.mcpServers : {}), ...mcpServers };
  if (deny.length) {
    const p = b.permissions && typeof b.permissions === 'object' ? b.permissions : {};
    out.permissions = { ...p, deny: [...new Set([...(Array.isArray(p.deny) ? p.deny : []), ...deny])] };
  }
  return out;
}

function machineSystemSettings(bin) {
  const path = (typeof process.env.QWEN_CODE_SYSTEM_SETTINGS_PATH === 'string' && process.env.QWEN_CODE_SYSTEM_SETTINGS_PATH.trim())
    || QWEN_SYSTEM_SETTINGS_PATHS[process.platform] || QWEN_SYSTEM_SETTINGS_PATHS.linux;
  let text;
  try { text = readRegularTextSync(path, { follow: true }); } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw new Error(`${bin}: cannot read Qwen Code's system settings ${path} (${err.code || err.message}); worca will not run Qwen Code without them`);
  }
  try { return JSON.parse(text); } catch {
    throw new Error(`${bin}: Qwen Code's system settings ${path} are not plain JSON; worca cannot add its guardrail rules and MCP servers without dropping them`);
  }
}

export function mergeSettings(...docs) {
  const out = {};
  for (const d of docs) {
    if (!isPlain(d)) continue;
    for (const [k, v] of Object.entries(d)) out[k] = isPlain(v) && isPlain(out[k]) ? mergeSettings(out[k], v) : isPlain(v) ? mergeSettings(v) : v;
  }
  return out;
}

export const NO_MCP_SERVER = '__worca_no_mcp_server__';

function qwenMcpServers(servers) {
  const out = {};
  for (const [name, srv] of Object.entries(servers && typeof servers === 'object' ? servers : {})) {
    if (!srv || typeof srv !== 'object') continue;
    if (typeof srv.command === 'string') {
      out[name] = { command: srv.command, ...(Array.isArray(srv.args) ? { args: srv.args.map(String) } : {}),
        ...(srv.env && typeof srv.env === 'object' ? { env: srv.env } : {}), ...(typeof srv.cwd === 'string' ? { cwd: srv.cwd } : {}) };
    } else if (typeof srv.url === 'string') {
      out[name] = { [srv.type === 'sse' ? 'url' : 'httpUrl']: srv.url, ...(srv.headers && typeof srv.headers === 'object' ? { headers: srv.headers } : {}) };
    }
  }
  return out;
}

export function withEnvRefs(servers, names) {
  if (!servers || !names.length) return servers;
  const out = {};
  for (const [n, srv] of Object.entries(servers)) {
    out[n] = srv && typeof srv === 'object' && typeof srv.command === 'string'
      ? { ...srv, env: { ...Object.fromEntries(names.map((k) => [k, `\${${k}}`])), ...(isPlain(srv.env) ? srv.env : {}) } }
      : srv;
  }
  return out;
}

export function buildQwenArgs({ sessionId, resume = false, model, systemPrompt, includeDirs = [], mcpNames = [], ask = false } = {}) {
  const args = ['--output-format', 'stream-json', '--approval-mode', 'yolo', resume ? '--resume' : '--session-id', String(sessionId)];
  if (model) args.push('--model', String(model));
  if (systemPrompt) args.push('--append-system-prompt', systemPrompt);
  for (const d of includeDirs) args.push('--include-directories', d);
  for (const n of mcpNames.length ? mcpNames : [NO_MCP_SERVER]) args.push('--allowed-mcp-server-names', n);
  if (ask) args.push('--core-tools', QWEN_ASK_LOCKDOWN.coreTools.join(','), '--exclude-tools', QWEN_ASK_LOCKDOWN.excludeTools.join(','));
  return args;
}

function claudeBlock(b, mcpNames, cwd) {
  if (b?.type !== 'tool_use') return b;
  if (b.name === 'tool_call' && typeof b.input?.name === 'string') {
    const args = b.input.arguments && typeof b.input.arguments === 'object' ? b.input.arguments : {};
    return { ...b, name: claudeToolName(b.input.name, mcpNames), input: absolutePaths(args, cwd) };
  }
  return { ...b, name: claudeToolName(b.name, mcpNames), input: absolutePaths(b.input, cwd) };
}

const QWEN_API_ERROR_RE = /^\s*\[API Error:/;

export function createQwenNormalizer({ mcpNames = [], cwd = null } = {}) {
  const claude = createClaudeNormalizer();
  const texts = [];
  let failed = null; let resultText = null;
  function push(line) {
    let evt = line;
    if (typeof line === 'string') {
      const t = line.trim();
      if (!t.startsWith('{')) return [];
      try { evt = JSON.parse(t); } catch { return []; }
    }
    if (!evt || typeof evt !== 'object' || typeof evt.type !== 'string') return [];
    const raw = { ...evt };
    if (typeof raw.session_id === 'string' && raw.session_id) raw.session_id = QWEN_SESSION_PREFIX + raw.session_id;
    if (raw.type === 'assistant' && Array.isArray(raw.message?.content)) raw.message = { ...raw.message, content: raw.message.content.map((b) => claudeBlock(b, mcpNames, cwd)) };
    const out = claude({ type: raw.type, raw }).map((e) => (e.type === 'text' && e.from === 'assistant' && QWEN_API_ERROR_RE.test(e.text) ? { ...e, from: 'cli' } : e));
    for (const e of out) if (e.type === 'text' && e.from === 'assistant' && e.parentId === null) texts.push(e.text);
    if (raw.type !== 'result') return out;
    if (raw.is_error) {
      failed = (typeof raw.error?.message === 'string' && raw.error.message) || (typeof raw.result === 'string' && raw.result) || 'qwen run failed';
      return out.filter((e) => e.type !== 'result');
    }
    resultText = typeof raw.result === 'string' ? raw.result : null;
    return out;
  }
  return { push, finish: () => ({ text: resultText ?? texts.join('\n'), error: failed }) };
}

const QWEN_ERRORS = Object.freeze({
  auth: /API_KEY_INVALID|API key not valid|UNAUTHENTICATED|PERMISSION_DENIED|\b40[13]\b|unauthori[sz]ed|invalid api key|authentication (?:required|failed)|Please set an Auth method|No auth type is selected|must specify the (?:GEMINI|GOOGLE)_API_KEY/i,
  usageLimit: /per_?day|per day|daily (?:limit|quota)|usage limit|reached your[^.]*\blimit\b/i,
  rateLimit: /RESOURCE_EXHAUSTED/,
});

export function classifyQwenError(err) {
  if (err && typeof err === 'object' && 'errorClass' in err && err.errorClass !== undefined) return err.errorClass;
  return classifyEngineError(String((err && err.message) || err || ''), QWEN_ERRORS);
}

const homeOf = (env) => (str(env?.HOME).trim() || homedir());

function readDotenv(files) {
  const out = {};
  for (const f of files) {
    let text = '';
    try { text = readRegularTextSync(f, { follow: true }); } catch { continue; }
    for (const m of text.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/gm)) {
      const v = m[2].replace(/^(['"])(.*)\1$/, '$2');
      if (!(m[1] in out) && v) out[m[1]] = v;
    }
  }
  return out;
}

function settingsAuthType(file) {
  try {
    const s = JSON.parse(readRegularTextSync(file, { follow: true }));
    return str(s?.security?.auth?.selectedType) || str(s?.selectedAuthType) || null;
  } catch { return null; }
}

function authTypeFromEnv(env) {
  const has = (k) => typeof env[k] === 'string' && env[k].trim() !== '';
  if (has('QWEN_OAUTH')) return 'qwen-oauth';
  if (has('OPENAI_API_KEY') && (has('OPENAI_MODEL') || has('QWEN_MODEL')) && has('OPENAI_BASE_URL')) return 'openai';
  if (has('GEMINI_API_KEY') && has('GEMINI_MODEL')) return 'gemini';
  if ((has('GOOGLE_API_KEY') || has('GOOGLE_CLOUD_PROJECT')) && has('GOOGLE_MODEL')) return 'vertex-ai';
  if (has('ANTHROPIC_API_KEY') && has('ANTHROPIC_MODEL') && has('ANTHROPIC_BASE_URL')) return 'anthropic';
  return null;
}

function qwenAuthType(given) {
  const dir = (typeof given.QWEN_HOME === 'string' && given.QWEN_HOME.trim()) || join(homeOf(given), '.qwen');
  return settingsAuthType(join(dir, 'settings.json'))
    || authTypeFromEnv({ ...readDotenv([join(dir, '.env'), join(homeOf(given), '.env')]), ...given });
}

export function qwenSignedIn(given = process.env) {
  return !!qwenAuthType(given);
}

const QWEN_AUTH_PREFIXES = Object.freeze({
  openai: ['OPENAI_', 'DASHSCOPE_'], gemini: ['GEMINI_'], 'vertex-ai': ['GOOGLE_'], anthropic: ['ANTHROPIC_'],
});

export function qwenEnvPrefixes(given = process.env) {
  return ['QWEN_', ...(QWEN_AUTH_PREFIXES[qwenAuthType(given)] || [])];
}

export async function qwenPreflight({ bin = qwenDefaultBin(), timeoutMs = 10000, env = process.env } = {}) {
  const r = await probeCli(QWEN_CLI, bin, ['--version'], { timeout: timeoutMs, env: { ...process.env, ...env } });
  if (r.refusal) return r;
  if (r.code === null) return { warning: `could not run ${bin} --version (${r.message})` };
  if (r.code) return { warning: `${bin} --version exited with code ${r.code}` };
  return qwenSignedIn(env) ? {} : { refusal: `${bin} is not signed in; ${QWEN_SIGNED_OUT_HINT}`, cause: 'signin' };
}

// Why: Linux takes no argument over 128 KiB, Windows no command line over 32 K: past it qwen never starts.
const ARGV_LIMIT = process.platform === 'win32' ? 8000 : 100_000;

export async function runQwenProcess({
  cwd = process.cwd(), systemPrompt = '', prompt = '', model, effort, onEvent, signal, bin, resumeSessionId,
  addDirs, writableDirs, sandbox, askLockdown, envScrub, envAllowlist, asAgent, mcpConfigPath, spawnEnv: runSpawnEnv,
  redactValues, maxTurns, permissionRules, probe = null, tryGuard = null,
} = {}) {
  bin = bin || qwenDefaultBin();
  const ask = !!askLockdown;
  return runEngineTurn({
    cli: QWEN_CLI, name: 'qwen', sessionOf: (id) => storedSessionOf(QWEN_SESSION_PREFIX, id), sessionKind: 'a Qwen Code session', namesSession: true,
    classify: classifyQwenError,
    refuse: () => {
      if (sandbox === 'read-only' && !ask) throw new Error(`${bin}: worca has no read-only mode for Qwen Code; a read-only job runs on Claude instead`);
    },
    gone: { re: QWEN_RESUME_NOT_FOUND_RE, gate: 'output' },
    prepare: ({ emit, scratchDir }) => {
      const includeDirs = ask ? [] : [...new Set([...(addDirs || []), ...(writableDirs || [])].filter((d) => typeof d === 'string' && d))];
      const inHome = ask ? [] : writableRootsInWorcaHome({ cwd, roots: includeDirs });
      if (inHome.length) throw new Error(`${bin}: refusing to start Qwen Code; it would be able to write ${inHome.join(', ')}, inside Worca's home (${worcaHome()}), where Worca keeps its database, settings and plugins; Qwen Code cannot hold the rules that protect them`);
      // Why: Qwen's file tools read only these folders, and the prompt also names files elsewhere in the store.
      for (const p of storeProjectDirs(includeDirs)) if (!includeDirs.includes(p)) includeDirs.push(p);

      const runEnv = cleanRunEnv(runSpawnEnv) ?? undefined;
      const refNames = ask ? [...new Set([...Object.keys(runEnv || {}), ...(envAllowlist || []).filter((k) => typeof process.env[k] === 'string' && process.env[k] !== '')])] : [];
      const servers = ask ? withEnvRefs(readMcpServers(mcpConfigPath, bin), refNames) : readMcpServers(mcpConfigPath, bin);
      const mcpServers = servers ? qwenMcpServers(servers) : {};
      const guardOn = hostGuardEnabled();
      const sys = guardOn ? [hostGuardSystemPrompt(process.pid), systemPrompt].filter(Boolean).join('\n\n') : String(systemPrompt || '');

      const { deny } = qwenRulePlan(permissionRules);
      const overlay = { QWEN_CODE_SUPPRESS_YOLO_WARNING: '1', ...(ask ? QWEN_ASK_ENV : {}) };
      const tier = QWEN_EFFORT_SET.has(effort) ? effort : null;
      let staged = null;
      if (deny.length || Object.keys(mcpServers).length || ask || tier) {
        staged = scratchDir();
        const file = join(staged, 'system-settings.json');
        let doc = qwenSystemSettings({ base: machineSystemSettings(bin), mcpServers, deny });
        if (tier) doc = mergeSettings(doc, { model: { reasoningEffort: tier } });
        // Why: Merged last, or this machine's own settings could turn hooks and memory agents back on in a chat.
        if (ask) doc = mergeSettings(doc, QWEN_ASK_SETTINGS, probe ? { security: { auth: { selectedType: 'openai' } } } : {});
        writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o644 });
        overlay.QWEN_CODE_SYSTEM_SETTINGS_PATH = file;
      }
      if (probe) Object.assign(overlay, probe.env);
      const { env } = composeSpawnEnv({ envScrub, envAllowlist, prefixes: qwenEnvPrefixes(process.env), runEnv,
        overlay, hostPid: guardOn ? process.pid : null, ...(tryGuard ? { tryGuard } : {}) });
      const byFlag = !!sys && Buffer.byteLength(sys, 'utf8') <= ARGV_LIMIT;
      return {
        file: bin, cwd, env, asAgent, stdin: byFlag ? String(prompt ?? '') : foldSystemPrompt(sys, prompt), cap: turnCapOf(maxTurns),
        stagedDir: asAgent ? staged : null,
        attempt: (session) => {
          const id = session || randomUUID();
          emit({ type: 'session', sessionId: QWEN_SESSION_PREFIX + id });
          return {
            args: buildQwenArgs({ sessionId: id, resume: !!session, model, systemPrompt: byFlag ? sys : '', includeDirs, mcpNames: Object.keys(mcpServers), ask }),
            normalizer: createQwenNormalizer({ mcpNames: Object.keys(servers || {}), cwd }),
          };
        },
      };
    },
  }, { bin, signal, onEvent, redactValues, resumeSessionId, askLockdown });
}

export function versionAtLeast(a, b) {
  const n = (v) => String(v).replace(/^[^0-9]*/, '').split(/[.-]/).slice(0, 3).map((x) => Number.parseInt(x, 10) || 0);
  const [x, y] = [n(a), n(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return true;
}

export async function qwenAskSupport({ bin = qwenDefaultBin(), timeoutMs = 15000 } = {}) {
  const run = (flag) => probeCli(QWEN_CLI, bin, [flag], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
  const v = await run('--version');
  if (v.refusal) return { refusal: v.refusal };
  if (v.code === null) return { refusal: `could not ask ${bin} its version (${v.message})` };
  const version = v.stdout.trim().split('\n')[0];
  if (!versionAtLeast(version, QWEN_ASK_MIN_VERSION)) return { refusal: `this ${bin} is ${version || 'of an unknown version'}; a chat needs Qwen Code ${QWEN_ASK_MIN_VERSION} or newer; update it (npm i -g @qwen-code/qwen-code)` };
  const { stdout: help = '' } = await run('--help');
  const missing = QWEN_ASK_FLAGS.filter((f) => !new RegExp(`(^|\\s)${f.replace(/-/g, '\\-')}(\\s|=|$)`, 'm').test(help));
  return missing.length ? { refusal: `this ${bin} has no ${missing.join(', ')} to lock a chat down; update Qwen Code to ${QWEN_ASK_MIN_VERSION} or newer` } : {};
}

export function qwenConfigFiles(env = process.env) {
  const dir = (typeof env.QWEN_HOME === 'string' && env.QWEN_HOME.trim()) || join(homeOf(env), '.qwen');
  return [join(dir, 'settings.json'), join(dir, '.env'), join(homeOf(env), '.qwen', '.env'), join(homeOf(env), '.env'),
    QWEN_SYSTEM_SETTINGS_PATHS[process.platform] || QWEN_SYSTEM_SETTINGS_PATHS.linux];
}

export function qwenChatSelfTest({ bin = qwenDefaultBin(), ...o } = {}) {
  return chatSelfTest({
    engine: 'qwen', label: 'Qwen Code', bin, run: runQwenProcess, protocol: 'openai',
    probeEnv: (url) => ({ OPENAI_API_KEY: 'worca-self-test', OPENAI_BASE_URL: `${url}/v1`, OPENAI_MODEL: SELF_TEST_MODEL }),
    wireName: (server, tool) => `mcp__${server}__${tool}`, configFiles: qwenConfigFiles(), ...o,
  });
}

export const qwenChat = makeChatDescriptor({
  engine: 'qwen',
  lockdown: () => QWEN_ASK_LOCKDOWN,
  bin: qwenDefaultBin,
  askSupport: (o, impl = qwenAskSupport) => impl(o),
  selfTest: (o, impl = qwenChatSelfTest) => impl(o),
  preflight: (_ctx, impl = qwenPreflight) => impl(),
  resumeNotFound: (err) => QWEN_RESUME_NOT_FOUND_RE.test(String((err && err.message) || err || '')),
  signIn: (_model, env) => qwenEnvPrefixes(env),
  prompt: { cli: "Qwen Code with Qwen Code's own sign-in" },
});
