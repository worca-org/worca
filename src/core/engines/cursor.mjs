import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { probeCli } from './exec-cli.mjs';
import { CURSOR_CLI } from './cli-specs.mjs';
import { join } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { hostGuardEnabled, hostGuardSystemPrompt } from '../host-guard.mjs';
import { CAPABILITY_KEYS } from './capabilities.mjs';
import { composeSpawnEnv, cleanRunEnv } from './spawn.mjs';
import { runEngineTurn, storedSessionOf, readMcpConfig, foldSystemPrompt, turnCapOf } from './turn.mjs';
import { classifyEngineError } from '../recoverable-error.mjs';
import { ARGV_INLINE_LIMIT } from './claude-argv.mjs';
import { projectFileOwned, writeProjectFiles, restoreProjectFiles } from './project-files.mjs';
import { makeChatDescriptor } from './chat-descriptor.mjs';
export { excludeLine } from './project-files.mjs';
import { sandboxMcpConfig } from '../exec-env/policy.mjs';
import { CURSOR_CLI_CONFIG } from '../exec-env/relay-route.mjs';

export const cursorDefaultBin = () => process.env.WORCA_CURSOR_BIN || 'cursor-agent';
export const CURSOR_SESSION_PREFIX = 'cursor:';

export const cursorChatOf = (sessionId) => storedSessionOf(CURSOR_SESSION_PREFIX, sessionId);

const CURSOR_FALSE = new Set(['systemPromptFlag', 'allowedTools', 'effort', 'cost', 'subagents', 'hookTelemetry', 'skills', 'subagentSystemPrompt', 'turnBudget']);
export const cursorCapabilities = Object.freeze(Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, !CURSOR_FALSE.has(k)])));

export const CURSOR_ASK_LOCKDOWN = null;

export const CURSOR_RULE_TERMS = Object.freeze({
  kind: 'permission-file rules',
  reach: 'worca writes them to .cursor/cli.json, but has not verified how the Cursor CLI matches them, and the agent\'s shell can still reach what a Read or Write rule names',
});

export const CURSOR_INSTRUCTION_FILES = Object.freeze(['AGENTS.md', 'CLAUDE.md']);
export const CURSOR_INSTRUCTION_GLOBS = Object.freeze(['.cursor/rules/**/*.mdc']);

function shellWord(rule) {
  const m = /^Bash\((.+)\)$/.exec(rule);
  if (!m) return null;
  const body = m[1].trim().replace(/(?::\*| \*)$/, '').trim();
  return /^[A-Za-z0-9._/-]+$/.test(body) ? body : null;
}
// Why: Cursor matches a glob against the full resolved path (backslashes on Windows) and
// reads ? as itself: a rule in Claude's own form would block nothing.
const cursorPath = (body, win) => {
  const sep = (s) => { const g = s.replaceAll('?', '*'); return win ? g.replaceAll('/', '\\') : g; };
  if (body.startsWith('//**/')) return sep(win ? body.slice(2) : body.slice(1));
  if (body.startsWith('//')) return win ? `*:${sep(body.slice(1))}` : sep(body.slice(1));
  if (body.startsWith('~/')) return sep(body);
  const rel = body.startsWith('./') ? body.slice(2) : body.startsWith('/') ? body.slice(1) : body;
  if (!rel || rel === '..' || rel.startsWith('../')) return null;
  return sep(rel.startsWith('**/') ? rel : `**/${rel}`);
};

export function cursorRulePlan(permissionRules, { platform = process.platform } = {}) {
  const win = platform === 'win32';
  const out = { deny: [], partial: [], unenforced: [] };
  const add = (token, rule) => { if (!out.deny.includes(token)) out.deny.push(token); if (!out.partial.includes(rule)) out.partial.push(rule); };
  for (const raw of Array.isArray(permissionRules?.deny) ? permissionRules.deny : []) {
    const rule = String(raw).trim();
    if (!rule) continue;
    if (rule === 'Bash') { add('Shell(*)', rule); continue; }
    const word = shellWord(rule);
    if (word) { add(`Shell(${word})`, rule); continue; }
    const path = /^(Read|Edit|Write)\((.+)\)$/.exec(rule);
    const glob = path && path[2].trim() ? cursorPath(path[2].trim(), win) : null;
    if (glob) { add(`${path[1] === 'Read' ? 'Read' : 'Write'}(${glob})`, rule); continue; }
    out.unenforced.push(rule);
  }
  return out;
}
export function unenforcedRules(permissionRules) { return cursorRulePlan(permissionRules).unenforced; }
export function partialRules(permissionRules) { return cursorRulePlan(permissionRules).partial; }

