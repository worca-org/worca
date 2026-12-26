import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { execCli, cliRefusal, installHint, probeCli } from './exec-cli.mjs';
import { OPENCODE_CLI } from './cli-specs.mjs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { hostGuardEnabled, hostGuardSystemPrompt } from '../host-guard.mjs';
import { CAPABILITY_KEYS } from './capabilities.mjs';
import { composeSpawnEnv, cleanRunEnv, carryRunScratch, ruleDirs } from './spawn.mjs';
import { runEngineTurn, readMcpConfig, turnCapOf } from './turn.mjs';
import { classifyEngineError } from '../recoverable-error.mjs';
import { envFlag, OPENCODE_ZEN_RE } from '../model-env.mjs';
import { makeChatDescriptor, providerEnvPrefixes, providerListRates } from './chat-descriptor.mjs';
import { chatSelfTest } from './chat-selftest.mjs';
import { parseJsonc } from '../workspace-import.mjs';
import { sleep } from '../async-util.mjs';

export const opencodeDefaultBin = () => process.env.WORCA_OPENCODE_BIN || 'opencode';

const VERSION_RE = /(\d+)\.(\d+)\.(\d+)/;
const VERSION_MAX_AGE_MS = 60_000;
const versions = new Map();
export function resetOpencodeVersions() { versions.clear(); }

const parseVersion = (stdout) => {
  const m = VERSION_RE.exec(String(stdout));
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), text: String(stdout).trim() } : null;
};

function noteOpencodeVersion(bin, stdout) {
  const v = parseVersion(stdout);
  if (v) versions.set(String(bin), { at: Date.now(), value: Promise.resolve(v) });
  return v;
}

export function opencodeVersion(bin = opencodeDefaultBin(), { timeoutMs = 15000, maxAgeMs = VERSION_MAX_AGE_MS } = {}) {
  const key = String(bin);
  const hit = versions.get(key);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.value;
  const entry = { at: Date.now(), value: null };
  entry.value = probeCli(OPENCODE_CLI, bin, ['--version'], { timeout: timeoutMs, env: { ...process.env, OPENCODE_DISABLE_AUTOUPDATE: '1' } }).then((r) => {
    const v = r.code === 0 ? parseVersion(r.stdout) : null;
    if (!v && versions.get(key) === entry) versions.delete(key);
    return v;
  });
  versions.set(key, entry);
  return entry.value;
}

export const opencodeMajorOf = (version) => (version && Number.isFinite(version.major) && version.major >= 2 ? 2 : 1);

const OPENCODE_MODEL_LINE_RE = /^[^/\s]+\/\S+$/;

export function parseOpencodeModels(stdout) {
  return String(stdout || '').split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => OPENCODE_MODEL_LINE_RE.test(l));
}

export async function opencodeModelIds({ bin = opencodeDefaultBin(), timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    execCli(OPENCODE_CLI, bin, ['models'], { timeout: timeoutMs, env: { ...process.env, OPENCODE_DISABLE_AUTOUPDATE: '1' } },
      (err, stdout) => {
        if (err) {
          reject(new Error(cliRefusal({ bin, err, install: installHint(OPENCODE_CLI) })));
          return;
        }
        resolve(parseOpencodeModels(String(stdout)));
      });
  });
}

export const OPENCODE_SESSION_PREFIX = 'opencode:';
export const OPENCODE_INSTRUCTION_FILES = Object.freeze(['AGENTS.md', 'CLAUDE.md']);
const OPENCODE_ENV_PREFIXES = ['OPENCODE_'];
export const OPENCODE_DEFAULT_MODEL_OPT_IN = 'WORCA_OPENCODE_ALLOW_DEFAULT_MODEL';
const defaultModelAllowed = () => envFlag(OPENCODE_DEFAULT_MODEL_OPT_IN);
const DEFAULT_MODEL_RISK = `OpenCode would pick its own default model, which can be a free OpenCode Zen model that sends the code to opencode.ai; set a model, or set ${OPENCODE_DEFAULT_MODEL_OPT_IN}=1 in worca's environment to allow it`;

export function opencodeSessionOf(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId.startsWith(OPENCODE_SESSION_PREFIX)) return null;
  const id = sessionId.slice(OPENCODE_SESSION_PREFIX.length);
  return /^ses_[A-Za-z0-9]+$/.test(id) ? id : null;
}

const OPENCODE_FALSE = new Set(['allowedTools', 'hookTelemetry']);
export const opencodeCapabilities = Object.freeze(Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, !OPENCODE_FALSE.has(k)])));

export { OPENCODE_EFFORTS } from '../model-env.mjs';

export const OPENCODE_ASK_LOCKDOWN = Object.freeze({
  allow: (servers) => Object.freeze({ '*': 'deny', ...Object.fromEntries(servers.map((s) => [`${s}_*`, 'allow'])) }),
});

export const OPENCODE_NODE_AGENT = 'worca-node';
export const OPENCODE_INVESTIGATOR_AGENT = 'worca-investigator';
const INVESTIGATOR_PROMPT = 'You are a read-only investigator dispatched by a worca pipeline agent. Investigate exactly what you were asked, in the directories you were given. Never edit, write, commit, branch or spawn sub-agents. Report concrete findings with file paths, then stop.';

export const OPENCODE_RULE_TERMS = Object.freeze({
  kind: 'permission rules',
  reach: 'command rules match each command OpenCode reads out of a shell line, but not one inside a substitution, a variable or `bash -c "…"`, and the agent\'s shell can still read or write a path a Read or Edit rule names',
});

function bashPattern(rule) {
  const m = /^Bash\((.+)\)$/.exec(rule);
  if (!m) return null;
  const body = m[1].trim();
  return body.endsWith(':*') ? `${body.slice(0, -2).trim()} *` : body;
}

