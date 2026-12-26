import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { cliRefusal, installHint, probeCli } from './exec-cli.mjs';
import { GOOSE_CLI } from './cli-specs.mjs';
import { join } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { agentIdentityFor } from '../agent-pool.mjs';
import { currentOwner } from '../billing.mjs';
import { hostGuardEnabled, hostGuardSystemPrompt } from '../host-guard.mjs';
import { CAPABILITY_KEYS, mcpProblems } from './capabilities.mjs';
import { composeSpawnEnv, cleanRunEnv, carryRunScratch } from './spawn.mjs';
import { runEngineTurn, readMcpConfig, foldSystemPrompt, turnCapOf } from './turn.mjs';
import { classifyEngineError } from '../recoverable-error.mjs';
import { scopeLauncherEnv } from '../mcp/launch.mjs';
import { expandMcpRefs } from './codex.mjs';
import { ARGV_INLINE_LIMIT } from './claude-argv.mjs';
import { homedir } from 'node:os';
import { makeChatDescriptor, providerEnvPrefixes, providerListRates } from './chat-descriptor.mjs';
import { chatSelfTest } from './chat-selftest.mjs';

export const gooseDefaultBin = () => process.env.WORCA_GOOSE_BIN || 'goose';
export const GOOSE_SESSION_PREFIX = 'goose:';
export const GOOSE_INSTRUCTION_FILES = Object.freeze(['AGENTS.md', '.goosehints']);
const SESSION_NAME_RE = /^worca-[A-Za-z0-9-]+$/;

export function gooseSessionOf(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId.startsWith(GOOSE_SESSION_PREFIX)) return null;
  const name = sessionId.slice(GOOSE_SESSION_PREFIX.length);
  return SESSION_NAME_RE.test(name) ? name : null;
}
const newSessionName = () => `worca-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const GOOSE_FALSE = new Set(['allowedTools', 'subagents', 'hookTelemetry', 'skills', 'permissionRules', 'subagentSystemPrompt', 'turnBudget']);
export const gooseCapabilities = Object.freeze(Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, !GOOSE_FALSE.has(k)])));

export { GOOSE_EFFORTS } from '../model-env.mjs';

export const GOOSE_ASK_LOCKDOWN = Object.freeze({ builtins: Object.freeze([]), metaTools: Object.freeze(['load_skill']) });
export const gooseChatHome = () => join(worcaHome(), 'engines', 'goose', 'chat-home');
export const gooseAgentChatHome = (agentHome) => join(agentHome, '.worca', 'goose-chat-home');
const AGENT_PROVIDER_RE = /(?:^|[-_])acp$|^(?:claude[-_]code|codex|cursor[-_]agent|gemini[-_]cli|copilot|amp|pi)(?:[-_]acp)?$/i;
export function gooseChatModelProblem(id) {
  const m = splitGooseModel(id);
  const provider = m ? m.provider : String(id || '').split('/')[0];
  return provider && AGENT_PROVIDER_RE.test(provider) ? `its provider ${provider} is an agent CLI that runs its own tools, which a chat cannot switch off` : null;
}

export function splitGooseModel(id) {
  const s = typeof id === 'string' ? id.trim() : '';
  const i = s.indexOf('/');
  return i > 0 && i < s.length - 1 ? { provider: s.slice(0, i), model: s.slice(i + 1) } : null;
}

const MCP_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const gooseMcpProblems = (servers) => mcpProblems(servers, { remote: 'refuse', nameRe: MCP_NAME_RE });

export const shWord = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

export function gooseMcpWrappers(servers) {
  const scripts = {};
  const env = {};
  let i = 0;
  for (const [name, srv] of Object.entries(servers && typeof servers === 'object' ? servers : {})) {
    if (!MCP_NAME_RE.test(name) || !srv || typeof srv.command !== 'string') continue;
    i += 1;
    const lines = ['#!/bin/sh', `# worca: MCP server ${name} for goose (engines/goose.mjs)`];
    for (const [k, v] of Object.entries(srv.env && typeof srv.env === 'object' ? srv.env : {})) {
      if (!ENV_NAME_RE.test(k) || typeof v !== 'string') continue;
      const carrier = `WORCAMCP${i}_${k}`;
      env[carrier] = v;
      lines.push(`${k}="$${carrier}"; export ${k}; unset ${carrier}`);
    }
    lines.push(`exec ${[srv.command, ...(Array.isArray(srv.args) ? srv.args : [])].map(shWord).join(' ')}`);
    scripts[name] = `${lines.join('\n')}\n`;
  }
  return { scripts, env };
}