const ENV_REF_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const envRefs = (v) => (typeof v === 'string' ? v.replace(ENV_REF_RE, (_, n) => `\${env:${n}}`)
  : Array.isArray(v) ? v.map(envRefs)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, envRefs(x)]))
  : v);
export function cursorMcpDocument(servers) {
  const mcpServers = {};
  for (const [name, srv] of Object.entries(servers && typeof servers === 'object' ? servers : {})) {
    if (srv && typeof srv === 'object') mcpServers[name] = envRefs(srv);
  }
  return { mcpServers };
}

export const cursorOwns = (abs) => projectFileOwned('cursor', abs);
export const writeCursorProjectFiles = (cwd, files, opts) => writeProjectFiles('cursor', cwd, files, opts);

// Why: The agent can edit its own deny rules in .cursor/cli.json: left so, the next spawn would run without them.
export const restoreCursorProjectFiles = (cwd, files, opts) => restoreProjectFiles('cursor', cwd, files, opts);

export function buildCursorArgs({ prompt = '', model, resumeChatId, approveMcps = false } = {}) {
  // Why: With --force Cursor runs every command that no deny rule matches, and asks nobody.
  const args = ['-p', '--output-format', 'stream-json', '--force'];
  if (approveMcps) args.push('--approve-mcps');
  if (model) args.push('--model', String(model));
  if (resumeChatId) args.push('--resume', String(resumeChatId));
  args.push(String(prompt));
  return args;
}

// Why: Linux refuses to start a program with one argument over 128 KiB, whatever the total limit is.
export const CURSOR_ARGV_LIMIT = process.platform === 'win32' ? ARGV_INLINE_LIMIT : 100_000;

const str = (v) => (typeof v === 'string' ? v : '');
const TOOL_NAMES = Object.freeze({ shell: 'Bash', read: 'Read', write: 'Write', edit: 'Edit', delete: 'Edit', grep: 'Grep', glob: 'Glob', ls: 'LS' });

function toolOf(tc) {
  const [key, body] = Object.entries(tc && typeof tc === 'object' ? tc : {})[0] || [];
  if (!key) return { name: 'tool', input: {}, result: null };
  if (key === 'function') {
    let input = {};
    try { input = JSON.parse(str(body?.arguments) || '{}'); } catch { input = { arguments: str(body?.arguments) }; }
    return { name: str(body?.name) || 'tool', input, result: body?.result ?? null };
  }
  const kind = key.replace(/ToolCall$/, '');
  const a = body?.args && typeof body.args === 'object' ? body.args : {};
  if (kind === 'mcp') return { name: `mcp__${str(a.providerIdentifier) || str(a.server)}__${str(a.toolName) || str(a.name)}`, input: a.args ?? {}, result: body?.result ?? null };
  if (kind === 'shell') return { name: 'Bash', input: { command: str(a.command) }, result: body?.result ?? null };
  if (TOOL_NAMES[kind] && 'path' in a) return { name: TOOL_NAMES[kind], input: { file_path: str(a.path) }, result: body?.result ?? null };
  return { name: TOOL_NAMES[kind] || kind, input: a, result: body?.result ?? null };
}

function resultOf(r) {
  if (!r || typeof r !== 'object') return { isError: false, text: '' };
  const ok = r.success;
  if (ok && typeof ok === 'object') {
    const content = Array.isArray(ok.content) ? ok.content.map((c) => str(c?.text)).join('') : str(ok.content);
    const text = 'stdout' in ok ? str(ok.stdout) + str(ok.stderr) : content || str(ok.path) || JSON.stringify(ok);
    return { isError: Number.isFinite(ok.exitCode) && ok.exitCode !== 0, text };
  }
  const bad = r.error || r.rejected || r.failure;
  return { isError: true, text: typeof bad === 'string' ? bad : str(bad?.message) || str(bad?.reason) || JSON.stringify(bad ?? r) };
}

