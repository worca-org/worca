import { closeSync, fstatSync, mkdirSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { hostGuardEnabled, hostGuardSystemPrompt } from '../host-guard.mjs';
import { CAPABILITY_KEYS, mcpProblems } from './capabilities.mjs';
import { expandMcpRefs, hasMcpRef, mcpWrappers, MCP_NAME_RE } from './mcp-wrappers.mjs';
import { scopeLauncherEnv } from '../mcp/launch.mjs';
import { writeProjectFiles, restoreProjectFiles } from './project-files.mjs';
import { execCli, cliRefusal, installHint, probeCli } from './exec-cli.mjs';
import { GEMINI_CLI, agyBinOf, isRetiredGeminiBin, RETIRED_GEMINI_HINT } from './cli-specs.mjs';
import { composeSpawnEnv, cleanRunEnv, writableRootsInWorcaHome, storeProjectDirs, ruleDirs } from './spawn.mjs';
import { classifyEngineError } from '../recoverable-error.mjs';
import { openRegularFileSync, readRegularTextSync } from '../regular-file.mjs';
import { parseJsonOr } from '../json-file.mjs';
import { AGY_FIXED_EFFORT_RE } from '../model-env.mjs';
import { readSettings } from '../settings.mjs';
import { EFFORT_RANK, effortWithin } from '../../shared/connections.mjs';
import { catalogueEfforts } from './model-efforts.mjs';
import { runEngineTurn, storedSessionOf, commandRuleBody, readMcpServers, foldSystemPrompt, turnCapOf } from './turn.mjs';
import { noteGeminiModel, fetchGeminiQuota } from '../gemini-quota.mjs';
import { recordUsageReading } from '../usage-limits.mjs';
import { redactHead } from '../ask/redact.mjs';
import { makeChatDescriptor } from './chat-descriptor.mjs';
import { geminiChatSelfTest } from './chat-selftest.mjs';

export const geminiDefaultBin = () => agyBinOf(process.env);
export const GEMINI_SESSION_PREFIX = 'gemini:';
export const GEMINI_INSTRUCTION_FILES = Object.freeze(['AGENTS.md', 'GEMINI.md']);

const GEMINI_FALSE = new Set(['systemPromptFlag', 'allowedTools', 'cost', 'subagents', 'hookTelemetry', 'skills', 'subagentSystemPrompt', 'turnBudget']);
export const geminiCapabilities = Object.freeze(Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, !GEMINI_FALSE.has(k)])));

export const GEMINI_RULE_TERMS = Object.freeze({
  kind: 'command and path rules',
  reach: 'a command rule matches the start of the command, so a wrapper (env, a VAR= prefix) or another program gets past it, and an exact Read, Edit or Write path rule (a file, or a folder with /**) stops Antigravity\'s file tools, not its shell (other glob path rules are not enforced)',
});

export const GEMINI_RESUME_NOT_FOUND_RE = /conversation\b[^.\n]*not found|invalid conversation|failed to resume|session not found|no conversation found/i;
export const GEMINI_SIGNED_OUT_HINT = 'run `agy login` once in a terminal and sign in with Google';

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/;

export function parseAgyModels(stdout) {
  const out = [];
  const seen = new Set();
  for (const rawLine of String(stdout || '').split(/\n/)) {
    const segment = rawLine.split('\r').at(-1) || '';
    const line = segment.replace(ANSI_RE, '').trim();
    if (!line || /^fetching\b/i.test(line)) continue;
    const m = /^(\S+)(?:(?:\t+|\s{2,})(.+))?$/.exec(line);
    if (!m || !MODEL_ID_RE.test(m[1])) continue;
    const id = m[1];
    const lc = id.toLowerCase();
    if (seen.has(lc)) continue;
    seen.add(lc);
    const name = (m[2] && m[2].trim()) || id;
    out.push({ id, name });
  }
  return out;
}

const AGY_EFFORT_SUFFIX_RE = /-(?:none|minimal|low|medium|high|xhigh|max)$/i;
const AGY_VARIANT_SUFFIX_RE = /-(?:none|low|medium|high|xhigh|max)$/i;
const AGY_EFFORT_LABEL_RE = /\s*\((?:none|low|medium|high|extra high|max)\)\s*$/i;

export function agyVariantBase(id, name) {
  const sid = String(id || '');
  const m = AGY_VARIANT_SUFFIX_RE.exec(sid);
  if (!m) return null;
  const base = sid.slice(0, m.index);
  const label = String(name || '').trim();
  const stripped = label.replace(AGY_EFFORT_LABEL_RE, '').trim();
  return { base, baseName: stripped && stripped !== label ? stripped : base, effort: m[0].slice(1).toLowerCase() };
}

export function collapseAgyModels(rows) {
  const groups = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const v = agyVariantBase(r.id, r.name);
    const key = String(v ? v.base : r.id).toLowerCase();
    let g = groups.get(key);
    if (!g) { g = { id: v ? v.base : r.id, listed: [], suffixed: 0, baseRow: null, named: null }; groups.set(key, g); }
    g.listed.push({ row: r, effort: v ? v.effort : null });
    if (v) {
      g.suffixed += 1;
      if (!g.named && v.baseName !== v.base) g.named = v.baseName;
    } else g.baseRow = r;
  }
  const out = [];
  for (const g of groups.values()) {
    const merge = g.suffixed >= 2 || (g.suffixed === 1 && g.baseRow);
    if (!merge) {
      for (const { row } of g.listed) out.push({ id: row.id, name: row.name || row.id, efforts: [], variants: [row.id] });
      continue;
    }
    const efforts = [...new Set(g.listed.map((x) => x.effort).filter(Boolean))].sort((a, b) => (EFFORT_RANK[a] ?? 99) - (EFFORT_RANK[b] ?? 99));
    const name = g.named || (g.baseRow && g.baseRow.name) || g.id;
    out.push({ id: g.id, name, efforts, variants: g.listed.map((x) => x.row.id) });
  }
  return out;
}