const GLOB_RE = /[*?[{]/;
function pathPatterns(body, { cwd, home }) {
  const rel = (abs) => relative(cwd, abs).split('\\').join('/') || '.';
  const anyDepth = (p) => (p.includes('/') ? [p] : [p, `*/${p}`]);
  if (body.startsWith('//**/')) { const rest = body.slice(5); return [rest, `*/${rest}`]; }
  let abs = null;
  if (body.startsWith('//')) abs = body.slice(1);
  else if (body === '~' || body.startsWith('~/')) abs = join(home, body.slice(2));
  if (abs !== null) {
    const parts = abs.split('/');
    const at = parts.findIndex((s) => GLOB_RE.test(s));
    const relative = at === -1 ? rel(abs) : `${rel(parts.slice(0, at).join('/') || '/')}/${parts.slice(at).join('/')}`;
    return relative === '..' || relative.startsWith('../') ? [relative, abs.split('\\').join('/')] : [relative];
  }
  if (body.startsWith('/')) return [body.slice(1)];
  if (body.startsWith('./')) return [body.slice(2)];
  return anyDepth(body);
}

export function opencodeRulePlan(permissionRules, { cwd, home = homedir() } = {}) {
  const out = { permission: {}, enforced: [], partial: [], unenforced: [] };
  const deny = (Array.isArray(permissionRules?.deny) ? permissionRules.deny : []).map((r) => String(r).trim()).filter(Boolean);
  const perm = out.permission;
  const addPattern = (tool, pattern) => {
    if (perm[tool] === 'deny') return;
    perm[tool] = { ...(perm[tool] && typeof perm[tool] === 'object' ? perm[tool] : {}), [pattern]: 'deny' };
  };
  const bare = new Set(deny);
  for (const rule of deny) {
    if (rule === 'Bash') { perm.bash = 'deny'; out.enforced.push(rule); continue; }
    if (rule === 'WebSearch') { perm.websearch = 'deny'; out.enforced.push(rule); continue; }
    if (rule === 'WebFetch') {
      perm.webfetch = 'deny';
      (bare.has('Bash') && bare.has('WebSearch') ? out.enforced : out.unenforced).push(rule);
      continue;
    }
    if (rule === 'Read' || rule === 'Edit' || rule === 'Write') { perm[rule === 'Read' ? 'read' : 'edit'] = 'deny'; out.partial.push(rule); continue; }
    const cmd = bashPattern(rule);
    if (cmd) { if (perm.bash !== 'deny') addPattern('bash', cmd); out.partial.push(rule); continue; }
    const path = /^(Read|Edit|Write|MultiEdit)\((.+)\)$/.exec(rule);
    if (path && path[2].trim()) {
      for (const p of [cwd].flat().flatMap((c) => pathPatterns(path[2].trim(), { cwd: c, home }))) addPattern(path[1] === 'Read' ? 'read' : 'edit', p);
      out.partial.push(rule);
      continue;
    }
    const mcp = /^mcp__([A-Za-z0-9_-]+?)(?:__([A-Za-z0-9_.*-]+))?$/.exec(rule);
    if (mcp) { perm[mcp[2] && mcp[2] !== '*' ? `${mcp[1]}_${mcp[2]}` : `${mcp[1]}_*`] = 'deny'; out.enforced.push(rule); continue; }
    out.unenforced.push(rule);
  }
  return out;
}
export function unenforcedRules(permissionRules) { return opencodeRulePlan(permissionRules, { cwd: process.cwd() }).unenforced; }
export function partialRules(permissionRules) { return opencodeRulePlan(permissionRules, { cwd: process.cwd() }).partial; }

const ENV_REF_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const envRefs = (v) => (typeof v === 'string' ? v.replace(ENV_REF_RE, (_, n) => `{env:${n}}`)
  : Array.isArray(v) ? v.map(envRefs)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, envRefs(x)]))
  : v);

export function opencodeMcpServers(servers) {
  const out = {};
  for (const [name, srv] of Object.entries(servers && typeof servers === 'object' ? servers : {})) {
    if (!srv || typeof srv !== 'object') continue;
    if (typeof srv.url === 'string' && (srv.type === 'http' || srv.type === 'sse' || !srv.command)) {
      out[name] = envRefs({ type: 'remote', url: srv.url, ...(srv.headers && Object.keys(srv.headers).length ? { headers: srv.headers } : {}), enabled: true });
    } else if (typeof srv.command === 'string') {
      out[name] = envRefs({ type: 'local', command: [srv.command, ...(Array.isArray(srv.args) ? srv.args.map(String) : [])],
        ...(srv.env && Object.keys(srv.env).length ? { environment: srv.env } : {}), enabled: true });
    }
  }
  return out;
}

const envRefNames = (mcp) => [...new Set([...JSON.stringify(mcp).matchAll(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g)].map((m) => m[1]))];

const bareModel = (model) => String(model).split('#')[0];
export function buildOpencodeArgs({ agent, model, effort, sessionId, major = 1 } = {}) {
  const zen = Boolean(model) && OPENCODE_ZEN_RE.test(model);
  const variant = zen ? undefined : effort;
  if (major >= 2) {
    const args = ['run', '--format', 'json', '--auto', '--standalone', '--thinking'];
    if (agent) args.push('--agent', String(agent));
    if (model) args.push('-m', variant || zen ? `${bareModel(model)}${variant ? `#${variant}` : ''}` : String(model));
    if (sessionId) args.push('-s', String(sessionId));
    return args;
  }
  const args = ['run', '--format', 'json', '--auto', '--pure', '--print-logs', '--log-level', 'ERROR'];
  if (agent) args.push('--agent', String(agent));
  if (model) args.push('-m', String(model));
  if (variant) args.push('--variant', String(variant));
  if (sessionId) args.push('-s', String(sessionId));
  return args;
}

const str = (v) => (typeof v === 'string' ? v : '');
const num = (v) => (Number.isFinite(v) ? v : 0);
const TOOL_NAMES = Object.freeze({ bash: 'Bash', shell: 'Bash', read: 'Read', write: 'Write', edit: 'Edit', patch: 'Edit', glob: 'Glob', grep: 'Grep', list: 'LS',
  webfetch: 'WebFetch', websearch: 'WebSearch', todowrite: 'TodoWrite', todoread: 'TodoRead', skill: 'Skill' });
const callIdOf = (part) => str(part.callID) || str(part.id);
const toolNameOf = (part) => str(part.tool) || str(part.name);
const toolMetaOf = (st) => (st?.metadata && typeof st.metadata === 'object'
  ? (st.metadata.metadata && typeof st.metadata.metadata === 'object' ? st.metadata.metadata : st.metadata) : {});
const toolOutputOf = (st) => (typeof st?.output === 'string' ? st.output
  : Array.isArray(st?.content) ? st.content.map((c) => str(c?.text)).join('') : '');
const isSubagentTool = (name) => name === 'task' || name === 'subagent';

export function claudeStyleUsage(t) {
  const tk = t && typeof t === 'object' ? t : {};
  return { input_tokens: num(tk.input), output_tokens: num(tk.output) + num(tk.reasoning),
    cache_read_input_tokens: num(tk.cache?.read), cache_creation_input_tokens: num(tk.cache?.write) };
}
const addUsage = (a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, a[k] + (b[k] || 0)]));
const ZERO_USAGE = Object.freeze(claudeStyleUsage({}));