export function createCursorNormalizer({ model } = {}) {
  const texts = [];
  const started = new Set();
  let sessionId = null; let failed = null; let lastError = null; let resulted = false;
  let thought = '';

  const flushThought = () => {
    const t = thought; thought = '';
    return t.trim() ? [{ type: 'thinking', text: t, parentId: null }] : [];
  };

  function toolCall(evt) {
    const id = str(evt.call_id);
    if (!id) return [];
    const { name, input, result } = toolOf(evt.tool_call);
    const call = { name, input, toolUseId: id };
    if (evt.subtype !== 'completed') {
      if (started.has(id)) return [];
      started.add(id);
      return [{ type: 'tool', parentId: null, calls: [call] }];
    }
    const r = resultOf(result);
    const res = { type: 'toolResult', parentId: null, meta: null, results: [{ toolUseId: id, isError: r.isError, text: r.text, content: r.text }] };
    return started.has(id) ? [res] : [{ type: 'tool', parentId: null, calls: [call] }, res];
  }

  function push(line) {
    let evt = line;
    if (typeof line === 'string') {
      const t = line.trim();
      if (!t.startsWith('{')) return [];
      try { evt = JSON.parse(t); } catch { return []; }
    }
    if (!evt || typeof evt !== 'object') return [];
    if (evt.type === 'thinking') {
      if (evt.subtype === 'delta') { thought += str(evt.text); return []; }
      return evt.subtype === 'completed' ? flushThought() : [];
    }
    return [...flushThought(), ...eventsOf(evt)];
  }

  function eventsOf(evt) {
    switch (evt.type) {
      case 'system':
        if (evt.subtype !== 'init' || !str(evt.session_id)) return [];
        sessionId = evt.session_id;
        return [{ type: 'session', sessionId: CURSOR_SESSION_PREFIX + sessionId, model: str(evt.model) || model || null, init: true }];
      case 'assistant': {
        const blocks = Array.isArray(evt.message?.content) ? evt.message.content : [];
        const t = blocks.filter((b) => b?.type === 'text').map((b) => str(b.text)).join('');
        if (!t) return [];
        texts.push(t);
        return [{ type: 'text', text: t, parentId: null, from: 'assistant', blocks: [t], messageId: str(evt.message?.id) || null }];
      }
      case 'tool_call':
        return toolCall(evt);
      case 'error':
        lastError = str(evt.message) || str(evt.error?.message) || 'cursor reported an error';
        return [{ type: 'stderr', stream: 'err', text: `cursor: ${lastError}` }];
      case 'result': {
        resulted = true;
        if (evt.is_error || evt.subtype === 'error') { failed = str(evt.result) || str(evt.error?.message) || lastError || 'cursor run failed'; return []; }
        const u = evt.usage && typeof evt.usage === 'object' ? evt.usage : {};
        const usage = Object.fromEntries(['input_tokens', 'output_tokens'].filter((k) => Number.isFinite(u[k])).map((k) => [k, u[k]]));
        return [{ type: 'result', text: str(evt.result) || texts.join('\n'), isError: false, ...(Object.keys(usage).length ? { usage } : {}) }];
      }
      default:
        return [];
    }
  }
  const error = () => failed || (resulted ? null : lastError);
  return { push, finish: () => ({ text: texts.join('\n'), error: error(), sessionId }) };
}

const CURSOR_ERRORS = Object.freeze({
  auth: /\b40[13]\b|unauthori[sz]ed|not (?:logged|signed) in|authentication (?:required|failed)|cursor-agent login|invalid api key|CURSOR_API_KEY/i,
  usageLimit: /hit your[^.]*\blimit\b|reached your[^.]*\blimit\b|\blimit\b[^.]*\bresets?\b|usage limit/i,
});

export function classifyCursorError(err) {
  if (err && typeof err === 'object' && 'errorClass' in err && err.errorClass !== undefined) return err.errorClass;
  return classifyEngineError(String((err && err.message) || err || ''), CURSOR_ERRORS);
}