export function geminiEffortFor(model, effort, { efforts } = {}) {
  if (!effort) return null;
  if (model && AGY_FIXED_EFFORT_RE.test(String(model))) return null;
  if (!Array.isArray(efforts) || !efforts.length) return effort;
  return effortWithin(effort, efforts) || effort;
}

export function agyModels({ bin = geminiDefaultBin(), timeoutMs = 30000 } = {}) {
  return new Promise((resolvePromise, reject) => {
    if (isRetiredGeminiBin(bin)) { reject(new Error(`${bin}: ${RETIRED_GEMINI_HINT}`)); return; }
    execCli(GEMINI_CLI, bin, ['models'], { timeout: timeoutMs, env: { ...process.env } }, (err, stdout) => {
      if (err) {
        reject(new Error(cliRefusal({ bin, err, install: installHint(GEMINI_CLI) })));
        return;
      }
      resolvePromise(parseAgyModels(String(stdout)));
    });
  });
}

const AGY_GLOB_RE = /[*?[\]{}]/;

function mcpRuleParts(rule) {
  const m = /^mcp__(.+?)(?:__(.+))?$/.exec(String(rule).trim());
  if (!m || !m[1]) return null;
  return { server: m[1], tool: m[2] && m[2] !== '*' ? m[2] : null };
}

export function agyExactPath(body, { cwd = process.cwd(), home = homedir() } = {}) {
  const s = String(body ?? '').trim();
  if (!s) return null;
  if (s === '*' || s === '**') return '*';
  if (s.endsWith('/**')) {
    const folder = s.slice(0, -3);
    if (folder === '') return resolve(cwd);
    if (folder === '/') return '/';
    if (AGY_GLOB_RE.test(folder)) return null;
    return agyExactPath(folder, { cwd, home });
  }
  if (AGY_GLOB_RE.test(s)) return null;
  if (s.startsWith('//')) return s.slice(1);
  if (s === '~') return home;
  if (s.startsWith('~/')) return join(home, s.slice(2));
  if (s.startsWith('/')) return resolve(cwd, s.slice(1));
  return resolve(cwd, s);
}

export function geminiRulePlan(permissionRules, { cwd = process.cwd(), home = homedir() } = {}) {
  const out = { deny: [], partial: [], unenforced: [] };
  const add = (entries, rule, part = false) => {
    for (const e of Array.isArray(entries) ? entries : [entries]) if (!out.deny.includes(e)) out.deny.push(e);
    if (part) out.partial.push(rule);
  };
  for (const raw of Array.isArray(permissionRules?.deny) ? permissionRules.deny : []) {
    const rule = String(raw).trim();
    if (!rule) continue;
    const cmd = rule === 'Bash' ? '' : commandRuleBody(rule);
    if (cmd === '') { add('command(*)', rule); continue; }
    if (cmd) { add(`command(${cmd})`, rule, true); continue; }
    const bare = {
      Read: 'read_file(*)',
      Edit: 'write_file(*)',
      Write: 'write_file(*)',
      MultiEdit: 'write_file(*)',
      WebFetch: ['read_url(*)', 'execute_url(*)', 'download_url(*)'],
    }[rule];
    if (bare) { add(bare, rule); continue; }
    const path = /^(Read|Edit|Write|MultiEdit)\((.+)\)$/.exec(rule);
    if (path && path[2].trim()) {
      const action = path[1] === 'Read' ? 'read_file' : 'write_file';
      const targets = [cwd].flat().map((c) => agyExactPath(path[2], { cwd: c, home }));
      if (targets[0] === '*') { add(`${action}(*)`, rule); continue; }
      if (targets[0]) { add(targets.map((t) => `${action}(${t})`), rule, true); continue; }
      out.unenforced.push(rule);
      continue;
    }
    const mcp = mcpRuleParts(rule);
    if (mcp) {
      add(mcp.tool ? `mcp(${mcp.server}/${mcp.tool})` : `mcp(${mcp.server}/*)`, rule);
      continue;
    }
    out.unenforced.push(rule);
  }
  return out;
}
export function unenforcedRules(permissionRules) { return geminiRulePlan(permissionRules).unenforced; }
export function partialRules(permissionRules) { return geminiRulePlan(permissionRules).partial; }

export const AGY_DEFAULT_ALLOW_COMMANDS = Object.freeze([
  'cd', 'pwd', 'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'find', 'sed', 'awk', 'sort', 'uniq', 'cut', 'tr',
  'diff', 'echo', 'printf', 'test', 'true', 'which', 'file', 'stat', 'date', 'jq', 'tee',
  'mkdir', 'touch', 'cp', 'mv', 'rm',
  'git', 'node', 'npm', 'npx', 'pnpm', 'yarn', 'make', 'python3', 'python', 'pytest',
]);

function commandListSetting(key) {
  const v = readSettings()[key];
  if (!Array.isArray(v)) return null;
  return v.filter((c) => typeof c === 'string').map((c) => c.trim()).filter(Boolean);
}

export function agyAllowCommandsSetting() { return commandListSetting('agyAllowCommands'); }

export function agyUnsandboxedCommandsSetting() { return commandListSetting('agyUnsandboxedCommands'); }

const AGY_UNHOLDABLE_TARGET_RE = /[()\n\r*?[\]{}]/;

export function agyAllowRules({ cwd, writableDirs = [], commands = AGY_DEFAULT_ALLOW_COMMANDS, unsandboxed = [] } = {}) {
  const allow = [];
  const dropped = [];
  const put = (list, r) => { if (!list.includes(r)) list.push(r); };
  const rules = (actions, raw) => {
    const t = typeof raw === 'string' ? raw.trim() : '';
    if (!t) return;
    if (AGY_UNHOLDABLE_TARGET_RE.test(t)) { put(dropped, `${actions.at(-1)}(${t})`); return; }
    for (const a of actions) put(allow, `${a}(${t})`);
  };
  for (const d of [cwd, ...writableDirs]) rules(['write_file'], d);
  for (const c of commands || []) rules(['command'], c);
  for (const c of unsandboxed || []) rules(['command', 'unsandboxed'], c);
  return { allow, dropped };
}