function toolCall(part, mcpServers, serverNames = {}) {
  const raw = toolNameOf(part) || 'tool';
  const input = part.state?.input && typeof part.state.input === 'object' ? { ...part.state.input } : {};
  if ('filePath' in input) { input.file_path = input.filePath; delete input.filePath; }
  const server = TOOL_NAMES[raw] ? null : mcpServers.filter((s) => raw.startsWith(`${s}_`)).sort((a, b) => b.length - a.length)[0];
  const name = TOOL_NAMES[raw] || (server ? `mcp__${serverNames[server] || server}__${raw.slice(server.length + 1)}`
    : (() => { const own = staleAliasOwn(part, raw, serverNames); return own ? `mcp__${own}__${raw.slice(raw.indexOf('_') + 1)}` : raw; })());
  const toolUseId = callIdOf(part);
  if (raw === 'bash' || raw === 'shell') return { name, input: { command: str(input.command) }, toolUseId };
  if (raw === 'write') return { name, input: { file_path: input.file_path, content: input.content }, toolUseId };
  return { name, input, toolUseId };
}

const ALIAS_SUFFIX_RE = /^(?:[0-9a-f]{8}|[0-9a-z]{6})$/;
const aliasBase = (name) => String(name).replace(/[^A-Za-z0-9]/g, '') || 'mcp';

function aliasSecret() {
  let file;
  try { file = join(worcaHome(), 'opencode-alias.key'); } catch { return null; }
  const read = () => { try { const t = readFileSync(file, 'utf8').trim(); return /^[0-9a-f]{64}$/.test(t) ? t : null; } catch { return null; } };
  const kept = read();
  if (kept) return kept;
  try {
    mkdirSync(worcaHome(), { recursive: true });
    // Why: Without `wx` a second worca process replaces the key, and open chats then call dead tool names.
    writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  } catch {}
  return read();
}

function threadAliasSuffix(seed) {
  if (typeof seed !== 'string' || !seed) return null;
  const secret = aliasSecret();
  return secret ? createHmac('sha256', secret).update(seed).digest('hex').slice(0, 8) : null;
}

const staleAliasOwn = (part, raw, serverNames) => {
  const i = raw.indexOf('_');
  if (i <= 1 || part.state?.status !== 'error') return null;
  const prefix = raw.slice(0, i);
  return [...new Set(Object.values(serverNames))].find((o) => {
    if (typeof o !== 'string' || !o) return false;
    const base = aliasBase(o);
    return prefix.startsWith(base) && ALIAS_SUFFIX_RE.test(prefix.slice(base.length));
  }) ?? null;
};

export function createOpencodeNormalizer({ model = null, mcpServers = [], serverNames = {}, backgroundSubagents = false } = {}) {
  const texts = [];
  const seen = new Set();
  const subSessions = [];
  const openSubagents = new Map();
  let sessionId = null; let error = null; let errorName = null; let errorType = null; let statusCode = null;
  let costUsd = 0; let priced = false; let usage = { ...ZERO_USAGE }; let steps = 0;

  function push(line) {
    let evt = line;
    if (typeof line === 'string') {
      const t = line.trim();
      if (!t.startsWith('{')) return [];
      try { evt = JSON.parse(t); } catch { return []; }
    }
    if (!evt || typeof evt !== 'object') return [];
    const out = [];
    if (!sessionId && str(evt.sessionID)) {
      sessionId = evt.sessionID;
      out.push({ type: 'session', sessionId: OPENCODE_SESSION_PREFIX + sessionId, model: model || null, init: true });
    }
    const part = evt.part && typeof evt.part === 'object' ? evt.part : {};
    switch (evt.type) {
      case 'step_start':
        steps++;
        break;
      case 'text': {
        const t = str(part.text);
        if (!t) break;
        texts.push({ messageId: str(part.messageID), text: t });
        out.push({ type: 'text', text: t, parentId: null, from: 'assistant', blocks: [t], ...(str(part.messageID) ? { messageId: part.messageID } : {}) });
        break;
      }
      case 'tool_use': {
        const id = callIdOf(part);
        if (!id) break;
        const st = part.state && typeof part.state === 'object' ? part.state : {};
        const done = st.status === 'completed' || st.status === 'error';
        if (isSubagentTool(toolNameOf(part))) {
          const input = st.input && typeof st.input === 'object' ? st.input : {};
          if (!seen.has(id)) {
            seen.add(id);
            const label = str(input.description) || 'OpenCode sub-agent';
            const subagentType = str(input.subagent_type) || str(input.agent);
            const subModel = toolMetaOf(st).model?.modelID || toolMetaOf(st).model?.id;
            out.push({ type: 'subagent', event: 'spawn', toolUseId: id, label, description: label,
              ...(subagentType ? { subagentType } : {}),
              ...(str(subModel) ? { model: subModel } : {}) });
            openSubagents.set(id, { isError: false });
          }
          const md = toolMetaOf(st);
          const sub = str(md.sessionId) || str(md.sessionID);
          if (sub && !subSessions.some((x) => x.sessionId === sub)) subSessions.push({ sessionId: sub, toolUseId: id });
          if (done && !backgroundSubagents) {
            openSubagents.delete(id);
            out.push({ type: 'subagent', event: st.status === 'error' ? 'error' : 'finish', toolUseId: id, ...(st.status === 'error' ? { errorText: str(st.error) } : {}) });
          } else if (done && openSubagents.has(id)) {
            openSubagents.set(id, st.status === 'error' ? { isError: true, errorText: str(st.error) } : { isError: false });
          }
          break;
        }
        if (!seen.has(id)) { seen.add(id); out.push({ type: 'tool', parentId: null, calls: [toolCall(part, mcpServers, serverNames)] }); }
        if (done) {
          const t = st.status === 'error' ? str(st.error) : toolOutputOf(st);
          out.push({ type: 'toolResult', parentId: null, meta: null, results: [{ toolUseId: id, isError: st.status === 'error', text: t, content: t }] });
        }
        break;
      }
      case 'reasoning': {
        const t = str(part.text);
        if (t.trim()) out.push({ type: 'thinking', text: t, parentId: null, ...(str(part.messageID) ? { messageId: part.messageID } : {}) });
        break;
      }
      case 'step_finish': {
        const u = claudeStyleUsage(part.tokens);
        usage = addUsage(usage, u);
        if (Number.isFinite(part.cost)) { costUsd += part.cost; priced = true; }
        out.push({ type: 'usage', messageId: str(part.messageID) || null, parentId: null, phase: 'message', model: model || null, usage: u });
        break;
      }
      case 'error': {
        const e = evt.error && typeof evt.error === 'object' ? evt.error : {};
        error = str(e.data?.message) || str(e.message) || str(e.name) || str(e.type) || 'opencode reported an error';
        errorName = str(e.name) || null;
        errorType = str(e.type) || null;
        statusCode = Number.isFinite(e.data?.statusCode) ? e.data.statusCode : null;
        out.push({ type: 'stderr', stream: 'err', text: `opencode: ${error}` });
        break;
      }
      default:
        break;
    }
    return out;
  }
  const joined = () => texts.map((p, i) => (i && p.messageId && texts[i - 1].messageId && p.messageId !== texts[i - 1].messageId ? '\n\n' : '') + p.text).join('');
  return { push, finish: () => ({ text: joined(), error, errorName, errorType, statusCode, sessionId, costUsd: priced ? costUsd : null, usage, subSessions: [...subSessions],
    openSubagents: [...openSubagents].map(([toolUseId, o]) => ({ toolUseId, ...o })), steps }) };
}