export function gooseMcpDirect(servers) {
  const extensions = [];
  const env = {};
  const seen = new Map();
  for (const [name, srv] of Object.entries(servers && typeof servers === 'object' ? servers : {})) {
    if (!MCP_NAME_RE.test(name) || !srv || typeof srv.command !== 'string') continue;
    for (const [k, v] of Object.entries(srv.env && typeof srv.env === 'object' ? srv.env : {})) {
      if (!ENV_NAME_RE.test(k) || typeof v !== 'string') continue;
      const had = seen.get(k.toUpperCase());
      if (had && had[1] !== v) throw new Error(`MCP servers declare ${had[0]} with different values; on Windows goose hands its servers one shared environment`);
      seen.set(k.toUpperCase(), [k, v]);
      env[k] = v;
    }
    extensions.push([srv.command, ...(Array.isArray(srv.args) ? srv.args : [])].map(shWord).join(' '));
  }
  return { extensions, env };
}

// Why: Linux refuses one argument over 128 KiB and Windows a command line over 32 K characters.
export const GOOSE_ARGV_LIMIT = process.platform === 'win32' ? ARGV_INLINE_LIMIT : 100_000;

export function buildGooseArgs({ model, systemPrompt, sessionName, resume = false, extensions = [], ask = false } = {}) {
  const args = ['run', '-q', '--output-format', 'stream-json', '--no-profile', ...(ask ? [] : ['--with-builtin', 'developer'])];
  const m = splitGooseModel(model);
  if (m) args.push('--provider', m.provider, '--model', m.model);
  if (systemPrompt) args.push('--system', String(systemPrompt));
  for (const w of extensions) args.push('--with-extension', String(w));
  if (resume) args.push('--resume');
  args.push('--name', String(sessionName), '-i', '-');
  return args;
}

const str = (v) => (typeof v === 'string' ? v : '');
const num = (v) => (Number.isFinite(v) ? v : 0);
const TOOL_NAMES = Object.freeze({ shell: 'Bash', write: 'Write', edit: 'Edit', tree: 'LS', read_image: 'Read' });
export const GOOSE_ERROR_PREFIX = 'Ran into this error:';
const MAX_TURNS_TEXT = "I've reached the maximum number of actions";
const NO_COMPLETE = 'goose ended without a completion event';

const ACP_KIND_NAMES = Object.freeze({ execute: 'Bash', read: 'Read', edit: 'Edit', delete: 'Edit', move: 'Edit', search: 'Grep', fetch: 'WebFetch' });

function toolCall(item, mcpServers) {
  const v = item.toolCall?.value && typeof item.toolCall.value === 'object' ? item.toolCall.value : {};
  const raw = str(v.name) || 'tool';
  const input = v.arguments && typeof v.arguments === 'object' ? { ...v.arguments } : {};
  if ('path' in input) { input.file_path = input.path; delete input.path; }
  const server = TOOL_NAMES[raw] ? null : mcpServers.filter((s) => raw.startsWith(`${s}__`)).sort((a, b) => b.length - a.length)[0];
  const acp = item._meta?.['goose.external_dispatch'] === true ? ACP_KIND_NAMES[str(item._meta['goose.acp.kind'])] : null;
  const name = TOOL_NAMES[raw] || (server ? `mcp__${server}__${raw.slice(server.length + 2)}` : acp || raw);
  return { name, input, toolUseId: str(item.id) };
}

function toolResult(item) {
  const r = item.toolResult && typeof item.toolResult === 'object' ? item.toolResult : {};
  if (r.status === 'error') return { isError: true, text: str(r.error) || str(r.error?.message) || JSON.stringify(r.error ?? r) };
  const v = r.value && typeof r.value === 'object' ? r.value : {};
  const text = Array.isArray(v.content) ? v.content.map((c) => str(c?.text)).filter(Boolean).join('\n') : '';
  const code = v.structuredContent?.exit_code;
  return { isError: v.isError === true || (Number.isFinite(code) && code !== 0), text };
}