export function agySettingsDoc(denyRules, allowRules = []) {
  return { permissions: { ...(allowRules.length ? { allow: [...allowRules] } : {}), deny: [...denyRules] } };
}

export const AGY_ASK_LOCKDOWN = Object.freeze({
  agent: 'worca-chat',
  deny: Object.freeze(['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)']),
  metaTools: Object.freeze(['list_resources', 'read_resource', 'manage_task']),
});

const yamlString = (v) => JSON.stringify(String(v)).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

export function agyAgentFile({ systemPrompt = '', servers = [] } = {}) {
  const lines = ['---', `name: ${yamlString(AGY_ASK_LOCKDOWN.agent)}`, `description: ${yamlString('Worca chat')}`, 'mainAgent: true', 'subagent: false',
    'excludeDefaultComponents: true', 'inheritMcp: false', 'inheritCustomizations: false', 'tools: []'];
  if (servers.length) {
    lines.push('mcpServers:');
    for (const s of servers) lines.push(`  - name: ${yamlString(s.name)}`, `    command: ${yamlString(s.command)}`, '    args: []', '    lazy: false');
  }
  lines.push('---', String(systemPrompt ?? ''), '');
  return lines.join('\n');
}

export function agyAskSettings(serverNames = []) {
  const names = [...new Set(['worca', ...serverNames])];
  return agySettingsDoc(AGY_ASK_LOCKDOWN.deny, names.map((n) => `mcp(${n}/*)`));
}

const AGY_CONVERSATION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

export function agyTranscriptPath(conversationId, home = homedir()) {
  return join(home, '.gemini', 'antigravity-cli', 'brain', conversationId, '.system_generated', 'logs', 'transcript_full.jsonl');
}

export function createAgyThinkingReader({ home = homedir() } = {}) {
  const convs = new Map();
  const readMore = (s, path) => {
    const fd = openRegularFileSync(path);
    try {
      const { size } = fstatSync(fd);
      if (size <= s.offset) return;
      const bytes = Buffer.alloc(size - s.offset);
      const got = readSync(fd, bytes, 0, bytes.length, s.offset);
      s.offset += got;
      take(s, bytes.subarray(0, got));
    } finally { closeSync(fd); }
  };
  const take = (s, bytes) => {
    const all = s.rest.length ? Buffer.concat([s.rest, bytes]) : bytes;
    const end = all.lastIndexOf('\n');
    s.rest = all.subarray(end + 1);
    if (end < 0) return;
    for (const line of all.subarray(0, end).toString('utf8').split('\n')) {
      const e = parseJsonOr(line, null);
      if (e && Number.isInteger(e.step_index) && typeof e.thinking === 'string' && e.thinking.trim()) s.thinking.set(e.step_index, e.thinking);
    }
  };
  return (conversationId, stepIndex) => {
    const cid = String(conversationId ?? '');
    if (!AGY_CONVERSATION_ID_RE.test(cid)) return '';
    let s = convs.get(cid);
    if (!s) { s = { offset: 0, rest: Buffer.alloc(0), thinking: new Map() }; convs.set(cid, s); }
    if (!s.thinking.has(stepIndex)) {
      try { readMore(s, agyTranscriptPath(cid, home)); } catch { return ''; }
    }
    return s.thinking.get(stepIndex) || '';
  };
}

function deniedActionsText(denied) {
  const names = [];
  for (const d of denied) {
    const n = d && typeof d === 'object' ? `${str(d.display_name) || str(d.action) || 'a tool'}${str(d.action) ? ` (${d.action})` : ''}` : '';
    if (n && !names.includes(n)) names.push(n);
  }
  return names.join(', ') || 'a tool';
}

const AGY_NONZERO_EXIT_RE = /^\s*Command exited with code (?!0\b)-?\d+/;

function deniedActionsHint(denied) {
  const actions = new Set(denied.map((d) => str(d?.action)));
  const where = [
    ...(actions.has('unsandboxed') ? ['list the commands that may run outside the sandbox in the agyUnsandboxedCommands setting'] : []),
    ...(actions.has('command') || !actions.has('unsandboxed') ? ['list the commands agents need in the agyAllowCommands setting'] : []),
  ];
  return `headless agy cannot ask for approval; if your organisation enforces "Proceed in sandbox", ${where.join(', and ')}`;
}

export const agyMcpProblems = (servers) => mcpProblems(servers, { remote: 'refuse-sse', refuseRemoteRefs: true });

export function agyMcpServers(servers) {
  const out = {};
  for (const [name, srv] of Object.entries(servers && typeof servers === 'object' ? servers : {})) {
    if (!srv || typeof srv !== 'object') continue;
    if (typeof srv.command === 'string') {
      out[name] = {
        command: srv.command,
        ...(Array.isArray(srv.args) ? { args: srv.args.map(String) } : {}),
        ...(srv.env && typeof srv.env === 'object' ? { env: srv.env } : {}),
        ...(typeof srv.cwd === 'string' ? { cwd: srv.cwd } : {}),
      };
    } else if (typeof srv.url === 'string' && srv.type !== 'sse') {
      out[name] = {
        url: srv.url,
        ...(srv.headers && typeof srv.headers === 'object' ? { headers: srv.headers } : {}),
      };
    }
  }
  return out;
}