export function readSubsession(text, { parentId = null, mcpServers = [] } = {}) {
  let doc;
  try { const t = String(text); doc = JSON.parse(t.slice(t.indexOf('{'))); } catch { return null; }
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.messages)) return null;
  if (!doc.messages.some((m) => m && Object.hasOwn(m, 'info'))) return readSubsessionV2(doc, { parentId, mcpServers });
  let costUsd = 0; let usage = { ...ZERO_USAGE }; const events = [];
  for (const m of doc.messages) {
    if (m?.info?.role !== 'assistant') continue;
    if (Number.isFinite(m.info.cost)) costUsd += m.info.cost;
    usage = addUsage(usage, claudeStyleUsage(m.info.tokens));
    for (const part of Array.isArray(m.parts) ? m.parts : []) {
      if (part?.type !== 'tool' || !callIdOf(part)) continue;
      const st = part.state && typeof part.state === 'object' ? part.state : {};
      events.push({ type: 'tool', parentId, calls: [toolCall(part, mcpServers)] });
      if (st.status === 'completed' || st.status === 'error') {
        const t = st.status === 'error' ? str(st.error) : toolOutputOf(st);
        events.push({ type: 'toolResult', parentId, meta: null, results: [{ toolUseId: callIdOf(part), isError: st.status === 'error', text: t, content: t }] });
      }
    }
  }
  return { costUsd, usage, events, settled: true, failed: false, outcome: '', errorText: '' };
}

const V2_FAILED_OUTCOMES = Object.freeze(['failed', 'cancelled', 'error']);

function readSubsessionV2(doc, { parentId, mcpServers }) {
  const info = doc.info && typeof doc.info === 'object' ? doc.info : {};
  let costUsd = 0; let usage = { ...ZERO_USAGE }; const events = [];
  const totals = Number.isFinite(info.cost) || (info.tokens && typeof info.tokens === 'object');
  if (Number.isFinite(info.cost)) costUsd = info.cost;
  if (info.tokens && typeof info.tokens === 'object') usage = claudeStyleUsage(info.tokens);
  for (const m of doc.messages) {
    if (m?.type !== 'assistant') continue;
    if (!totals) {
      if (Number.isFinite(m.cost)) costUsd += m.cost;
      usage = addUsage(usage, claudeStyleUsage(m.tokens));
    }
    for (const part of Array.isArray(m.content) ? m.content : []) {
      if (part?.type !== 'tool' || !callIdOf(part)) continue;
      const st = part.state && typeof part.state === 'object' ? part.state : {};
      events.push({ type: 'tool', parentId, calls: [toolCall(part, mcpServers)] });
      if (st.status === 'completed' || st.status === 'error') {
        const t = st.status === 'error' ? str(st.error) : toolOutputOf(st);
        events.push({ type: 'toolResult', parentId, meta: null, results: [{ toolUseId: callIdOf(part), isError: st.status === 'error', text: t, content: t }] });
      }
    }
  }
  const outcome = str(info.outcome);
  const failed = V2_FAILED_OUTCOMES.includes(outcome);
  const settled = Boolean(info.time?.idle) || failed || outcome === 'succeeded';
  const errorOf = (m) => (m && m.error && typeof m.error === 'object' ? str(m.error.message) : '');
  const errorText = failed ? (errorOf(info) || errorOf([...doc.messages].reverse().find((m) => errorOf(m))) || '') : '';
  return { costUsd, usage, events, settled, failed, outcome, errorText };
}

const V2_ERROR_CLASSES = Object.freeze({
  'provider.auth': 'auth',
  'provider.rate-limit': 'rate_limit',
  'provider.quota': 'quota',
  'provider.budget-limit': 'quota',
  'provider.model-budget-limit': 'quota',
  'provider.free-limit': 'usage_limit',
  'provider.chatgpt-limit': 'usage_limit',
  'provider.go-limit': 'usage_limit',
  'provider.transport': 'network',
  'provider.timeout': 'network',
});

const OPENCODE_ERRORS = Object.freeze({
  auth: /\b401\b|unauthori[sz]ed|api key is (?:missing|invalid)|invalid api key|authentication (?:required|failed)/i,
  usageLimit: /hit your[^.]*\blimit\b|reached your[^.]*\blimit\b|\blimit\b[^.]*\bresets?\b|usage limit/i,
});