export function claudeStyleUsage(c) {
  const t = c && typeof c === 'object' ? c : {};
  return { input_tokens: num(t.input_tokens), output_tokens: num(t.output_tokens),
    cache_read_input_tokens: num(t.cache_read_input_tokens), cache_creation_input_tokens: num(t.cache_write_input_tokens) };
}

export function createGooseNormalizer({ model = null, sessionName, mcpServers = [] } = {}) {
  const messages = [];
  let open = null;
  let sessioned = false; let completed = false; let streamError = null;
  let costUsd = null; let usage = null;

  const flush = () => {
    if (!open) return [];
    const t = open.text; const id = open.id;
    open = null;
    if (!t) return [];
    messages.push(t);
    return [{ type: 'text', text: t, parentId: null, from: t.trim().startsWith(GOOSE_ERROR_PREFIX) ? 'cli' : 'assistant', blocks: [t], ...(id ? { messageId: id } : {}) }];
  };
  const texts = () => (open && open.text ? [...messages, open.text] : messages);

  function push(line) {
    let evt = line;
    if (typeof line === 'string') {
      const t = line.trim();
      if (!t.startsWith('{')) return [];
      try { evt = JSON.parse(t); } catch { return []; }
    }
    if (!evt || typeof evt !== 'object') return [];
    const out = [];
    if (!sessioned) { sessioned = true; out.push({ type: 'session', sessionId: GOOSE_SESSION_PREFIX + sessionName, model: model || null, init: true }); }
    if (evt.type === 'message') {
      const msg = evt.message && typeof evt.message === 'object' ? evt.message : {};
      const id = str(msg.id);
      const content = Array.isArray(msg.content) ? msg.content : [];
      if (open && open.id !== id) out.push(...flush());
      for (const item of content) {
        if (!item || typeof item !== 'object') continue;
        if (msg.role === 'assistant' && item.type === 'text') {
          if (!open) open = { id, text: '' };
          open.text += str(item.text);
        } else if (msg.role === 'assistant' && item.type === 'toolRequest' && str(item.id)) {
          out.push(...flush());
          const call = toolCall(item, mcpServers);
          out.push({ type: 'tool', parentId: null, calls: [call] });
          if (item.toolCall?.status === 'error') {
            const t = str(item.toolCall.error) || 'goose could not read this tool call';
            out.push({ type: 'toolResult', parentId: null, meta: null, results: [{ toolUseId: call.toolUseId, isError: true, text: t, content: t }] });
          }
        } else if (msg.role === 'assistant' && item.type === 'thinking' && str(item.thinking).trim()) {
          out.push(...flush());
          out.push({ type: 'thinking', text: item.thinking, parentId: null, ...(id ? { messageId: id } : {}) });
        } else if (msg.role === 'assistant' && item.type === 'redactedThinking') {
          out.push(...flush());
          out.push({ type: 'thinking', text: '', parentId: null, ...(id ? { messageId: id } : {}), redacted: true });
        } else if (msg.role === 'user' && item.type === 'toolResponse' && str(item.id)) {
          const r = toolResult(item);
          out.push({ type: 'toolResult', parentId: null, meta: null, results: [{ toolUseId: item.id, isError: r.isError, text: r.text, content: r.text }] });
        }
      }
      return out;
    }
    if (evt.type === 'complete') {
      out.push(...flush());
      if (completed) return out;
      completed = true;
      usage = claudeStyleUsage(evt);
      if (Number.isFinite(evt.cost_usd)) costUsd = evt.cost_usd;
      out.push({ type: 'usage', messageId: null, parentId: null, phase: 'message', model: model || null, usage, total: true });
      return out;
    }
    if (evt.type === 'error') {
      out.push(...flush());
      const m = evt.message ?? evt.error ?? evt.detail;
      streamError = str(m) || str(m?.message) || 'goose reported an error';
      out.push({ type: 'stderr', stream: 'err', text: `goose: ${streamError}` });
    }
    return out;
  }
  function finish() {
    const all = texts();
    const last = (all.at(-1) || '').trim();
    const error = streamError || (last.startsWith(GOOSE_ERROR_PREFIX) ? last : null) || (completed ? null : NO_COMPLETE);
    return { text: all.join('\n'), error, turnLimit: !error && all.some((m) => m.includes(MAX_TURNS_TEXT)), completed, costUsd, usage };
  }
  const end = () => flush();
  return { push, finish, end };
}