export function buildGeminiArgs({ resumeSessionId = null, model, effort, settingsFile = null, includeDirs = [], agent = null } = {}) {
  const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--dangerously-skip-permissions', '--disable-slash-commands'];
  if (resumeSessionId) args.push('--resume', String(resumeSessionId));
  if (model) args.push('--model', String(model));
  if (effort && !(model && AGY_FIXED_EFFORT_RE.test(String(model)))) args.push('--effort', String(effort));
  if (settingsFile) args.push('--settings', settingsFile);
  if (agent) args.push('--agent', String(agent));
  for (const d of includeDirs) args.push('--add-dir', d);
  return args;
}

export function agyUserMessage(sys, prompt) {
  return `${JSON.stringify({ event: 'user', message: { content: foldSystemPrompt(sys, prompt) } })}\n`;
}

const str = (v) => (typeof v === 'string' ? v : '');
const num = (v) => (Number.isFinite(v) ? v : undefined);

const AGY_TOOL_NAMES = Object.freeze({
  run_command: 'Bash',
  read_file: 'Read',
  view_file: 'Read',
  write_file: 'Write',
  write_to_file: 'Write',
  edit_file: 'Edit',
  replace_file_content: 'Edit',
  multi_replace_file_content: 'Edit',
  sed_file: 'Edit',
  grep_search: 'Grep',
  find_by_name: 'Glob',
  list_dir: 'LS',
  read_url_content: 'WebFetch',
  search_web: 'WebSearch',
});

const AGY_PATH_KEYS = Object.freeze(['file_path', 'dir_path', 'path', 'absolute_path', 'Path', 'TargetFile', 'DirectoryPath', 'SearchPath', 'AbsolutePath']);

function normalizeAgyInput(input, cwd) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const out = { ...input };
  if (cwd) {
    for (const k of AGY_PATH_KEYS) {
      const v = out[k];
      if (typeof v === 'string' && v && !isAbsolute(v) && !v.startsWith('~')) out[k] = resolve(cwd, v);
    }
  }
  if (out.command === undefined && typeof out.CommandLine === 'string') out.command = out.CommandLine;
  if (out.file_path === undefined) {
    const fp = out.TargetFile ?? out.AbsolutePath ?? out.Path;
    if (typeof fp === 'string' && fp) out.file_path = fp;
  }
  if (out.path === undefined) {
    const dp = out.DirectoryPath ?? out.SearchPath;
    if (typeof dp === 'string' && dp) out.path = dp;
  }
  if (out.query === undefined && typeof out.Query === 'string') out.query = out.Query;
  if (out.pattern === undefined && typeof (out.Pattern ?? out.Query) === 'string') out.pattern = out.Pattern ?? out.Query;
  if (out.url === undefined && typeof out.Url === 'string') out.url = out.Url;
  return out;
}

function agyToolName(name, params, mcpNames = []) {
  const n = str(name);
  if (n === 'call_mcp_tool' && params && typeof params === 'object') {
    const server = str(params.ServerName || params.serverName || params.server);
    const tool = str(params.ToolName || params.toolName || params.tool);
    if (server && tool) return `mcp__${server}__${tool}`;
  }
  if (n.startsWith('mcp__')) return n;
  if (n.startsWith('mcp_')) {
    const rest = n.slice(4);
    const server = [...mcpNames].sort((a, b) => b.length - a.length).find((s) => rest.startsWith(`${s}_`) && rest.length > s.length + 1);
    if (server) return `mcp__${server}__${rest.slice(server.length + 1)}`;
  }
  return AGY_TOOL_NAMES[n] || n;
}