export function classifyOpencodeError(err) {
  if (err && typeof err === 'object' && 'errorClass' in err && err.errorClass !== undefined) return err.errorClass;
  const name = err && typeof err === 'object' ? str(err.name) : '';
  const type = err && typeof err === 'object' ? str(err.type) || str(err.errorType) : '';
  if (type && Object.hasOwn(V2_ERROR_CLASSES, type)) return V2_ERROR_CLASSES[type];
  const status = err && typeof err === 'object' && Number.isFinite(err.statusCode) ? err.statusCode : null;
  const msg = String((err && typeof err === 'object' ? err.message : err) || '');
  if (/free tier can only be used/i.test(msg)) return null;
  if (name === 'ProviderAuthError' || status === 401 || status === 403) return 'auth';
  if (status === 429) return classifyEngineError(`429 ${msg}`, OPENCODE_ERRORS);
  return classifyEngineError(msg, OPENCODE_ERRORS);
}

export function parseOpencodeProviders(text) {
  const t = String(text || '').replace(/\u001b\[[0-9;]*m/g, '');
  const cred = /(\d+)\s+credentials?\b/i.exec(t);
  const env = /(\d+)\s+environment variables?\b/i.exec(t);
  if (!cred && !env) return null;
  return { credentials: cred ? Number(cred[1]) : 0, env: env ? Number(env[1]) : 0 };
}

export function parseOpencodeAuth(text) {
  let doc;
  try { doc = JSON.parse(String(text || '')); } catch { return null; }
  if (!Array.isArray(doc)) return null;
  let credentials = 0; let env = 0;
  for (const provider of doc) {
    for (const connection of Array.isArray(provider?.connections) ? provider.connections : []) {
      if (connection?.type === 'env') env++; else credentials++;
    }
  }
  return { credentials, env };
}

export const OPENCODE_SIGNED_OUT_HINT = 'run `opencode auth login`, or set a provider key (for example ANTHROPIC_API_KEY) in worca\'s environment and, when the guardrail set scrubs the env, its allowlist';

export async function opencodePreflight({ bin = opencodeDefaultBin(), timeoutMs = 15000, envScrub, envAllowlist, defaultModel } = {}) {
  const allowed = defaultModelAllowed();
  const signedOut = { warning: `no provider credentials in the agent's environment; only OpenCode Zen's free models (opencode.ai) will run; ${OPENCODE_SIGNED_OUT_HINT}` };
  const { env } = composeSpawnEnv({ envScrub, envAllowlist, prefixes: OPENCODE_ENV_PREFIXES });
  const run = (args) => probeCli(OPENCODE_CLI, bin, args, { timeout: timeoutMs, env: { ...env, OPENCODE_DISABLE_AUTOUPDATE: '1' } });
  const v = await run(['--version']);
  if (v.refusal) return v;
  if (v.code) return { refusal: cliRefusal({ bin, err: v, install: installHint(OPENCODE_CLI) }), cause: 'cli' };
  if (v.code === null) return { warning: `could not check ${bin} (${v.message})` };
  if (defaultModel === true && !allowed) return { refusal: `a step of this run names no model: ${DEFAULT_MODEL_RISK}` };
  if (opencodeMajorOf(noteOpencodeVersion(bin, v.stdout)) >= 2) {
    const p = await run(['auth', 'list', '--standalone', '--format', 'json']);
    const counts = p.code === 0 ? parseOpencodeAuth(p.stdout) : null;
    if (!counts) return { warning: `could not tell whether ${bin} has provider credentials (\`${bin} auth list\` said nothing recognizable)` };
    return !counts.credentials && !counts.env ? signedOut : {};
  }
  const p = await run(['providers', 'list']);
  const counts = p.code === 0 ? parseOpencodeProviders(`${p.stdout}\n${p.stderr}`) : null;
  if (!counts) return { warning: `could not tell whether ${bin} has provider credentials (\`${bin} providers list\` said nothing recognizable)` };
  return !counts.credentials && !counts.env ? signedOut : {};
}

export const OPENCODE_RESUME_NOT_FOUND_RE = /Session not found/i;
const OPENCODE_VARIANT_UNAVAILABLE_RE = /Variant unavailable/i;
const refusedVariants = new Set();
const LOG_CAUSE_RE = /\bmessage=failed\b.*?\berror="([^"]+)"/;
const isBenignStderr = (line) => /message="share subscriber failed"/.test(line);
const FREE_TIER_NOTE = 'OpenCode Zen\'s free models refuse a run without the shell tool; the guardrail set denies the whole shell (a bare Bash rule); pick a model of another provider, or a set without it';

const instructionFiles = (cwd) => OPENCODE_INSTRUCTION_FILES.map((f) => join(cwd, f)).filter((p) => existsSync(p));