const GOOSE_ERRORS = Object.freeze({
  auth: /\b40[13]\b|unauthori[sz]ed|authentication (?:error|required|failed)|invalid authentication|api key not valid|invalid api key|api key is (?:missing|invalid)|not logged in|please run .*login/i,
  usageLimit: /hit your[^.]*\blimit\b|reached your[^.]*\blimit\b|\blimit\b[^.]*\bresets?\b|usage limit/i,
  quota: /credits? exhausted/i,
  network: /error sending request/i,
});

export function classifyGooseError(err) {
  if (err && typeof err === 'object' && 'errorClass' in err && err.errorClass !== undefined) return err.errorClass;
  return classifyEngineError(String((err && typeof err === 'object' ? err.message : err) || ''), GOOSE_ERRORS);
}

export const GOOSE_SIGNED_OUT_HINT = 'run `goose configure`, or set the provider\'s key (for example GOOGLE_API_KEY or OPENAI_API_KEY) in worca\'s environment';

export async function goosePreflight({ bin = gooseDefaultBin(), timeoutMs = 10000 } = {}) {
  const r = await probeCli(GOOSE_CLI, bin, ['--version'], { timeout: timeoutMs });
  if (r.refusal) return r;
  if (r.code) return { refusal: cliRefusal({ bin, err: r, install: installHint(GOOSE_CLI) }), cause: 'cli' };
  return r.code === null ? { warning: `could not check ${bin} (${r.message})` } : {};
}

export const GOOSE_RESUME_NOT_FOUND_RE = /No session found with name/i;