function usageOf(u) {
  const s = u && typeof u === 'object' ? u : {};
  const out = {
    input_tokens: num(s.input_tokens),
    cache_read_input_tokens: num(s.cache_read_tokens),
    output_tokens: num(s.output_tokens),
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

function errorTextOf(v) {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') {
    if (typeof v.message === 'string' && v.message) return v.message;
    if (typeof v.error === 'string' && v.error) return v.error;
    return JSON.stringify(v);
  }
  return v != null ? String(v) : '';
}

export function createGeminiNormalizer({ model, mcpNames = [], cwd = null, thinkingOf = null, ask = false } = {}) {
  const texts = [];
  const startedTools = new Set();
  const finishedTools = new Set();
  let toolsDone = 0;
  const thoughtSteps = new Set();
  let conversationId = null;
  let textStep = null;
  let textStepAt = 0;
  let unindexedSeq = 0;
  let lastUnindexed = null;
  let buf = [];
  let failed = null;
  let lastError = null;
  let resulted = false;

  const flush = () => {
    const t = buf.join('');
    buf = [];
    textStepAt = 0;
    if (!t) return [];
    texts.push(t);
    return [{ type: 'text', text: t, parentId: null, from: 'assistant', blocks: [t] }];
  };

  function push(line) {
    let evt = line;
    if (typeof line === 'string') {
      const t = line.trim();
      if (!t.startsWith('{')) return [];
      try { evt = JSON.parse(t); } catch { return []; }
    }
    if (!evt || typeof evt !== 'object') return [];
    switch (evt.event) {
      case 'init': {
        const cid = str(evt.conversation_id) || str(evt.init?.conversation_id);
        const m = str(evt.init?.model) || model || null;
        if (cid) conversationId = cid;
        return cid ? [{ type: 'session', ...(ask ? {} : { sessionId: GEMINI_SESSION_PREFIX + cid }), model: m, init: true }] : [];
      }
      case 'step_update': {
        const su = evt.step_update;
        if (!su || typeof su !== 'object') return [];
        if (su.step_type === 'agent_response') {
          const step = Number.isInteger(su.step_index) ? su.step_index : null;
          if (str(su.text_delta)) {
            if (step !== textStep) { textStep = step; textStepAt = buf.length; }
            buf.push(su.text_delta);
          }
          if (!thinkingOf || !conversationId || step === null || str(su.state).toUpperCase() !== 'DONE' || thoughtSteps.has(step)) return [];
          thoughtSteps.add(step);
          let thought = '';
          try { thought = String(thinkingOf(conversationId, step) || ''); } catch { thought = ''; }
          if (!thought.trim()) return [];
          const own = textStep === step ? buf.slice(textStepAt) : [];
          buf = textStep === step ? buf.slice(0, textStepAt) : buf;
          const earlier = flush();
          buf = own;
          return [...earlier, { type: 'thinking', text: thought, parentId: null, messageId: `agy-step-${step}` }];
        }
        if (su.step_type === 'tool') {
          const info = su.tool_info && typeof su.tool_info === 'object' ? su.tool_info : {};
          let id;
          if (su.step_index !== undefined && su.step_index !== null) id = `agy-step-${su.step_index}`;
          else {
            if (!lastUnindexed || finishedTools.has(lastUnindexed)) { lastUnindexed = `agy-step-u${++unindexedSeq}`; }
            id = lastUnindexed;
          }
          const rawName = str(info.name) || str(su.tool_name) || 'tool';
          const input = normalizeAgyInput(info.parameters, cwd);
          const name = agyToolName(rawName, input, mcpNames);
          const out = [];
          if (!startedTools.has(id)) {
            startedTools.add(id);
            out.push(...flush(), { type: 'tool', parentId: null, calls: [{ name, input, toolUseId: id }] });
          }
          const state = str(su.state).toUpperCase();
          if ((state === 'DONE' || state === 'ERROR' || state === 'CANCELLED' || state === 'FAILED') && !finishedTools.has(id)) {
            finishedTools.add(id);
            const isError = state !== 'DONE' || Boolean(info.error);
            if (!isError && !AGY_NONZERO_EXIT_RE.test(errorTextOf(info.output))) toolsDone += 1;
            const text = isError
              ? (errorTextOf(info.error) || errorTextOf(info.output))
              : (info.output !== undefined ? errorTextOf(info.output) : errorTextOf(info.error));
            out.push({ type: 'toolResult', parentId: null, meta: null, results: [{ toolUseId: id, isError, text, content: text }] });
          }
          return out;
        }
        return [];
      }
      case 'error':
        lastError = str(evt.message) || str(evt.error?.message) || 'agy reported an error';
        return [...flush(), { type: 'stderr', stream: 'err', text: `agy: ${lastError}` }];
      case 'result': {
        resulted = true;
        const r = evt.result && typeof evt.result === 'object' ? evt.result : {};
        const done = flush();
        const status = str(r.status).toUpperCase();
        if (status && status !== 'SUCCESS') {
          failed = errorTextOf(r.error) || lastError || 'agy run failed';
          return done;
        }
        if (!texts.length && str(r.response)) {
          texts.push(r.response);
          done.push({ type: 'text', text: r.response, parentId: null, from: 'assistant', blocks: [r.response] });
        }
        const denied = Array.isArray(r.denied_actions) ? r.denied_actions : [];
        if (denied.length) {
          const what = `Antigravity (AGY) denied ${deniedActionsText(denied)}`;
          if (ask) {
            failed = `${what}; a chat may use only Worca's tools`;
            return done;
          }
          const hint = deniedActionsHint(denied);
          if (!toolsDone) {
            failed = `${what} and no tool step finished: ${hint}`;
            return done;
          }
          done.push({ type: 'stderr', stream: 'err', text: `[worca] gemini: ${what} without asking: ${hint}` });
        }
        const usage = usageOf(r.usage);
        return [...done, { type: 'result', text: texts.join('\n'), isError: false, ...(Object.keys(usage).length ? { usage } : {}) }];
      }
      default:
        return [];
    }
  }

  const error = () => failed || (resulted ? null : lastError);
  return { push, finish: () => ({ text: [...texts, ...(buf.length ? [buf.join('')] : [])].join('\n'), error: error() }) };
}

const GEMINI_ERRORS = Object.freeze({
  auth: /not logged in|agy login|sign in with google|unauthenticated|authentication (?:required|failed)|invalid credentials|API_KEY_INVALID|API key not valid|PERMISSION_DENIED|\b40[13]\b|unauthori[sz]ed/i,
  model: /invalid model selection|is not recognized as a known model|conflicts with --effort|--effort is not supported for model|has no "[^"]*" effort|model not found|no access to this model/i,
  usageLimit: /individual quota reached|quota reached|exhausted your quota|quota exhausted|quota will reset|quota[^.\n]*\bresets?\s+in\b|\blimits?\.?\s*resets?\s+in\b|per_?day|per day|daily (?:limit|quota)|usage limit|session limit|hit your[^.]*\blimit\b|reached your[^.]*\blimit\b|\blimit\b[^.]*\bresets?\b/i,
  rateLimit: /RESOURCE_EXHAUSTED/,
  quota: /prepaid balance is insufficient/i,
  network: /closed mid-response|other side closed/i,
});

export function classifyGeminiError(err) {
  if (err && typeof err === 'object' && 'errorClass' in err && err.errorClass !== undefined) return err.errorClass;
  return classifyEngineError(String((err && err.message) || err || ''), GEMINI_ERRORS);
}

export const AGY_VERIFIED_VERSION = '1.5.30';

export function isOlderAgyVersion(actual, min = AGY_VERIFIED_VERSION) {
  const a = /(\d+)\.(\d+)\.(\d+)/.exec(String(actual || ''));
  const b = /(\d+)\.(\d+)\.(\d+)/.exec(String(min || ''));
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) {
    const da = Number(a[i]); const db = Number(b[i]);
    if (da !== db) return da < db;
  }
  return false;
}