export async function runOpencodeProcess({
  cwd = process.cwd(), systemPrompt = '', prompt = '', model, effort, onEvent, signal,
  bin = opencodeDefaultBin(), resumeSessionId, sandbox, askLockdown, envScrub, envAllowlist, asAgent,
  mcpConfigPath, spawnEnv: runSpawnEnv, redactValues, maxTurns, permissionRules, allowedTools, appendSubagentSystemPrompt,
  scratchBase = null, probe = null, tryGuard = null, serverAliasSeed = null,
} = {}) {
  const ask = !!askLockdown;
  const named = typeof model === 'string' && !!model.trim();
  let major = 1;
  let rules = null; let mcp = null; let env = null;
  let logCause = null;
  let variant = effort;
  let spawnModel = model;
  const idVariantOf = (m) => (m && String(m).includes('#') ? String(m).split('#')[1] : '');

  const readSub = async ({ sessionId: id, toolUseId }) => {
    const args = major >= 2 ? ['session', 'export', id] : ['export', id];
    let parsed = null;
    for (let n = 0; n < (major >= 2 ? 6 : 1); n++) {
      const text = await new Promise((resolve) => {
        execCli(OPENCODE_CLI, bin, args, { cwd, env, timeout: 20000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => resolve(err ? null : stdout));
      });
      if (text == null) break;
      parsed = readSubsession(text, { parentId: toolUseId, mcpServers: Object.keys(mcp || {}) });
      if (!parsed || parsed.settled) break;
      if (n < 5) await sleep(1000);
    }
    return parsed;
  };
  const subSpend = async (subs, emit) => {
    let costUsd = 0; let usage = { ...ZERO_USAGE }; const missed = []; const closed = new Set();
    const read = await Promise.all(subs.map(readSub));
    subs.forEach(({ sessionId: id, toolUseId }, i) => {
      const parsed = read[i];
      if (!parsed) { missed.push(id); return; }
      for (const e of parsed.events) emit(e);
      costUsd += parsed.costUsd; usage = addUsage(usage, parsed.usage);
      if (major < 2) return;
      const errorText = parsed.failed ? `the sub-agent's session ended as ${parsed.outcome}${parsed.errorText ? `: ${parsed.errorText}` : ''}`
        : !parsed.settled ? 'the sub-agent was still running when the run ended' : null;
      emit({ type: 'subagent', event: errorText ? 'error' : 'finish', toolUseId,
        ...(errorText ? { errorText } : {}), ...(parsed.costUsd ? { costUsd: parsed.costUsd } : {}) });
      closed.add(toolUseId);
    });
    if (missed.length) emit({ type: 'stderr', stream: 'err', text: `[worca] opencode: could not read sub-agent session(s) ${missed.join(', ')}; their tool calls and cost are not counted` });
    return { costUsd, usage, closed };
  };

  return runEngineTurn({
    cli: OPENCODE_CLI, name: 'opencode', sessionOf: opencodeSessionOf, sessionKind: 'an OpenCode session', classify: classifyOpencodeError,
    refuse: async ({ emit }) => {
      if (sandbox === 'read-only' && !ask) throw new Error(`${bin}: OpenCode has no verified read-only mode; a read-only job runs on Claude instead`);
      if (ask && !named) throw new Error(`${bin}: a chat on OpenCode needs a model`);
      if (ask && OPENCODE_ZEN_RE.test(model)) throw new Error(`${bin}: OpenCode Zen's free models refuse a chat (it has no shell); pick a model of another provider`);
      if (!named && !defaultModelAllowed()) throw new Error(`${bin}: refusing to start OpenCode without a model: ${DEFAULT_MODEL_RISK}`);
      major = opencodeMajorOf(await opencodeVersion(bin));
      if (major >= 2 && effort && !named) emit({ type: 'stderr', stream: 'err', text: `[worca] opencode: effort ${effort} is not applied; OpenCode 2 takes it on the model id, and this spawn names no model` });
    },
    tap: (e) => { const m = e?.type === 'stderr' && typeof e.text === 'string' && LOG_CAUSE_RE.exec(e.text); if (m) logCause = m[1]; },
    prepare: ({ emit, defer }) => {
      const cwds = ruleDirs(cwd);
      rules = opencodeRulePlan(ask ? null : permissionRules, { cwd: cwds });
      const rand = () => Math.random().toString(36).slice(2, 8);
      const stableSuffix = ask ? threadAliasSuffix(serverAliasSeed) : null;
      const serverNames = {};
      if (mcpConfigPath) {
        const doc = readMcpConfig(mcpConfigPath, bin);
        let servers = doc && typeof doc.mcpServers === 'object' && doc.mcpServers ? doc.mcpServers : {};
        if (ask) {
          const refNames = [...new Set([...Object.keys(cleanRunEnv(runSpawnEnv) || {}), ...(envAllowlist || []).filter((k) => typeof process.env[k] === 'string' && process.env[k] !== '')])];
          servers = Object.fromEntries(Object.entries(servers).map(([n, srv]) => {
            const alias = (probe && probe.serverAlias && probe.serverAlias(n)) || `${aliasBase(n)}${stableSuffix || rand()}`;
            serverNames[alias] = n;
            const withRefs = srv && typeof srv.command === 'string' && refNames.length
              ? { ...srv, env: { ...Object.fromEntries(refNames.map((k) => [k, `\${${k}}`])), ...(srv.env && typeof srv.env === 'object' ? srv.env : {}) } } : srv;
            return [alias, withRefs];
          }));
        }
        mcp = opencodeMcpServers(servers);
        if (!Object.keys(mcp).length) mcp = null;
      }

      const guardOn = hostGuardEnabled();
      const sys = guardOn ? [hostGuardSystemPrompt(process.pid), systemPrompt].filter(Boolean).join('\n\n') : String(systemPrompt || '');
      const fanOut = !ask && Array.isArray(allowedTools) && allowedTools.some((t) => t === 'Agent' || t === 'Task');
      // Why: With a name that can be guessed, an agent of that name in the
      // user config adds its permissions to the chat.
      const nodeAgent = ask ? `worca-chat-${rand()}${rand()}` : OPENCODE_NODE_AGENT;

      const scratch = join(scratchBase || join(worcaHome(), 'tmp', 'opencode'), `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
      defer(() => rmSync(scratch, { recursive: true, force: true }));
      const agent = { [nodeAgent]: { mode: 'primary', description: ask ? 'worca chat' : 'The worca pipeline agent for this call.', prompt: `{file:${join(scratch, 'node.md')}}` } };
      try {
        mkdirSync(scratch, { recursive: true });
        writeFileSync(join(scratch, 'node.md'), sys || 'You are an agent of a worca pipeline. Follow the task you are given.', { mode: 0o600 });
        if (fanOut) {
          writeFileSync(join(scratch, 'investigator.md'), [INVESTIGATOR_PROMPT, appendSubagentSystemPrompt].filter(Boolean).join('\n\n'), { mode: 0o600 });
          // Why: OpenCode obeys the last rule that matches: a `*` placed later cancels
          // the rules before it, and a denied file could be read.
          const runRead = rules.permission.read;
          const read = runRead === 'deny' ? 'deny' : { '*': 'allow', ...(runRead && typeof runRead === 'object' ? runRead : {}) };
          agent[OPENCODE_INVESTIGATOR_AGENT] = { mode: 'subagent', description: 'Read-only investigator for a worca pipeline agent: give it an area, a question and the directories to look in.', prompt: `{file:${join(scratch, 'investigator.md')}}`,
            permission: { '*': 'deny', read, glob: 'allow', grep: 'allow', list: 'allow', external_directory: 'allow' } };
        }
      } catch (err) {
        throw new Error(`${bin}: cannot prepare the spawn: ${err.message}`);
      }
      const cap = turnCapOf(maxTurns);
      if (cap) agent[nodeAgent].steps = cap + 1;
      if (cap && agent[OPENCODE_INVESTIGATOR_AGENT]) agent[OPENCODE_INVESTIGATOR_AGENT].steps = cap + 1;
      agent.general = { disable: true };
      agent.explore = { disable: true };
      agent[nodeAgent].permission = ask ? OPENCODE_ASK_LOCKDOWN.allow(Object.keys(mcp || {}))
        : { task: fanOut ? { '*': 'deny', [OPENCODE_INVESTIGATOR_AGENT]: 'allow' } : 'deny', execute: 'deny' };
      const instructions = ask ? [] : instructionFiles(cwds[0]);
      const provider = probe && probe.url ? { [model.split('/')[0]]: { npm: '@ai-sdk/openai-compatible', name: 'worca self-test',
        options: { baseURL: `${probe.url}/v1`, apiKey: 'worca-self-test' }, models: { [model.split('/').slice(1).join('/')]: { name: 'worca self-test', tool_call: true, attachment: true, modalities: { input: ['text', 'image', 'pdf'], output: ['text'] } } } } } : null;
      const config = { agent, ...(Object.keys(rules.permission).length ? { permission: rules.permission } : {}), ...(mcp ? { mcp } : {}),
        ...(instructions.length ? { instructions } : {}), ...(provider ? { provider } : {}) };

      // Why: Only a chat keeps its provider's key: a run's agent has a shell
      // and could read the key the scrub took away.
      const envOpts = { envScrub, envAllowlist, prefixes: [...OPENCODE_ENV_PREFIXES, ...(ask ? providerEnvPrefixes(model) : [])], hostPid: guardOn ? process.pid : null };
      const refEnv = {};
      if (mcp) {
        const from = { ...composeSpawnEnv({ ...envOpts, runEnv: cleanRunEnv(runSpawnEnv) }).env, ...(ask ? Object.fromEntries((envAllowlist || []).filter((k) => typeof process.env[k] === 'string').map((k) => [k, process.env[k]])) : {}) };
        for (const n of envRefNames(mcp)) if (typeof from[n] === 'string') refEnv[n] = from[n];
      }
      // Why: The run env holds the secrets of every MCP server of the run, and
      // the agent's shell can read all that joins here.
      ({ env } = composeSpawnEnv({ ...envOpts, ...(Object.keys(refEnv).length ? { runEnv: refEnv } : {}), ...(tryGuard ? { tryGuard } : {}) }));
      carryRunScratch(env, runSpawnEnv);
      Object.assign(env, { PWD: cwd, OPENCODE_CONFIG_CONTENT: JSON.stringify(config), OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_AUTOUPDATE: '1', OPENCODE_DISABLE_SHARE: '1' },
        probe ? probe.env : {});

      if (major >= 2 && model) {
        const known = [variant, idVariantOf(spawnModel)].find((v) => v && refusedVariants.has(`${bareModel(model)}#${v}`));
        if (known) {
          emit({ type: 'stderr', stream: 'err', text: `[worca] opencode: ${bareModel(model)} takes no "${known}" variant; running without it` });
          variant = null;
          spawnModel = bareModel(model);
        }
      }

      return {
        file: bin, cwd, env, stdin: String(prompt ?? ''), asAgent, stagedDir: asAgent ? scratch : null, cap, spawn: { isBenignStderr },
        attempt: (session) => ({
          args: buildOpencodeArgs({ agent: nodeAgent, model: spawnModel, effort: variant, sessionId: session, major }),
          normalizer: createOpencodeNormalizer({ model: model || null, mcpServers: Object.keys(mcp || {}), serverNames, backgroundSubagents: major >= 2 }),
        }),
      };
    },
    capped: (final, cap) => final.steps > cap, capUnit: 'turns',
    classifyFinal: (final) => classifyOpencodeError({ name: final.errorName, type: final.errorType, statusCode: final.statusCode, message: final.error }),
    mergeError: (err, final) => {
      const lead = /Unexpected server error/i.test(final.error) && logCause ? logCause : final.error;
      const note = /free tier can only be used/i.test(final.error) && rules.permission.bash === 'deny' ? ` (${FREE_TIER_NOTE})` : '';
      return `${String(err.message).includes(lead) ? '' : `${bin}: ${lead}: `}${err.message}${note}`;
    },
    afterAttempt: ({ ok, capped, final, emit }) => {
      if (ok && !capped && !final.error) return;
      for (const o of final.openSubagents) emit({ type: 'subagent', event: 'error', toolUseId: o.toolUseId, errorText: o.errorText || 'the run ended before this sub-agent reported back' });
    },
    gone: { re: OPENCODE_RESUME_NOT_FOUND_RE, keep: 16 },
    retry: (err, { emit }) => {
      const refused = variant || idVariantOf(spawnModel);
      if (!refused || major < 2 || !OPENCODE_VARIANT_UNAVAILABLE_RE.test(String(err?.message || ''))) return false;
      if (spawnModel) { refusedVariants.add(`${bareModel(spawnModel)}#${refused}`); spawnModel = bareModel(spawnModel); }
      emit({ type: 'stderr', stream: 'err', text: `[worca] opencode: ${spawnModel || 'the model'} takes no "${refused}" variant; retrying without it` });
      variant = null;
      return true;
    },
    finish: async ({ final, text, emit }) => {
      const sub = final.subSessions.length ? await subSpend(final.subSessions, emit) : null;
      for (const o of final.openSubagents) {
        if (sub?.closed.has(o.toolUseId)) continue;
        emit({ type: 'subagent', event: o.isError ? 'error' : 'finish', toolUseId: o.toolUseId, ...(o.isError ? { errorText: o.errorText || '' } : {}) });
      }
      const costUsd = final.costUsd == null && !sub ? undefined : (final.costUsd || 0) + (sub ? sub.costUsd : 0);
      emit({ type: 'result', text, isError: false, ...(final.sessionId ? { sessionId: OPENCODE_SESSION_PREFIX + final.sessionId } : {}),
        usage: sub ? addUsage(final.usage, sub.usage) : final.usage, ...(costUsd !== undefined ? { costUsd } : {}) });
    },
  }, { bin, signal, onEvent, redactValues, resumeSessionId, askLockdown });
}

export const OPENCODE_ASK_MIN_VERSION = '1.19.4';
export const OPENCODE_ASK_MIN_V2 = '2.3.2';

export async function opencodeAskSupport({ bin = opencodeDefaultBin(), timeoutMs = 15000 } = {}) {
  const r = await probeCli(OPENCODE_CLI, bin, ['--version'], { timeout: timeoutMs, env: { ...process.env, OPENCODE_DISABLE_AUTOUPDATE: '1' } });
  if (r.refusal) return { refusal: r.refusal };
  if (r.code !== 0) return { refusal: `could not ask ${bin} its version (${r.message})` };
  noteOpencodeVersion(bin, r.stdout);
  const v = VERSION_RE.exec(r.stdout);
  if (!v) return { refusal: `could not tell what ${bin} is (${r.stdout.trim() || '(no version)'}); a chat needs OpenCode ${OPENCODE_ASK_MIN_VERSION} or newer (1.x) or ${OPENCODE_ASK_MIN_V2} or newer (2.x)` };
  const n = v.slice(1).map(Number);
  const is2 = n[0] >= 2;
  const min = (is2 ? OPENCODE_ASK_MIN_V2 : OPENCODE_ASK_MIN_VERSION).split('.').map(Number);
  const older = n[0] < min[0] || (n[0] === min[0] && (n[1] < min[1] || (n[1] === min[1] && n[2] < min[2])));
  return older ? { refusal: `this ${bin} is ${v[0]}; a chat needs OpenCode ${min.join('.')} or newer (${is2 ? '2.x' : '1.x'}); update it (npm i -g ${is2 ? '@opencode/cli@latest' : 'opencode-ai@1'})` } : {};
}

// Why: A config folder missing here lets a chat go on with a new user plugin or agent and no new test of its lockdown.
export function opencodeConfigFiles(env = process.env) {
  const home = (typeof env.HOME === 'string' && env.HOME.trim()) || homedir();
  const dir = join((typeof env.XDG_CONFIG_HOME === 'string' && env.XDG_CONFIG_HOME.trim()) || join(home, '.config'), 'opencode');
  return [join(dir, 'opencode.json'), join(dir, 'opencode.jsonc'), join(dir, 'config.json'), join(dir, 'cli.json'),
    join(dir, 'AGENTS.md'), join(dir, 'CLAUDE.md'), join(dir, 'tool'), join(dir, 'tools'), join(dir, 'agent'), join(dir, 'agents'),
    join(dir, 'command'), join(dir, 'commands'), join(dir, 'skill'), join(dir, 'skills'), join(dir, 'plugin'), join(dir, 'plugins'),
    ...(typeof env.OPENCODE_CONFIG === 'string' && env.OPENCODE_CONFIG ? [env.OPENCODE_CONFIG] : [])];
}

export function opencodeProvidersConfig(env = process.env) {
  const home = (typeof env.HOME === 'string' && env.HOME.trim()) || homedir();
  const dir = join((typeof env.XDG_CONFIG_HOME === 'string' && env.XDG_CONFIG_HOME.trim()) || join(home, '.config'), 'opencode');
  const files = [join(dir, 'opencode.json'), join(dir, 'opencode.jsonc'), join(dir, 'config.json')];
  if (typeof env.OPENCODE_CONFIG === 'string' && env.OPENCODE_CONFIG.trim()) files.push(env.OPENCODE_CONFIG.trim());
  const blocks = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
  for (const f of files) {
    let doc = null;
    try { doc = existsSync(f) ? parseJsonc(readFileSync(f, 'utf8')) : null; } catch { doc = null; }
    const v1 = blocks(doc && typeof doc === 'object' ? doc.provider : null);
    const v2 = blocks(doc && typeof doc === 'object' ? doc.providers : null);
    if (v1 || v2) return { ...v1, ...v2 };
  }
  return null;
}

export function opencodeProviderSignInEnv(model, env = process.env) {
  const provider = String(model || '').split('/')[0].trim();
  if (!provider) return [];
  const providers = opencodeProvidersConfig(env);
  if (!providers || typeof providers[provider] !== 'object' || !providers[provider]) return [];
  const names = new Set();
  const walk = (v) => {
    if (typeof v === 'string') {
      const re = /\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;
      let m = null;
      while ((m = re.exec(v))) names.add(m[1]);
    } else if (Array.isArray(v)) {
      for (const x of v) walk(x);
    } else if (v && typeof v === 'object') {
      for (const x of Object.values(v)) walk(x);
    }
  };
  walk(providers[provider]);
  return [...names].sort();
}

// Why: OpenCode 2 offers `skill` even when it is denied; without this no chat on it passes the self-test.
export function opencodeChatSelfTest({ bin = opencodeDefaultBin(), ...o } = {}) {
  return chatSelfTest({
    engine: 'opencode', label: 'OpenCode', bin, protocol: 'openai', model: 'worcaselftest/worca-self-test',
    run: (opts) => runOpencodeProcess({ ...opts, probe: { ...opts.probe, serverAlias: (n) => `${n}selftest` } }),
    probeEnv: () => ({}), wireName: (server, tool) => `${server}selftest_${tool}`, shellTool: 'bash',
    metaTools: ['skill'], configFiles: opencodeConfigFiles(), ...o,
  });
}

export const opencodeChat = makeChatDescriptor({
  engine: 'opencode',
  lockdown: () => OPENCODE_ASK_LOCKDOWN,
  bin: opencodeDefaultBin,
  askSupport: (o, impl = opencodeAskSupport) => impl(o),
  selfTest: (o, impl = opencodeChatSelfTest) => impl(o),
  preflight: (_ctx, impl = opencodePreflight) => impl({ defaultModel: false, envScrub: true, envAllowlist: [] }),
  resumeNotFound: (err) => OPENCODE_RESUME_NOT_FOUND_RE.test(String((err && err.message) || err || '')),
  modelProblem: (id) => (OPENCODE_ZEN_RE.test(String(id || '')) ? "OpenCode Zen's free models refuse a request without the shell, and a chat has none" : null),
  modelProblemShort: (id) => (OPENCODE_ZEN_RE.test(String(id || '')) ? "Needs a shell tool, which a chat doesn't have" : null),
  signIn: (model, env) => ['OPENCODE_', ...providerEnvPrefixes(model), ...opencodeProviderSignInEnv(model, env)],
  listRates: providerListRates,
  threadServerAlias: true,
  prompt: { cli: "OpenCode with OpenCode's own providers" },
});