export async function runGooseProcess({
  cwd = process.cwd(), systemPrompt = '', prompt = '', model, effort, onEvent, signal,
  bin = gooseDefaultBin(), resumeSessionId, sandbox, askLockdown, envScrub, envAllowlist, asAgent,
  mcpConfigPath, spawnEnv: runSpawnEnv, redactValues, maxTurns, scratchBase = null, platform = process.platform, probe = null,
  chatHome = null, tryGuard = null,
} = {}) {
  const ask = !!askLockdown;
  const failureOf = (final) => (final.error && final.error !== NO_COMPLETE ? final.error : '');
  let sessionName = null;
  return runEngineTurn({
    cli: GOOSE_CLI, name: 'goose', sessionOf: gooseSessionOf, sessionKind: 'a Goose session', classify: classifyGooseError,
    refuse: () => {
      if (sandbox === 'read-only' && !ask) throw new Error(`${bin}: Goose has no verified read-only mode; a read-only job runs on Claude instead`);
      if (ask && platform === 'win32') throw new Error(`${bin}: a chat on Goose is not verified on Windows`);
      if (ask && gooseChatModelProblem(model)) throw new Error(`${bin}: ${model} cannot run a chat on Goose: ${gooseChatModelProblem(model)}`);
    },
    gone: { re: GOOSE_RESUME_NOT_FOUND_RE, keep: 24 },
    errorDetail: failureOf,
    mergeError: (err, final) => (failureOf(final) ? `${bin}: ${final.error}: ${err.message}` : null),
    afterAttempt: ({ ok, normalizer, take }) => { if (ok) for (const e of normalizer.end()) take(e); },
    prepare: ({ emit, defer }) => {
      const agentId = ask && asAgent ? agentIdentityFor(currentOwner()) : null;
      const home = chatHome || (agentId ? gooseAgentChatHome(agentId.home) : gooseChatHome());
      const realHome = agentId ? agentId.home : (process.env.HOME || homedir());

      const guardOn = hostGuardEnabled();
      // Why: A run's agent has a shell and could read a provider key, so only a chat gets those variables.
      // Why: With the key scrub on, a provider prefix here would hand the provider's key to a
      // run's agent, which has a shell. Only the allowlist may pass a key.
      const envOpts = { envScrub, envAllowlist, prefixes: ['GOOSE_', ...(ask ? providerEnvPrefixes(model) : [])], hostPid: guardOn ? process.pid : null };

      const base = scratchBase || join(worcaHome(), 'tmp', 'goose');
      let scripts = {};
      let direct = [];
      let mcpEnv = {};
      if (mcpConfigPath) {
        const doc = readMcpConfig(mcpConfigPath, bin);
        const all = doc && typeof doc.mcpServers === 'object' && doc.mcpServers ? doc.mcpServers : {};
        const problems = gooseMcpProblems(all);
        const skip = new Set(problems.map((p) => p.name));
        if (skip.size) emit({ type: 'stderr', stream: 'err', text: `[worca] MCP servers not attached on goose; ${problems.map((p) => `${p.name} (${p.reason})`).join(', ')}` });
        const refNames = ask ? [...new Set([...Object.keys(cleanRunEnv(runSpawnEnv) || {}), ...(envAllowlist || []).filter((k) => typeof process.env[k] === 'string' && process.env[k] !== '')])] : [];
        const forAsk = (srv) => (ask && srv && typeof srv.command === 'string'
          ? { ...srv, env: { ...Object.fromEntries(refNames.map((k) => [k, `\${${k}}`])), HOME: realHome, ...(srv.env && typeof srv.env === 'object' ? srv.env : {}) } } : srv);
        const kept = Object.fromEntries(Object.entries(all).filter(([n]) => !skip.has(n)).map(([n, srv]) => [n, scopeLauncherEnv(forAsk(srv))]));
        if (Object.keys(kept).length) {
          const from = { ...composeSpawnEnv({ ...envOpts, runEnv: cleanRunEnv(runSpawnEnv) }).env, ...(ask ? Object.fromEntries((envAllowlist || []).filter((k) => typeof process.env[k] === 'string').map((k) => [k, process.env[k]])) : {}) };
          const expanded = expandMcpRefs(kept, from);
          if (platform === 'win32') ({ extensions: direct, env: mcpEnv } = gooseMcpDirect(expanded));
          else ({ scripts, env: mcpEnv } = gooseMcpWrappers(expanded));
        }
      }
      const mcpNames = Object.keys(scripts);
      const writeWrappers = () => {
        if (!mcpNames.length) return { dir: null, extensions: direct };
        // Why: goose starts a session's stored extensions again on resume, so their paths must stay the same.
        const dir = join(base, sessionName);
        try {
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          defer(() => rmSync(dir, { recursive: true, force: true }));
          return { dir, extensions: mcpNames.map((name) => { const file = join(dir, name); writeFileSync(file, scripts[name], { mode: 0o700 }); return shWord(file); }) };
        } catch (err) {
          throw new Error(`${bin}: cannot prepare the MCP wrappers: ${err.message}`);
        }
      };

      let sys = guardOn ? [hostGuardSystemPrompt(process.pid), systemPrompt].filter(Boolean).join('\n\n') : String(systemPrompt || '');
      let stdin = String(prompt ?? '');
      if (sys && Buffer.byteLength(sys, 'utf8') > GOOSE_ARGV_LIMIT) { stdin = foldSystemPrompt(sys, stdin); sys = ''; }

      const { env } = composeSpawnEnv({ ...envOpts, ...(Object.keys(mcpEnv).length ? { runEnv: mcpEnv } : {}), ...(tryGuard ? { tryGuard } : {}) });
      // Why: An inherited PWD names Worca's folder, and a tool that trusts it works in the wrong project.
      Object.assign(env, { PWD: cwd, GOOSE_MODE: 'auto' });
      if (ask) {
        if (!agentId) for (const d of ['.config', '.local/share', '.local/state', '.cache']) mkdirSync(join(home, d), { recursive: true, mode: 0o700 });
        Object.assign(env, { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'),
          XDG_STATE_HOME: join(home, '.local', 'state'), XDG_CACHE_HOME: join(home, '.cache') });
      }
      if (probe) Object.assign(env, probe.env);
      if (effort) env.GOOSE_THINKING_EFFORT = String(effort);
      carryRunScratch(env, runSpawnEnv);

      return {
        file: bin, cwd, env, stdin, asAgent, cap: turnCapOf(maxTurns),
        ...(ask && agentId ? { spawn: { agentHome: () => home } } : {}),
        attempt: (session) => {
          sessionName = session || newSessionName();
          const { dir, extensions } = writeWrappers();
          return {
            args: buildGooseArgs({ model, systemPrompt: sys, sessionName, resume: !!session, extensions, ask }),
            normalizer: createGooseNormalizer({ model: model || null, sessionName, mcpServers: mcpNames }),
            stagedDir: asAgent ? dir : null,
          };
        },
      };
    },
    finish: ({ final, text, emit }) => {
      if (final.turnLimit) throw new Error(`${bin}: goose stopped at its own turn limit before finishing (GOOSE_MAX_TURNS); raise it, or split the task`);
      emit({ type: 'result', text, isError: false, sessionId: GOOSE_SESSION_PREFIX + sessionName,
        ...(final.usage ? { usage: final.usage, inputIncludesCache: true } : {}), ...(final.costUsd != null ? { costUsd: final.costUsd } : {}) });
    },
  }, { bin, signal, onEvent, redactValues, resumeSessionId, askLockdown });
}