export async function geminiPreflight({ bin = geminiDefaultBin(), timeoutMs = 10000, env = process.env, models = null } = {}) {
  if (isRetiredGeminiBin(bin)) return { refusal: `${bin}: ${RETIRED_GEMINI_HINT}`, cause: 'install' };
  const exec = (args) => probeCli(GEMINI_CLI, bin, args, { timeout: timeoutMs, env: { ...process.env, ...env } });

  const login = await exec(['login', '--status']);
  if (login.refusal) return login;
  if (login.code === null) return { warning: `could not check Antigravity sign-in (${login.message})` };
  if (login.code === 1 || (!login.code && /not (?:logged|signed) in|unauthenticated/i.test(`${login.stdout}\n${login.stderr}`))) {
    return { refusal: `${bin} is not signed in; ${GEMINI_SIGNED_OUT_HINT}`, cause: 'signin' };
  }
  if (login.code) {
    const said = (login.stderr || login.stdout).trim().split('\n').filter(Boolean).slice(-1)[0] || `exit ${login.code}`;
    return { warning: `could not check Antigravity sign-in (\`${bin} login --status\` exited ${login.code}: ${redactHead(said, 300)})` };
  }

  const wanted = [...new Set((Array.isArray(models) ? models : []).filter((m) => typeof m === 'string' && m.trim()).map((m) => m.trim()))];
  const [ver, listedRes] = await Promise.all([
    exec(['--version']),
    wanted.length ? exec(['models']) : Promise.resolve(null),
  ]);

  const warnings = [];
  if (listedRes?.code === 0) {
    const offered = parseAgyModels(listedRes.stdout);
    if (offered.length) {
      const offeredSet = new Set();
      for (const { id } of offered) {
        const lc = id.toLowerCase();
        offeredSet.add(lc);
        offeredSet.add(lc.replace(AGY_EFFORT_SUFFIX_RE, ''));
      }
      const missing = wanted.filter((m) => !offeredSet.has(m.toLowerCase()));
      if (missing.length) {
        const list = missing.length === 1 ? `model "${missing[0]}"` : `models ${missing.map((m) => `"${m}"`).join(', ')}`;
        warnings.push(`\`${bin} models\` does not list ${list}; unless ${missing.length === 1 ? 'it is a custom model' : 'they are custom models'} in Antigravity's own settings, Antigravity will refuse ${missing.length === 1 ? 'it' : 'them'} when the step starts. Pick another model on the Models page, or import the offered ones from Antigravity`);
      }
    }
  }

  if (ver.code === 0) {
    const m = /(\d+\.\d+\.\d+)/.exec(`${ver.stdout}\n${ver.stderr}`);
    if (m && isOlderAgyVersion(m[1], AGY_VERIFIED_VERSION)) {
      warnings.push(`Antigravity CLI (${bin}) is version ${m[1]}; worca was verified on ${AGY_VERIFIED_VERSION} or newer`);
    }
  }
  return warnings.length ? { warning: warnings.join('; ') } : {};
}

export function refreshQuotaAfterLimit({ bin } = {}) {
  fetchGeminiQuota({ bin }).then((r) => { if (r?.ok) recordUsageReading('gemini', r.reading); }).catch(() => {});
}