export function parseCursorStatus({ code, stdout = '', stderr = '' } = {}) {
  const all = `${stdout}\n${stderr}`;
  if (/not (?:logged|signed) in|not authenticated|logged out|unauthenticated/i.test(all)) return false;
  if (/logged in|signed in|authenticated/i.test(all)) return true;
  if (code === 1) return false;
  return null;
}

export const CURSOR_SIGNED_OUT_HINT = 'run `cursor-agent login`, or set CURSOR_API_KEY in worca\'s environment';

export async function cursorPreflight({ bin = cursorDefaultBin(), timeoutMs = 10000, env = process.env } = {}) {
  const r = await probeCli(CURSOR_CLI, bin, ['status'], { timeout: timeoutMs, env: { ...process.env, ...env } });
  if (r.refusal) return r;
  if (r.code === null) return { warning: `could not check the Cursor sign-in (${r.message})` };
  if (typeof env.CURSOR_API_KEY === 'string' && env.CURSOR_API_KEY.trim()) return {};
  const signedIn = parseCursorStatus(r);
  if (signedIn === false) return { refusal: `${bin} is not signed in; ${CURSOR_SIGNED_OUT_HINT}`, cause: 'signin' };
  return signedIn === null ? { warning: `could not tell whether ${bin} is signed in (\`${bin} status\` said nothing recognizable)` } : {};
}

export const CURSOR_RESUME_NOT_FOUND_RE = /(?:chat|conversation|session)[^.\n]*not found|no (?:chat|conversation|session) (?:found|with id)/i;