export const GOOSE_ASK_MIN_VERSION = '1.56.0';

export async function gooseAskSupport({ bin = gooseDefaultBin(), timeoutMs = 15000 } = {}) {
  const run = (args) => probeCli(GOOSE_CLI, bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
  const v = await run(['--version']);
  if (v.refusal) return { refusal: v.refusal };
  if (v.code !== 0) return { refusal: `could not ask ${bin} its version (${v.message})` };
  const n = (/(\d+)\.(\d+)\.(\d+)/.exec(v.stdout) || []).slice(1).map(Number);
  const min = GOOSE_ASK_MIN_VERSION.split('.').map(Number);
  const older = n.length !== 3 || n[0] < min[0] || (n[0] === min[0] && (n[1] < min[1] || (n[1] === min[1] && n[2] < min[2])));
  if (older) return { refusal: `this ${bin} is ${v.stdout.trim() || 'of an unknown version'}; a chat needs goose ${GOOSE_ASK_MIN_VERSION} or newer; update it` };
  const { stdout: help = '' } = await run(['run', '--help']);
  return /--no-profile/.test(help) ? {} : { refusal: `this ${bin} has no --no-profile to lock a chat down; update goose to ${GOOSE_ASK_MIN_VERSION} or newer` };
}

export function gooseChatSelfTest({ bin = gooseDefaultBin(), ...o } = {}) {
  return chatSelfTest({
    engine: 'goose', label: 'Goose', bin, protocol: 'openai', model: 'openai/worca-self-test', run: runGooseProcess,
    probeEnv: (url) => ({ OPENAI_HOST: url, OPENAI_BASE_PATH: 'v1/chat/completions', OPENAI_API_KEY: 'worca-self-test' }),
    wireName: (server, tool) => `${server}__${tool}`, shellTool: 'shell', metaTools: GOOSE_ASK_LOCKDOWN.metaTools, ...o,
  });
}

export const gooseChat = makeChatDescriptor({
  engine: 'goose',
  lockdown: () => GOOSE_ASK_LOCKDOWN,
  bin: gooseDefaultBin,
  askSupport: (o, impl = gooseAskSupport) => impl(o),
  selfTest: (o, impl = gooseChatSelfTest) => impl(o),
  preflight: (_ctx, impl = goosePreflight) => impl(),
  resumeNotFound: (err) => GOOSE_RESUME_NOT_FOUND_RE.test(String((err && err.message) || err || '')),
  metaTools: GOOSE_ASK_LOCKDOWN.metaTools,
  modelProblem: gooseChatModelProblem,
  modelProblemShort: (id) => (gooseChatModelProblem(id) ? 'Its provider runs its own tools' : null),
  signIn: (model) => ['GOOSE_', ...providerEnvPrefixes(model)],
  listRates: providerListRates,
  prompt: { cli: "Goose with Goose's own providers" },
});