export async function runGeminiProcess({
  cwd = process.cwd(), systemPrompt = '', prompt = '', model, effort, onEvent, signal,
  bin = geminiDefaultBin(), resumeSessionId, addDirs, writableDirs, sandbox, askLockdown, envScrub,
  envAllowlist, asAgent, mcpConfigPath, mcpjsonProjectDir, homeDir, spawnEnv: runSpawnEnv, redactValues,
  maxTurns, permissionRules, noGit = false, tryGuard = null, onUsageLimit = refreshQuotaAfterLimit,
  allowCommands = agyAllowCommandsSetting(), unsandboxedCommands = agyUnsandboxedCommandsSetting(),
} = {}) {
  const ask = !!askLockdown;
  return runEngineTurn({
    cli: GEMINI_CLI, name: 'gemini', namesSession: ask, sessionOf: (id) => storedSessionOf(GEMINI_SESSION_PREFIX, id), sessionKind: 'an Antigravity session',
    classify: classifyGeminiError,
    refuse: () => {
      if (isRetiredGeminiBin(bin)) throw Object.assign(new Error(`${bin}: ${RETIRED_GEMINI_HINT}`), { errorClass: null });
      if (ask && asAgent) throw new Error(`${bin}: a chat on Antigravity (AGY) cannot run as another agent`);
      if (ask && [...(addDirs || []), ...(writableDirs || [])].some((d) => typeof d === 'string' && d)) throw new Error(`${bin}: a chat on Antigravity (AGY) cannot be given extra folders`);
      if (sandbox === 'read-only' && !ask) throw new Error(`${bin}: worca has no read-only mode for Antigravity (AGY); a read-only job runs on Claude instead`);
    },
    tap: (e) => { if (e?.type === 'session' && e.model) noteGeminiModel(e.model); },
    gone: { re: GEMINI_RESUME_NOT_FOUND_RE },
    onError: (err) => {
      if (classifyGeminiError(err) !== 'usage_limit' || typeof onUsageLimit !== 'function') return;
      try { onUsageLimit({ bin }); } catch {}
    },
    prepare: async ({ emit, defer, scratchDir }) => {
      const includeDirs = ask ? [] : [...new Set([...(addDirs || []), ...(writableDirs || [])].filter((d) => typeof d === 'string' && d))];
      const inHome = writableRootsInWorcaHome({ cwd, roots: includeDirs });
      if (inHome.length) {
        throw new Error(`${bin}: refusing to start Antigravity (AGY); it would be able to write ${inHome.join(', ')}, inside Worca's home (${worcaHome()}), where Worca keeps its database, settings and plugins; Antigravity (AGY) cannot hold the rules that protect them`);
      }
      for (const p of storeProjectDirs(includeDirs)) if (!includeDirs.includes(p)) includeDirs.push(p);

      const { unapprovedAgyMcpStatus, agyMcpRefusalText } = await import('../mcpjson-approval.mjs');
      const mcpCheckOpts = { ...(homeDir ? { homeDir } : {}), git: !noGit };
      const resolvedCwd = resolve(cwd);
      const repoMcp = ask ? { blocked: false } : await unapprovedAgyMcpStatus(cwd, mcpjsonProjectDir || cwd, mcpCheckOpts);
      if (repoMcp.blocked) {
        throw Object.assign(new Error(`${bin}: ${agyMcpRefusalText(repoMcp)}`), { errorClass: null });
      }
      for (const dir of includeDirs) {
        if (resolve(dir) === resolvedCwd) continue;
        const extraMcp = await unapprovedAgyMcpStatus(dir, dir, mcpCheckOpts);
        if (extraMcp.blocked) {
          throw Object.assign(new Error(`${bin}: ${agyMcpRefusalText(extraMcp, { dirLabel: dir })}`), { errorClass: null });
        }
      }

      const guardOn = hostGuardEnabled();
      const baseRunEnv = cleanRunEnv(runSpawnEnv) ?? undefined;
      const agyKeepEnv = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'];
      const mergedAllowlist = [...new Set([...(Array.isArray(envAllowlist) ? envAllowlist : []), ...agyKeepEnv])];
      const envOpts = { envScrub, envAllowlist: mergedAllowlist, prefixes: ['GEMINI_', 'GOOGLE_', 'AGY_', 'ANTIGRAVITY_'], hostPid: guardOn ? process.pid : null };
      const servers = readMcpServers(mcpConfigPath, bin);
      const staged = scratchDir();
      let mcpServers = {};
      let mcpEnv = {};
      if (servers) {
        const refused = agyMcpProblems(servers).filter((p) => p.reason === 'reference');
        const usable = Object.fromEntries(Object.entries(servers).filter(([n]) => !refused.some((p) => p.name === n)).map(([n, srv]) => [n, scopeLauncherEnv(srv)]));
        if (refused.length) emit({ type: 'stderr', stream: 'err', text: `[worca] MCP servers not attached on agy; ${refused.map((p) => `${p.name} (${p.reason})`).join(', ')}` });
        const from = composeSpawnEnv({ ...envOpts, runEnv: baseRunEnv }).env;
        const expanded = expandMcpRefs(usable, from);
        const stdioWithRefs = Object.entries(usable).filter(([, srv]) => typeof srv?.command === 'string' && srv.env && typeof srv.env === 'object' && Object.values(srv.env).some(hasMcpRef));
        if (process.platform === 'win32' && stdioWithRefs.length) {
          throw Object.assign(new Error(`${bin}: Antigravity (AGY) cannot start MCP servers whose environment values come from references on Windows (${stdioWithRefs.map(([n]) => n).join(', ')}); a shell wrapper does not run there`), { errorClass: null });
        }
        if (ask) {
          const unfit = Object.entries(expanded).filter(([n, srv]) => typeof srv?.command !== 'string' || !MCP_NAME_RE.test(n)).map(([n]) => n);
          if (unfit.length) throw Object.assign(new Error(`${bin}: a chat on Antigravity (AGY) takes only local MCP servers with plain names; cannot attach ${unfit.map((n) => JSON.stringify(n)).join(', ')}`), { errorClass: null });
          if (process.platform === 'win32') throw Object.assign(new Error(`${bin}: a chat on Antigravity (AGY) is not available on Windows`), { errorClass: null });
        }
        const stdio = Object.fromEntries(Object.entries(expanded).filter(([, srv]) => typeof srv?.command === 'string'));
        const { scripts, env: carried } = process.platform === 'win32' ? { scripts: {}, env: {} } : mcpWrappers(stdio, 'agy');
        mcpEnv = carried;
        const wrapped = {};
        for (const [name, srv] of Object.entries(expanded)) {
          if (typeof srv?.command !== 'string' || !(name in scripts)) { wrapped[name] = srv; continue; }
          if (ask) mkdirSync(join(staged, 'mcp'), { recursive: true, mode: 0o700 });
          const file = ask ? join(staged, 'mcp', name) : join(staged, `mcp-${name}.sh`);
          writeFileSync(file, scripts[name], { mode: 0o700 });
          wrapped[name] = { command: file };
        }
        mcpServers = agyMcpServers(wrapped);
      }
      const runEnv = baseRunEnv || Object.keys(mcpEnv).length ? { ...baseRunEnv, ...mcpEnv } : undefined;
      const mcpNames = Object.keys(mcpServers);
      const sys = guardOn ? [hostGuardSystemPrompt(process.pid), systemPrompt].filter(Boolean).join('\n\n') : String(systemPrompt || '');

      const say = (text) => emit({ type: 'stderr', stream: 'err', text });
      const [ruleCwd, ...respelled] = ruleDirs(cwd);
      const plan = geminiRulePlan(permissionRules, { cwd: [ruleCwd, ...respelled] });
      const { allow, dropped } = agyAllowRules({
        cwd: ruleCwd,
        writableDirs: [...respelled, ...(writableDirs || []).filter((d) => typeof d === 'string' && d).flatMap(ruleDirs)],
        commands: allowCommands ?? AGY_DEFAULT_ALLOW_COMMANDS,
        unsandboxed: unsandboxedCommands ?? [],
      });
      const outside = ask ? [] : allow.filter((r) => r.startsWith('unsandboxed(')).map((r) => r.slice('unsandboxed('.length, -1));
      if (outside.length) say(`[worca] gemini: these commands may run outside the Antigravity sandbox when it blocks them (agyUnsandboxedCommands): ${outside.join(', ')}`);
      if (!ask && dropped.length) say(`[worca] gemini: left out allow rules Antigravity cannot hold exactly (parentheses, line breaks or wildcards): ${dropped.join(', ')}`);
      const settingsFile = join(staged, 'worca-agy-settings.json');
      const settingsDoc = ask ? agyAskSettings(mcpNames) : agySettingsDoc(plan.deny, allow);
      writeFileSync(settingsFile, `${JSON.stringify(settingsDoc, null, 2)}\n`, { mode: 0o600 });

      const projectFiles = !ask && mcpNames.length ? { '.agents/mcp_config.json': `${JSON.stringify({ mcpServers }, null, 2)}\n` } : {};
      if (ask) {
        const agentFile = join(cwd, '.agents', 'agents', `${AGY_ASK_LOCKDOWN.agent}.md`);
        mkdirSync(join(cwd, '.agents', 'agents'), { recursive: true });
        rmSync(join(cwd, '.agents', 'mcp_config.json'), { force: true });
        rmSync(agentFile, { force: true });
        writeFileSync(agentFile, agyAgentFile({ systemPrompt: sys, servers: mcpNames.map((n) => ({ name: n, command: mcpServers[n].command })) }), { mode: 0o600 });
        defer(() => rmSync(agentFile, { force: true }));
      } else writeProjectFiles('gemini', cwd, projectFiles, { git: !noGit });
      if (!ask && mcpNames.length) {
        defer(() => {
          try { restoreProjectFiles('gemini', cwd, projectFiles, { git: !noGit }); } catch (err) {
            say(`[worca] gemini: could not restore worca's .agents files: ${err.message}`);
          }
        });
      }

      const { env } = composeSpawnEnv({ ...envOpts, runEnv, ...(tryGuard ? { tryGuard } : {}) });
      const sentEffort = geminiEffortFor(model, effort, { efforts: catalogueEfforts(model, 'gemini') });
      if (effort && sentEffort && sentEffort !== effort) say(`[worca] agy: ${model} does not take effort "${effort}"; running at "${sentEffort}"`);
      const thinkingOf = createAgyThinkingReader({ home: env.HOME || homedir() });
      return {
        file: bin, cwd, env, asAgent, stdin: agyUserMessage(ask ? '' : sys, String(prompt ?? '')), cap: turnCapOf(maxTurns), stagedDir: asAgent ? staged : null,
        attempt: (session) => ({
          args: buildGeminiArgs({ resumeSessionId: ask ? null : session, model, effort: sentEffort, settingsFile, includeDirs, agent: ask ? AGY_ASK_LOCKDOWN.agent : null }),
          normalizer: createGeminiNormalizer({ model, mcpNames, cwd, thinkingOf, ask }),
        }),
      };
    },
  }, { bin, signal, onEvent, redactValues, resumeSessionId, askLockdown });
}