export async function runCursorProcess({
  cwd = process.cwd(), systemPrompt = '', prompt = '', model, onEvent, signal,
  bin = cursorDefaultBin(), resumeSessionId, sandbox, askLockdown, envScrub, envAllowlist, asAgent,
  mcpConfigPath, spawnEnv: runSpawnEnv, redactValues, maxTurns, permissionRules, noGit = false, tryGuard = null, execEnv,
} = {}) {
  const remote = execEnv?.remote ? execEnv : null;
  const files = {};
  const syncFiles = () => remote.syncEngineFiles(Object.keys(files).map((rel) => join(cwd, rel)));
  const restore = async (emit) => {
    let changed;
    try { changed = restoreCursorProjectFiles(cwd, files, { git: !noGit }); } catch (err) {
      emit({ type: 'stderr', stream: 'err', text: `[worca] cursor: could not restore worca's .cursor files: ${err.message}` });
      return;
    }
    if (remote) {
      try { await syncFiles(); } catch (err) {
        emit({ type: 'stderr', stream: 'err', text: `[worca] cursor: could not restore worca's .cursor files in the ${remote.label}: ${err.message}` });
      }
    }
    if (changed.length) emit({ type: 'stderr', stream: 'err', text: `[worca] cursor: the agent changed ${changed.join(' and ')} during the spawn; worca put its own copy back` });
  };

  return runEngineTurn({
    cli: CURSOR_CLI, name: 'cursor', sessionOf: cursorChatOf, sessionKind: 'a Cursor chat', classify: classifyCursorError,
    refuse: () => {
      if (askLockdown) throw new Error(`${bin}: Cursor cannot be locked down for a chat (no switch for its shell or file tools). Chat on Cursor is unavailable`);
      if (sandbox === 'read-only') throw new Error(`${bin}: Cursor has no read-only mode; a read-only job runs on Claude instead`);
    },
    gone: { re: CURSOR_RESUME_NOT_FOUND_RE, noun: 'chat' },
    mergeError: (err, final) => (err.stream === 'err' ? `${bin}: ${final.error}; ${err.message}` : null),
    afterAttempt: ({ emit }) => restore(emit),
    prepare: async ({ emit, defer }) => {
      const rules = cursorRulePlan(permissionRules);
      if (rules.deny.length) files['.cursor/cli.json'] = `${JSON.stringify({ permissions: { deny: rules.deny } }, null, 2)}\n`;
      let servers = null;
      if (mcpConfigPath) {
        let doc = readMcpConfig(mcpConfigPath, bin);
        if (remote) doc = sandboxMcpConfig(doc).config;
        servers = doc && typeof doc.mcpServers === 'object' && doc.mcpServers && Object.keys(doc.mcpServers).length ? doc.mcpServers : null;
        if (servers) files['.cursor/mcp.json'] = `${JSON.stringify(cursorMcpDocument(servers), null, 2)}\n`;
      }
      writeCursorProjectFiles(cwd, files, { git: !noGit });

      if (remote && bin !== 'cursor-agent') emit({ type: 'stderr', stream: 'err', text: `[worca] cursor: ${bin} (this machine's binary) is ignored; the ${remote.label} runs its own pinned cursor-agent` });
      const exe = remote ? 'cursor-agent' : bin;
      const guardOn = hostGuardEnabled() && !remote;
      const { env } = composeSpawnEnv({ envScrub, envAllowlist, prefixes: ['CURSOR_'], runEnv: cleanRunEnv(runSpawnEnv) ?? undefined, hostPid: guardOn ? process.pid : null,
        ...(tryGuard ? { tryGuard } : {}) });
      let childEnv = env;
      let route = null;
      if (remote) {
        route = remote.openEngineRoute('cursor', { spawnEnv: env, model });
        defer(() => remote.closeEngineRoute(route.id, emit));
        const routed = remote.envFor(env, { engine: 'cursor', keep: remote.mcpEnvRefs, route });
        await remote.ensureCli(exe);
        childEnv = { ...routed, ...(await remote.engineHome('cursor', { files: [{ rel: 'cli-config.json', data: CURSOR_CLI_CONFIG }] })) };
        await syncFiles();
      }
      const sys = guardOn ? [hostGuardSystemPrompt(process.pid), systemPrompt].filter(Boolean).join('\n\n') : systemPrompt;
      const full = foldSystemPrompt(sys, prompt);
      let stagedDir = null;
      let positional = full;
      if (Buffer.byteLength(full, 'utf8') > CURSOR_ARGV_LIMIT) {
        // Why: A folder per spawn: this spawn's agent user gets all of it, so in a
        // shared one it could read other people's prompts.
        const base = join(worcaHome(), 'tmp', 'cursor-prompts');
        mkdirSync(base, { recursive: true });
        stagedDir = mkdtempSync(join(base, `prompt-${process.pid}-`));
        defer(() => rmSync(stagedDir, { recursive: true, force: true }));
        const staged = join(stagedDir, 'prompt.md');
        writeFileSync(staged, full, { mode: 0o600 });
        positional = `Your complete instructions are too long for the command line: read the whole file ${staged} first, then follow it exactly as if it were this message.`;
      }
      return {
        file: exe, cwd, env: childEnv, asAgent: remote ? false : asAgent, stagedDir, execEnv: remote, cap: turnCapOf(maxTurns),
        ...(route ? { wrapEvents: (on) => remote.meteredEvents(route.id, on) } : {}),
        attempt: (chat) => ({
          args: buildCursorArgs({ prompt: positional, model, resumeChatId: chat, approveMcps: !!servers }),
          normalizer: createCursorNormalizer({ model }),
        }),
      };
    },
  }, { bin, signal, onEvent, redactValues, resumeSessionId, askLockdown });
}

export const CURSOR_NO_SELF_TEST = 'cursor-agent has no setting worca knows that points it at a local model endpoint, so worca cannot prove a lockdown on it';

export const cursorChat = makeChatDescriptor({
  engine: 'cursor',
  lockdown: () => CURSOR_ASK_LOCKDOWN,
  noLockdownMessage: 'Chat on Cursor is unavailable: no switch that turns off its shell and file tools has been verified, and a chat must stay inside its own files. Use a Claude chat.',
  selfTest: async () => ({ refusal: CURSOR_NO_SELF_TEST }),
  preflight: (_ctx, impl = cursorPreflight) => impl(),
  resumeNotFound: (err) => CURSOR_RESUME_NOT_FOUND_RE.test(String((err && err.message) || err || '')),
  prompt: { cli: "Cursor's CLI agent with Cursor's own sign-in" },
});