export const AGY_CHAT_MIN_VERSION = '1.6.4';

export const agyUserMcpConfigPath = (home = process.env.HOME || homedir()) => join(home, '.gemini', 'config', 'mcp_config.json');

export function agyUserMcpRefusal({ home } = {}) {
  const path = agyUserMcpConfigPath(home);
  let text;
  try { text = readRegularTextSync(path, { follow: true }); } catch (err) {
    if (err?.code === 'ENOENT') return null;
    return `could not read ${path} (${err?.message || err}); a chat cannot tell whether Antigravity (AGY) would load other MCP servers into it`;
  }
  let doc;
  try { doc = JSON.parse(text); } catch { return `${path} is not valid JSON; a chat cannot tell whether Antigravity (AGY) would load other MCP servers into it`; }
  const servers = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc.mcpServers : undefined;
  if (servers === undefined && doc && typeof doc === 'object' && !Array.isArray(doc)) return null;
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return `${path} has an unreadable mcpServers entry; a chat cannot tell whether Antigravity (AGY) would load other MCP servers into it`;
  const names = Object.keys(servers);
  return names.length ? `${path} lists MCP server${names.length > 1 ? 's' : ''} (${names.join(', ')}) that Antigravity (AGY) would load into a chat; remove ${names.length > 1 ? 'them' : 'it'} there, or use a Claude chat` : null;
}

export async function geminiAskSupport({ bin = geminiDefaultBin(), timeoutMs = 15000, platform = process.platform, home } = {}) {
  if (platform === 'win32') return { refusal: 'a chat on Antigravity (AGY) is not verified on Windows' };
  if (isRetiredGeminiBin(bin)) return { refusal: `${bin}: ${RETIRED_GEMINI_HINT}`, cause: 'install' };
  const v = await probeCli(GEMINI_CLI, bin, ['--version'], { timeout: timeoutMs });
  if (v.refusal) return { refusal: v.refusal };
  const version = /(\d+\.\d+\.\d+)/.exec(`${v.stdout}\n${v.stderr}`)?.[1];
  if (v.code !== 0 || !version) return { refusal: `could not ask ${bin} its version${v.message ? ` (${v.message})` : ''}` };
  if (isOlderAgyVersion(version, AGY_CHAT_MIN_VERSION)) return { refusal: `this ${bin} is ${version}; a chat needs Antigravity (AGY) ${AGY_CHAT_MIN_VERSION} or newer; update it` };
  const shared = agyUserMcpRefusal({ home });
  return shared ? { refusal: shared } : {};
}

export const geminiChat = makeChatDescriptor({
  engine: 'gemini',
  lockdown: () => null,
  bin: geminiDefaultBin,
  askSupport: (o, impl = geminiAskSupport) => impl(o),
  resumeNotFound: (err) => GEMINI_RESUME_NOT_FOUND_RE.test(String((err && err.message) || err || '')),
  selfTest: (o, impl = geminiChatSelfTest) => impl({ bin: geminiDefaultBin(), runTurn: runGeminiProcess, metaTools: AGY_ASK_LOCKDOWN.metaTools, ...o }),
  metaTools: AGY_ASK_LOCKDOWN.metaTools,
  ownFolder: true,
  titles: false,
  suggestionModel: null,
  freshSession: true,
  signIn: () => ['GEMINI_', 'GOOGLE_', 'AGY_', 'ANTIGRAVITY_'],
});
