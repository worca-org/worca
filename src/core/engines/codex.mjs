import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, symlinkSync, rmSync, renameSync, readdirSync, linkSync, copyFileSync, lstatSync, readlinkSync, statSync, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { probeCli } from './exec-cli.mjs';
import { CODEX_CLI } from './cli-specs.mjs';
import { join, resolve, dirname, relative } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { toUsagePct, toResetMs, recordUsageReading } from '../usage-limits.mjs';
import { hostGuardEnabled, hostGuardSystemPrompt } from '../host-guard.mjs';
import { CAPABILITY_KEYS, describeUnattachableMcp, mcpProblems } from './capabilities.mjs';
import { composeSpawnEnv, cleanRunEnv, carryRunScratch, writableRootsInWorcaHome } from './spawn.mjs';
import { runEngineTurn, storedSessionOf, readMcpConfig, foldSystemPrompt, turnCapOf } from './turn.mjs';
import { classifyEngineError } from '../recoverable-error.mjs';
import { ARGV_INLINE_LIMIT } from './claude-argv.mjs';
import { CODEX_PRICES, CODEX_DEFAULT_MODEL, codexCachedRate } from '../list-prices.mjs';
import { CODEX_DEFAULT_EFFORTS } from '../model-env.mjs';
import { isCodexBuiltinId } from '../codex-catalog.mjs';
import { effortWithin } from '../../shared/connections.mjs';
import { codexEndpointSpawn, codexModelEfforts, findCodexEndpointEntry, hasCodexEndpoint } from './codex-endpoint.mjs';
import { makeChatDescriptor, openaiListRates } from './chat-descriptor.mjs';
import { chatEnginesTaking } from '../../shared/engine-switch.mjs';
import { scopeLauncherEnv } from '../mcp/launch.mjs';

export const codexDefaultBin = () => process.env.WORCA_CODEX_BIN || 'codex';

export const CODEX_INSTRUCTION_FILES = Object.freeze(['AGENTS.override.md', 'AGENTS.md']);

export const CODEX_SESSION_PREFIX = 'codex:';

export const codexThreadOf = (sessionId) => storedSessionOf(CODEX_SESSION_PREFIX, sessionId);

const CODEX_FALSE = new Set(['allowedTools', 'hookTelemetry', 'turnBudget']);

export { CODEX_DEFAULT_MODEL };
export const codexCapabilities = Object.freeze(Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, !CODEX_FALSE.has(k)])));

export const CODEX_ASK_LOCKDOWN = Object.freeze([
  '--disable', 'shell_tool', '--disable', 'unified_exec', '--disable', 'view_image',
  '--disable', 'apps', '--disable', 'plugins', '--disable', 'browser_use', '--disable', 'computer_use', '--disable', 'in_app_browser',
  '--disable', 'image_generation', '--disable', 'multi_agent', '--disable', 'multi_agent_v2', '--disable', 'tool_suggest',
  '--disable', 'goals', '--disable', 'hooks', '-c', 'web_search="disabled"', '--ignore-rules',
]);
export const CODEX_ASK_FEATURES = Object.freeze(CODEX_ASK_LOCKDOWN.filter((a, i, all) => all[i - 1] === '--disable'));
export const CODEX_ASK_MIN_VERSION = '0.162';

export const CODEX_SHELL_OFF = Object.freeze(['--disable', 'shell_tool', '--disable', 'unified_exec']);
export const CODEX_MCP_TOOL_TIMEOUT_SEC = 1800;

function bashPrefix(rule) {
  const m = /^Bash\((.+)\)$/.exec(String(rule).trim());
  if (!m) return null;
  const body = m[1].trim().replace(/(?::\*| \*)$/, '').trim();
  if (!body || /[*?"'`$\\()|;&<>]/.test(body)) return null;
  return body.split(/\s+/);
}

function mcpTarget(rule) {
  const m = /^mcp__([A-Za-z0-9_-]+?)(?:__(.+))?$/.exec(String(rule).trim());
  if (!m || !MCP_NAME_RE.test(m[1])) return null;
  if (m[2] === undefined || m[2] === '*') return { server: m[1] };
  return /^[A-Za-z0-9_.-]+$/.test(m[2]) ? { server: m[1], tool: m[2] } : null;
}

export const CODEX_COMMAND_RULE_REACH = 'they catch a command run directly, by full path or in an && chain, but not one with a redirect, a substitution or a variable';

export function codexRulePlan(permissionRules) {
  const out = { prefixes: [], shellOff: false, webSearchOff: false, mcpServersOff: [], mcpToolsOff: {}, enforced: [], partial: [], unenforced: [] };
  const deny = Array.isArray(permissionRules?.deny) ? permissionRules.deny : [];
  const denied = new Set(deny.map((r) => String(r).trim()));
  const noFetch = denied.has('Bash') && denied.has('WebSearch');
  for (const raw of deny) {
    const rule = String(raw).trim();
    if (!rule) continue;
    if (rule === 'Bash') { out.shellOff = true; out.enforced.push(rule); continue; }
    if (rule === 'WebSearch') { out.webSearchOff = true; out.enforced.push(rule); continue; }
    if (rule === 'WebFetch') { (noFetch ? out.enforced : out.unenforced).push(rule); continue; }
    const mcp = mcpTarget(rule);
    if (mcp) {
      if (!mcp.tool) { if (!out.mcpServersOff.includes(mcp.server)) out.mcpServersOff.push(mcp.server); }
      else {
        const tools = (out.mcpToolsOff[mcp.server] ??= []);
        if (!tools.includes(mcp.tool)) tools.push(mcp.tool);
      }
      out.enforced.push(rule);
      continue;
    }
    const prefix = bashPrefix(rule);
    if (prefix) {
      if (!out.prefixes.some((p) => p.join(' ') === prefix.join(' '))) out.prefixes.push(prefix);
      out.partial.push(rule);
    } else out.unenforced.push(rule);
  }
  return out;
}

export function unenforcedRules(permissionRules) { return codexRulePlan(permissionRules).unenforced; }

export function partialRules(permissionRules) { return codexRulePlan(permissionRules).partial; }

export function codexRulesFile(prefixes) {
  return prefixes.map((p) => `prefix_rule(pattern=${JSON.stringify(p)}, decision="forbidden", justification=${JSON.stringify(`worca guardrail: Bash(${p.join(' ')}:*)`)})`).join('\n') + '\n';
}

export const userCodexHome = (env = process.env) => (env.CODEX_HOME && env.CODEX_HOME.trim()) || join(homedir(), '.codex');

const codexHomesBase = () => join(worcaHome(), 'engines', 'codex', 'homes');

export function guardedCodexHome(rulesText, { base = codexHomesBase(), userHome = userCodexHome() } = {}) {
  const dir = join(base, createHash('sha256').update(rulesText).digest('hex').slice(0, 12));
  try {
    mkdirSync(join(dir, 'rules'), { recursive: true });
    const file = join(dir, 'rules', 'worca.rules');
    let cur = null;
    try { cur = readFileSync(file, 'utf8'); } catch {}
    if (cur !== rulesText) {
      const tmp = join(dir, 'rules', `.worca.rules.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
      try { writeFileSync(tmp, rulesText); renameSync(tmp, file); } finally { rmSync(tmp, { force: true }); }
    }
    // Why: Linked last: with a sign-in and no rules file, codex would run without its command rules.
    keepAuthLinked(dir, userHome);
  } catch {}
  return dir;
}

function keepAuthLinked(dir, userHome) {
  const auth = join(dir, 'auth.json');
  const want = join(userHome, 'auth.json');
  let link;
  try { link = lstatSync(auth).isSymbolicLink() ? readlinkSync(auth) : null; } catch { link = undefined; }
  if (link === null) return;
  if (!existsSync(want)) { if (link !== undefined) rmSync(auth, { force: true }); return; }
  if (link === want) return;
  const tmp = join(dir, `.auth.json.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  // Why: Swap the link by rename: removed and made again, it is missing for a codex that starts in between.
  try { symlinkSync(want, tmp); renameSync(tmp, auth); } finally { rmSync(tmp, { force: true }); }
}

export function findCodexRollout(home, thread) {
  if (!home || !thread) return null;
  const suffix = `-${thread}.jsonl`;
  const walk = (dir, depth) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return null; }
    for (const e of entries) {
      if (e.isFile() && e.name.startsWith('rollout-') && e.name.endsWith(suffix)) return join(dir, e.name);
      if (e.isDirectory() && depth < 3) { const f = walk(join(dir, e.name), depth + 1); if (f) return f; }
    }
    return null;
  };
  return walk(join(home, 'sessions'), 0);
}

function knownCodexHomes() {
  const base = codexHomesBase();
  let managed = [];
  try { managed = readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(base, e.name)); } catch {}
  return [userCodexHome(), ...managed];
}

export function removeCodexThread(thread, { homes } = {}) {
  let removed = false;
  try {
    for (const h of homes ?? knownCodexHomes()) {
      const f = findCodexRollout(h, thread);
      if (!f) continue;
      try { rmSync(f, { force: true }); removed = true; } catch {}
    }
  } catch {}
  return removed;
}

export function bringCodexThreadHome(home, thread, { homes = knownCodexHomes() } = {}) {
  if (findCodexRollout(home, thread)) return true;
  for (const h of homes) {
    if (!h || resolve(h) === resolve(home)) continue;
    const src = findCodexRollout(h, thread);
    if (!src) continue;
    const dest = join(home, relative(h, src));
    try {
      mkdirSync(dirname(dest), { recursive: true });
      // Why: A copy would split the thread: a resume in the other home would miss the later turns.
      try { linkSync(src, dest); } catch { copyFileSync(src, dest); }
      return true;
    } catch { return false; }
  }
  return false;
}

function readTail(file, maxBytes) {
  if (!Number.isFinite(maxBytes)) return readFileSync(file, 'utf8');
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    const text = buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, start));
    if (start === 0) return text;
    const nl = text.indexOf('\n');
    return nl < 0 ? '' : text.slice(nl + 1);
  } finally { closeSync(fd); }
}

function lastTokenCountLine(file, accept = () => true, { maxBytes = Infinity } = {}) {
  let lines;
  try { lines = readTail(file, maxBytes).split('\n'); } catch { return null; }
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].includes('"token_count"')) continue;
    try {
      const evt = JSON.parse(lines[i]);
      if (evt?.payload?.type === 'token_count' && accept(evt)) return evt;
    } catch {}
  }
  return null;
}

export function codexRolloutUsage(home, thread) {
  const file = findCodexRollout(home, thread);
  if (!file) return null;
  const totalOf = (evt) => evt.payload.info?.total_token_usage;
  const evt = lastTokenCountLine(file, (e) => { const t = totalOf(e); return !!t && typeof t === 'object'; });
  return evt ? readUsage(totalOf(evt)) : null;
}

const CODEX_WINDOW_KIND = Object.freeze({ 300: 'session', 10080: 'week', 1440: 'day' });
const CODEX_PLAN_LIMIT_ID = 'codex';
export const CODEX_TAIL_BYTES = 1024 * 1024;
const CODEX_POLL_FILES = 8;

function rateLimitsFromEvent(evt, fallbackObservedAt) {
  const rl = evt?.payload?.rate_limits;
  if (!rl || typeof rl !== 'object') return null;
  if (rl.limit_id != null && rl.limit_id !== CODEX_PLAN_LIMIT_ID) return null;
  let observedAt = typeof evt.timestamp === 'string' ? Date.parse(evt.timestamp) : NaN;
  if (!Number.isFinite(observedAt)) observedAt = fallbackObservedAt;
  const byKind = new Map();
  for (const w of [rl.primary, rl.secondary]) {
    const kind = w && typeof w === 'object' ? CODEX_WINDOW_KIND[w.window_minutes] : undefined;
    if (!kind) continue;
    const pct = toUsagePct(w.used_percent, 'percent');
    const resetsAt = toResetMs(w.resets_at) ?? (Number.isFinite(w.resets_in_seconds) ? observedAt + w.resets_in_seconds * 1000 : null);
    if (pct === null || resetsAt === null) continue;
    if (!byKind.has(kind) || byKind.get(kind).pct < pct) byKind.set(kind, { kind, pct, resetsAt });
  }
  const windows = ['session', 'week', 'day'].filter((k) => byKind.has(k)).map((k) => byKind.get(k));
  return windows.length ? { observedAt, windows } : null;
}

function rolloutLimitsFromFile(file) {
  let fallback = null;
  const getFallback = () => {
    if (fallback === null) {
      try { fallback = statSync(file).mtimeMs; } catch { fallback = Date.now(); }
    }
    return fallback;
  };
  let found = null;
  lastTokenCountLine(file, (evt) => {
    const parsed = rateLimitsFromEvent(evt, getFallback());
    if (parsed) { found = parsed; return true; }
    return false;
  }, { maxBytes: CODEX_TAIL_BYTES });
  return found;
}

export function codexRolloutLimits(home, thread) {
  const file = findCodexRollout(home, thread);
  if (!file) return null;
  return rolloutLimitsFromFile(file);
}

function recentCodexRollouts(homes, limit = CODEX_POLL_FILES) {
  const found = [];
  const walk = (dir, depth) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (depth < 3) {
      const dirs = entries.filter((e) => e.isDirectory()).sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
      for (const d of dirs.slice(0, depth === 2 ? 3 : 2)) walk(join(dir, d.name), depth + 1);
    }
    for (const e of entries) {
      if (!e.isFile() || !e.name.startsWith('rollout-') || !e.name.endsWith('.jsonl')) continue;
      const p = join(dir, e.name);
      try { found.push({ file: p, mtimeMs: statSync(p).mtimeMs }); } catch {}
    }
  };
  for (const h of homes) if (h) walk(join(h, 'sessions'), 0);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, limit);
}

function newestReading(files) {
  let best = null;
  for (const { file } of files) {
    const lim = rolloutLimitsFromFile(file);
    if (lim && (!best || lim.observedAt > best.observedAt)) best = lim;
  }
  return best;
}

export function latestCodexRolloutLimits(homes = knownCodexHomes()) {
  return newestReading(recentCodexRollouts(homes));
}

export function codexLimitsPoll({ homes } = {}) {
  let lastSig = null;
  return async () => {
    // Why: Without this a test server run by plain `node --test` reads the person's own Codex sessions.
    if (!homes && process.env.NODE_TEST_CONTEXT) return null;
    try {
      const files = recentCodexRollouts(homes ?? knownCodexHomes());
      const sig = files.map((f) => `${f.file}:${f.mtimeMs}`).join('\n');
      if (!sig || sig === lastSig) return null;
      lastSig = sig;
      const reading = newestReading(files);
      return reading ? { ok: true, reading } : null;
    } catch { return null; }
  };
}

export const CODEX_INVESTIGATOR_ROLE = 'worca_investigator';
const DEFAULT_INVESTIGATOR_PROMPT = 'You are a read-only investigator dispatched by a worca pipeline agent. Investigate exactly what you were asked, in the directories you were given. Never edit, write, commit, branch or spawn sub-agents. Report concrete findings with file paths, then stop.';

export function codexInvestigatorRole({ agents, subagentSystemPrompt, inheritModel = false, parentModel } = {}) {
  const def = agents && typeof agents === 'object' ? Object.values(agents)[0] : null;
  const prompt = [typeof def?.prompt === 'string' && def.prompt.trim() ? def.prompt.trim() : DEFAULT_INVESTIGATOR_PROMPT,
    typeof subagentSystemPrompt === 'string' ? subagentSystemPrompt.trim() : ''].filter(Boolean).join('\n\n');
  const lines = [`developer_instructions = ${tomlString(prompt)}`];
  const model = !inheritModel && def?.model && (codexModelPriced(def.model) || isCodexBuiltinId(def.model)) ? def.model : null;
  if (model) lines.push(`model = ${tomlString(model)}`);
  const effort = codexEffortFor(model || parentModel, def?.effort, { cliDefault: !(model || parentModel) });
  if (effort) lines.push(`model_reasoning_effort = ${tomlString(effort)}`);
  return { description: typeof def?.description === 'string' && def.description ? def.description : 'Read-only investigator for one area; reports its findings to the agent that dispatched it.',
    toml: `${lines.join('\n')}\n`, model };
}
const MCP_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ENV_REF_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

export const codexMcpProblems = (servers) => mcpProblems(servers, { remote: 'refuse', nameRe: MCP_NAME_RE });

const MCP_SECRET_REF = /^MCPSECRET_/;

export function expandMcpRefs(servers, from = {}) {
  const fill = (v, { argv = false } = {}) => (typeof v === 'string'
    ? v.replace(ENV_REF_RE, (ref, n, dflt) => (argv && MCP_SECRET_REF.test(n) ? ref : typeof from[n] === 'string' ? from[n] : (dflt ?? '')))
    : v);
  const out = {};
  for (const [name, srv] of Object.entries(servers && typeof servers === 'object' ? servers : {})) {
    if (!srv || typeof srv !== 'object') { out[name] = srv; continue; }
    const next = { ...srv };
    if (typeof srv.command === 'string') next.command = fill(srv.command, { argv: true });
    if (Array.isArray(srv.args)) next.args = srv.args.map((a) => fill(a, { argv: true }));
    if (srv.env && typeof srv.env === 'object') next.env = Object.fromEntries(Object.entries(srv.env).map(([k, v]) => [k, fill(v)]));
    out[name] = next;
  }
  return out;
}
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function codexMcpOverrides(servers, { passEnv = [], disabledTools = {} } = {}) {
  const args = [];
  const env = {};
  const all = Object.entries(servers && typeof servers === 'object' ? servers : {});
  const declared = new Set(all.flatMap(([, srv]) => Object.keys(srv?.env && typeof srv.env === 'object' ? srv.env : {})));
  for (const [name, srv] of all) {
    if (!MCP_NAME_RE.test(name) || !srv || typeof srv.command !== 'string') continue;
    const key = `mcp_servers.${name}`;
    args.push('-c', `${key}.command=${tomlString(srv.command)}`);
    args.push('-c', `${key}.args=[${(Array.isArray(srv.args) ? srv.args : []).map((a) => tomlString(String(a))).join(',')}]`);
    const names = [];
    for (const [k, v] of Object.entries(srv.env && typeof srv.env === 'object' ? srv.env : {})) {
      if (!ENV_NAME_RE.test(k) || typeof v !== 'string') continue;
      if (Object.hasOwn(env, k) && env[k] !== v) throw new Error(`MCP servers declare ${k} with different values; codex hands its servers one shared environment`);
      env[k] = v; names.push(k);
    }
    for (const k of passEnv) if (ENV_NAME_RE.test(k) && !names.includes(k) && !declared.has(k)) names.push(k);
    // Why: Every local user can read argv, so only the names of the env values may go there.
    if (names.length) args.push('-c', `${key}.env_vars=[${names.map(tomlString).join(',')}]`);
    const off = Object.hasOwn(disabledTools, name) && Array.isArray(disabledTools[name]) ? disabledTools[name] : [];
    if (off.length) args.push('-c', `${key}.disabled_tools=[${off.map(tomlString).join(',')}]`);
    args.push('-c', `${key}.required=true`, '-c', `${key}.startup_timeout_sec=30`,
      '-c', `${key}.tool_timeout_sec=${CODEX_MCP_TOOL_TIMEOUT_SEC}`, '-c', `${key}.default_tools_approval_mode="approve"`);
  }
  return { args, env };
}

export function mcpResultText(result) {
  if (typeof result === 'string') return result;
  const content = result && Array.isArray(result.content) ? result.content : null;
  if (content && content.length && content.every((c) => c && c.type === 'text' && typeof c.text === 'string')) return content.map((c) => c.text).join('');
  return JSON.stringify(result ?? '');
}

export function codexModelPriced(model) {
  const m = model == null || model === '' ? CODEX_DEFAULT_MODEL : model;
  const endpoint = findCodexEndpointEntry(m);
  if (endpoint) return !!endpoint.cost;
  if (typeof m !== 'string') return false;
  return Object.hasOwn(CODEX_PRICES, m.trim().toLowerCase());
}

export function codexEffortFor(model, effort, { cliDefault = false } = {}) {
  if (!effort) return null;
  const id = model || (cliDefault ? null : CODEX_DEFAULT_MODEL);
  return effortWithin(effort, (id && codexModelEfforts(id)) || CODEX_DEFAULT_EFFORTS);
}

export const CODEX_RESUME_NOT_FOUND_RE = /no rollout found for (?:thread|conversation) id/i;
export function codexResumeNotFound(err) { return CODEX_RESUME_NOT_FOUND_RE.test(String((err && err.message) || err || '')); }

export function tomlString(s) {
  const body = String(s).replace(/[\u0000-\u001f\u007f"\\]/g, (ch) => {
    if (ch === '"') return '\\"';
    if (ch === '\\') return '\\\\';
    if (ch === '\n') return '\\n';
    if (ch === '\r') return '\\r';
    if (ch === '\t') return '\\t';
    return `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
  });
  return `"${body}"`;
}

export function buildCodexArgs({ systemPrompt, model, effort, resumeThreadId, addDirs, sandbox, images, lockdown, mcp } = {}) {
  const mode = sandbox === 'read-only' ? 'read-only' : 'workspace-write';
  const dirs = mode === 'read-only' ? [] : (Array.isArray(addDirs) ? addDirs.filter((d) => typeof d === 'string' && d) : []);
  // Why: -i takes several values: put last, it would swallow the "-" that stands for the stdin prompt.
  const imgs = (Array.isArray(images) ? images.filter((p) => typeof p === 'string' && p) : []).flatMap((p) => ['-i', p]);
  // Why: Without --ignore-user-config codex loads the user's own MCP servers and hooks, which no Worca rule covers.
  const args = ['exec'];
  if (resumeThreadId) {
    args.push('resume', resumeThreadId, ...imgs, '--json', '--skip-git-repo-check', '--ignore-user-config', '-c', `sandbox_mode="${mode}"`);
    if (dirs.length) args.push('-c', `sandbox_workspace_write.writable_roots=[${dirs.map(tomlString).join(',')}]`);
  } else {
    args.push(...imgs, '--json', '--skip-git-repo-check', '--ignore-user-config', '--sandbox', mode);
  }
  args.push(...(Array.isArray(lockdown) ? lockdown : mode === 'read-only' ? CODEX_SHELL_OFF : []));
  if (Array.isArray(mcp)) args.push(...mcp);
  if (model) args.push('-m', String(model));
  if (effort) args.push('-c', `model_reasoning_effort=${tomlString(effort)}`);
  if (systemPrompt) args.push('-c', `developer_instructions=${tomlString(systemPrompt)}`);
  if (!resumeThreadId) for (const d of dirs) args.push('--add-dir', d);
  args.push('-');
  return args;
}

const ZERO_USAGE = Object.freeze({ input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0 });

function readUsage(u) {
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    input: n(u?.input_tokens), cached: n(u?.cached_input_tokens), cacheWrite: n(u?.cache_write_input_tokens),
    output: n(u?.output_tokens), reasoning: n(u?.reasoning_output_tokens),
  };
}

function diffUsage(now, prior) {
  const out = {};
  for (const k of Object.keys(ZERO_USAGE)) out[k] = Math.max(0, (now[k] || 0) - (prior?.[k] || 0));
  return out;
}

export { CODEX_PRICES };

export function estimateCodexCostUsd(model, usage) {
  const lc = typeof model === 'string' ? model.trim().toLowerCase() : '';
  const price = lc && Object.hasOwn(CODEX_PRICES, lc) ? CODEX_PRICES[lc] : undefined;
  if (!price || !usage) return null;
  const input = Number(usage.input) || 0;
  const cached = Math.min(Number(usage.cached) || 0, input);
  const output = Number(usage.output) || 0;
  const [inRate, outRate] = price;
  return ((input - cached) * inRate + cached * codexCachedRate(price) + output * outRate) / 1e6;
}

function claudeStyleUsage(d) {
  return {
    input_tokens: Math.max(0, d.input - d.cached), cache_read_input_tokens: d.cached,
    cache_creation_input_tokens: d.cacheWrite, output_tokens: d.output,
  };
}

const text = (v) => (typeof v === 'string' ? v : '');

export function createCodexNormalizer({ model, priorUsage = null, unpriced = false, subagent = null } = {}) {
  const texts = [];
  const collab = new Set();
  const startedTools = new Set();
  let failed = null;
  let lastError = null;
  let turnCompleted = false;
  let lastUsage = priorUsage ? { ...ZERO_USAGE, ...priorUsage } : null;

  function collabEvents(item, completed) {
    const out = [];
    if (!collab.has(item.id)) {
      collab.add(item.id);
      const prompt = text(item.prompt);
      const tool = text(item.tool);
      const label = prompt || (tool === 'wait' || tool === 'wait_agent' ? 'Codex sub-agents' : `Codex sub-agents: ${tool.replace(/_/g, ' ') || 'call'}`);
      const named = text(item.agent_type) || (Array.isArray(item.receiver_agents) ? item.receiver_agents.filter(Boolean).join(',') : '');
      const type = named || subagent?.type || null;
      const runModel = subagent?.model || model || null;
      out.push({ type: 'subagent', event: 'spawn', toolUseId: item.id, label, description: prompt || label,
        ...(type ? { subagentType: type } : {}), ...(runModel ? { model: runModel } : {}) });
    }
    if (completed) {
      const states = Array.isArray(item.agents_states) ? item.agents_states : Object.values(item.agents_states || {});
      const failed = states.some((s) => /fail|error|abort|decline/i.test(String(s?.status ?? '')));
      out.push({ type: 'subagent', event: failed ? 'error' : 'finish', toolUseId: item.id });
    }
    return out;
  }

  const mcpCall = (it) => ({ name: `mcp__${text(it.server)}__${text(it.tool)}`, input: it.arguments ?? {}, toolUseId: it.id });
  const bashCall = (it) => ({ name: 'Bash', input: { command: text(it.command) }, toolUseId: it.id });
  const searchCall = (it) => ({ name: 'WebSearch', input: { query: text(it.query) }, toolUseId: it.id });
  const startedCall = (it) => (it.type === 'mcp_tool_call' ? mcpCall(it) : it.type === 'command_execution' ? bashCall(it) : null);
  const finish = (it, call, res) => {
    const result = { type: 'toolResult', parentId: null, meta: null, results: [res] };
    return startedTools.has(it.id) ? [result] : [{ type: 'tool', parentId: null, calls: [call] }, result];
  };

  function item(evt) {
    const it = evt.item;
    if (!it || typeof it !== 'object' || typeof it.id !== 'string') return [];
    const completed = evt.type === 'item.completed';
    if (it.type === 'collab_tool_call') return collabEvents(it, completed);
    if (!completed) {
      // Why: An Ask chat's watchdog stops a shell command by this row: sent at completion, it comes too late.
      const call = evt.type === 'item.started' && !startedTools.has(it.id) ? startedCall(it) : null;
      if (!call) return [];
      startedTools.add(it.id);
      return [{ type: 'tool', parentId: null, calls: [call] }];
    }
    switch (it.type) {
      case 'agent_message': {
        const t = text(it.text);
        if (!t) return [];
        texts.push(t);
        return [{ type: 'text', text: t, parentId: null, from: 'assistant', blocks: [t], messageId: it.id }];
      }
      case 'command_execution': {
        const out = text(it.aggregated_output);
        return finish(it, bashCall(it), { toolUseId: it.id, isError: it.exit_code !== 0 || it.status === 'failed', text: out, content: out });
      }
      case 'file_change': {
        const changes = Array.isArray(it.changes) ? it.changes : [];
        const failed = it.status === 'failed';
        const calls = changes.map((c, i) => ({ name: 'Edit', input: { file_path: text(c?.path) }, toolUseId: `${it.id}:${i}` }));
        const results = changes.map((c, i) => ({ toolUseId: `${it.id}:${i}`, isError: failed, text: text(c?.kind), content: text(c?.kind) }));
        return calls.length ? [{ type: 'tool', parentId: null, calls }, { type: 'toolResult', parentId: null, meta: null, results }] : [];
      }
      case 'mcp_tool_call': {
        const failed = it.status === 'failed' || it.result?.is_error === true || it.result?.isError === true;
        const out = failed && it.error ? text(it.error?.message) : mcpResultText(it.result);
        return finish(it, mcpCall(it), { toolUseId: it.id, isError: failed, text: out, content: out });
      }
      case 'web_search':
        return finish(it, searchCall(it), { toolUseId: it.id, isError: false, text: '', content: '' });
      case 'reasoning': {
        const t = text(it.text);
        return t.trim() ? [{ type: 'thinking', text: t, parentId: null, messageId: it.id }] : [];
      }
      case 'error':
        return text(it.message) ? [{ type: 'stderr', stream: 'err', text: `codex: ${it.message}` }] : [];
      default:
        return [];
    }
  }

  function push(line) {
    let evt = line;
    if (typeof line === 'string') {
      const t = line.trim();
      if (!t.startsWith('{')) return [];
      try { evt = JSON.parse(t); } catch { return []; }
    }
    if (!evt || typeof evt !== 'object') return [];
    switch (evt.type) {
      case 'thread.started':
        return typeof evt.thread_id === 'string'
          ? [{ type: 'session', sessionId: CODEX_SESSION_PREFIX + evt.thread_id, model: model ?? null, init: true }] : [];
      case 'item.started':
      case 'item.completed':
        return item(evt);
      case 'error':
        lastError = text(evt.message) || 'codex reported an error';
        return [{ type: 'stderr', stream: 'err', text: `codex: ${lastError}` }];
      case 'turn.failed':
        failed = text(evt.error?.message) || lastError || 'codex turn failed';
        return [];
      case 'turn.completed': {
        turnCompleted = true;
        const cumulative = readUsage(evt.usage);
        const delta = diffUsage(cumulative, lastUsage);
        lastUsage = cumulative;
        const cost = unpriced ? null : estimateCodexCostUsd(model, delta);
        return [{
          type: 'result', text: texts.join('\n'), isError: false, usage: claudeStyleUsage(delta),
          ...(cost != null ? { costUsd: cost } : {}),
        }];
      }
      default:
        return [];
    }
  }

  const error = () => failed || (turnCompleted ? null : lastError);
  return { push, finish: () => ({ text: texts.join('\n'), error: error(), cumulativeUsage: lastUsage, completed: turnCompleted }) };
}

const CODEX_ERRORS = Object.freeze({
  model: /model[ _]not[ _]found|does not exist or you do not have access|no access to this model/i,
  modelFirst: true,
  auth: /\b40[13]\b|unauthorized|not logged in|please run .*login|codex login|invalid api key|authentication/i,
  usageLimit: /usage_limit_exceeded|hit your[^.]*\blimit\b|reached your[^.]*\blimit\b|\blimit\b[^.]*\bresets?\b|usage limit[\s\S]*?(?:try again|resets?)/i,
  network: /stream (?:error|disconnected)|unexpected EOF|other side closed/i,
});

export function classifyCodexError(err) {
  if (err && typeof err === 'object' && 'errorClass' in err && err.errorClass !== undefined) return err.errorClass;
  return classifyEngineError(String((err && err.message) || err || ''), CODEX_ERRORS);
}

export function parseLoginStatus({ code, stdout = '', stderr = '' } = {}) {
  const all = `${stdout}\n${stderr}`;
  if (/not logged in/i.test(all)) return false;
  if (/logged in/i.test(all)) return true;
  if (code === 1) return false;
  return null;
}

export async function codexPreflight({ bin = codexDefaultBin(), timeoutMs = 10000, signIn = true } = {}) {
  const r = await probeCli(CODEX_CLI, bin, ['login', 'status'], { timeout: timeoutMs });
  if (r.refusal) return r;
  if (r.code === null) return { warning: `could not check the codex sign-in (${r.message})` };
  if (!signIn) return {};
  const signedIn = parseLoginStatus(r);
  if (signedIn === false) return { refusal: `${bin} is not signed in; run \`codex login\``, cause: 'signin' };
  return signedIn === null ? { warning: `could not tell whether ${bin} is signed in (\`codex login status\` said nothing recognizable)` } : {};
}

export function parseCodexFeatures(stdout = '') {
  return new Set(String(stdout).split('\n').map((l) => l.trim().split(/\s+/)[0]).filter((n) => /^[a-z][a-z0-9_]*$/.test(n)));
}

export async function codexAskSupport({ bin = codexDefaultBin(), timeoutMs = 10000 } = {}) {
  const r = await probeCli(CODEX_CLI, bin, ['features', 'list'], { timeout: timeoutMs });
  if (r.refusal) return { refusal: r.refusal };
  if (r.code === null) return { refusal: `could not ask ${bin} which features it has (${r.message})` };
  const have = r.code ? new Set() : parseCodexFeatures(r.stdout);
  const missing = CODEX_ASK_FEATURES.filter((f) => !have.has(f));
  return missing.length ? { refusal: `this codex cannot switch off ${missing.join(', ')} for a chat; update codex to ${CODEX_ASK_MIN_VERSION} or newer` } : {};
}

const defaultUsageDir = () => join(worcaHome(), 'engines', 'codex', 'usage');
const usageFile = (dir, thread) => join(dir, `${thread.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);

function loadUsage(dir, thread) {
  try { return { ...ZERO_USAGE, ...JSON.parse(readFileSync(usageFile(dir, thread), 'utf8')) }; } catch { return null; }
}
function storeUsage(dir, thread, usage) {
  try { mkdirSync(dir, { recursive: true }); writeFileSync(usageFile(dir, thread), JSON.stringify(usage)); } catch {}
}

export async function runCodexProcess({
  cwd = process.cwd(), systemPrompt = '', prompt = '', model: namedModel, effort, onEvent, signal,
  bin = codexDefaultBin(), resumeSessionId, addDirs, writableDirs, sandbox, envScrub, envAllowlist, asAgent, usageDir = defaultUsageDir(),
  mcpConfigPath, spawnEnv: runSpawnEnv, redactValues, maxTurns, images, askLockdown,
  permissionRules, allowedTools, agents, appendSubagentSystemPrompt, cliDefault, tryGuard = null, execEnv,
} = {}) {
  const remote = execEnv?.remote ? execEnv : null;
  const model = namedModel || (cliDefault === true ? undefined : CODEX_DEFAULT_MODEL);
  let endpoint = null; let home = null; let roleDir = null;
  let sawThread = null;
  return runEngineTurn({
    cli: CODEX_CLI, name: 'codex', sessionOf: codexThreadOf, sessionKind: 'a codex thread', classify: classifyCodexError,
    secrets: () => {
      endpoint = codexEndpointSpawn(model);
      return [...(Array.isArray(redactValues) ? redactValues : []), ...(endpoint ? endpoint.secrets : [])];
    },
    tap: (e) => { if (e.type === 'session') sawThread = codexThreadOf(e.sessionId); },
    prepare: async ({ session: thread, emit, defer }) => {
      sawThread = thread;
      if (remote && bin !== 'codex') emit({ type: 'stderr', stream: 'err', text: `[worca] codex: ${bin} (this machine's binary) is ignored; the ${remote.label} runs its own pinned codex` });
      const exe = remote ? 'codex' : bin;
      const guardOn = hostGuardEnabled() && !remote;
      let sys = guardOn ? [hostGuardSystemPrompt(process.pid), systemPrompt].filter(Boolean).join('\n\n') : systemPrompt;
      let stdin = String(prompt ?? '');
      if (sys && tomlString(sys).length > ARGV_INLINE_LIMIT) { stdin = foldSystemPrompt(sys, stdin); sys = ''; }
      const lockdown = Array.isArray(askLockdown) ? askLockdown : CODEX_ASK_LOCKDOWN;
      if (askLockdown && (!Array.isArray(lockdown) || !lockdown.length)) throw new Error(`${bin}: this codex cannot be locked down for a chat (its image viewer and sub-agents stay on). Chat on Codex is unavailable`);
      const dirs = [...new Set([...(addDirs || []), ...(writableDirs || [])])];
      if (sandbox !== 'read-only') {
        const inHome = writableRootsInWorcaHome({ cwd, roots: dirs });
        if (inHome.length) throw new Error(`${bin}: refusing to start codex; it would be able to write ${inHome.join(', ')}, inside Worca's home (${worcaHome()}), where Worca keeps its database, settings and plugins; codex cannot hold the rules that protect them`);
      }
      const scrub = envScrub || sandbox === 'read-only';
      const envOpts = { envScrub: scrub, envAllowlist, prefixes: ['CODEX_', 'OPENAI_'], hostPid: guardOn ? process.pid : null };
      const plan = codexRulePlan(permissionRules);
      let mcpServers = null;
      if (mcpConfigPath && remote) {
        let servers = {};
        try { servers = readMcpConfig(mcpConfigPath, bin)?.mcpServers || {}; } catch {}
        const why = Object.entries(servers).map(([n, s]) => `${n} (${typeof s?.command === 'string' ? 'a command on the worca host' : 'codex attaches command servers only'})`);
        if (why.length) emit({ type: 'stderr', stream: 'err', text: `[worca] MCP servers not attached on codex in the ${remote.label}: ${why.join(', ')}` });
      } else if (mcpConfigPath) {
        const doc = readMcpConfig(mcpConfigPath, bin);
        const all = doc && typeof doc.mcpServers === 'object' ? doc.mcpServers : {};
        const problems = codexMcpProblems(all);
        const unattachable = new Set(problems.map((p) => p.name));
        if (unattachable.size) emit({ type: 'stderr', stream: 'err', text: `[worca] MCP servers not attached on codex; ${describeUnattachableMcp('codex', problems)}` });
        const from = composeSpawnEnv({ ...envOpts, runEnv: cleanRunEnv(runSpawnEnv) }).env;
        mcpServers = expandMcpRefs(Object.fromEntries(Object.entries(all).filter(([n]) => !unattachable.has(n) && !plan.mcpServersOff.includes(n)).map(([n, srv]) => [n, scopeLauncherEnv(srv)])), from);
      }
      const serverEnv = codexMcpOverrides(mcpServers).env;
      const askEnv = askLockdown ? cleanRunEnv(runSpawnEnv) : null;
      const ownEnv = { ...serverEnv, ...(askEnv ?? {}) };
      const role = Array.isArray(allowedTools) && allowedTools.some((t) => t === 'Agent' || t === 'Task') && !askLockdown
        ? codexInvestigatorRole({ agents, subagentSystemPrompt: appendSubagentSystemPrompt, inheritModel: !!endpoint, parentModel: model }) : null;
      const { env } = composeSpawnEnv({ ...envOpts, ...(Object.keys(ownEnv).length ? { runEnv: ownEnv } : {}), ...(tryGuard ? { tryGuard } : {}) });
      // Why: Without this the agent's git could find a repository above a run that has no project.
      carryRunScratch(env, runSpawnEnv);
      if (!remote && plan.prefixes.length) env.CODEX_HOME = guardedCodexHome(codexRulesFile(plan.prefixes));
      home = (env.CODEX_HOME && String(env.CODEX_HOME).trim()) || join(homedir(), '.codex');
      if (thread && !remote) bringCodexThreadHome(home, thread);
      const extra = [];
      if (plan.shellOff && sandbox !== 'read-only' && !askLockdown) extra.push(...CODEX_SHELL_OFF);
      if (plan.webSearchOff) extra.push('-c', 'web_search="disabled"');
      if (role) {
        try {
          // Why: A folder of its own: the whole folder is uploaded, and the shared one holds other runs' role files.
          if (remote) { roleDir = mkdtempSync(join(tmpdir(), 'worca-codex-role-')); defer(() => rmSync(roleDir, { recursive: true, force: true })); }
          const dir = roleDir ?? join(worcaHome(), 'tmp', 'codex-roles');
          mkdirSync(dir, { recursive: true });
          const roleFile = join(dir, `${CODEX_INVESTIGATOR_ROLE}-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.toml`);
          defer(() => rmSync(roleFile, { force: true }));
          writeFileSync(roleFile, role.toml, { mode: 0o600 });
          extra.push('-c', `agents.${CODEX_INVESTIGATOR_ROLE}.description=${tomlString(role.description)}`,
            '-c', `agents.${CODEX_INVESTIGATOR_ROLE}.config_file=${tomlString(roleFile)}`);
        } catch {}
      }
      const mcp = codexMcpOverrides(mcpServers, { passEnv: Object.keys(env), disabledTools: plan.mcpToolsOff });
      let route = null; let closeRoute = null;
      if (remote) {
        route = remote.openEngineRoute('codex', { endpoint, spawnEnv: env });
        closeRoute = () => remote.closeEngineRoute(route.id, emit, { cost: true });
        defer(closeRoute);
        extra.push(...route.args);
      } else if (endpoint) {
        // Why: Only now: codexMcpOverrides above passes every name in env to each
        // MCP server, and this key must not reach them.
        Object.assign(env, endpoint.env); extra.push(...endpoint.args);
      }
      const sentEffort = codexEffortFor(model, effort, { cliDefault: !model });
      if (effort && sentEffort !== effort) {
        emit({ type: 'stderr', stream: 'err', text: `[worca] codex: ${model || "codex's default model"} does not take effort "${effort}"; ${sentEffort ? `running at "${sentEffort}"` : 'running at its own default'}` });
      }
      const args = buildCodexArgs({ systemPrompt: sys, model: endpoint ? endpoint.model : model, effort: sentEffort, resumeThreadId: thread, addDirs: dirs, sandbox, mcp: [...mcp.args, ...extra],
        ...(askLockdown ? { lockdown, images } : {}) });
      let childEnv = env;
      if (remote) {
        const rules = plan.prefixes.length ? [{ rel: 'rules/worca.rules', data: codexRulesFile(plan.prefixes) }] : [];
        const routed = remote.envFor(env, { engine: 'codex', route });
        await remote.ensureCli(exe);
        childEnv = { ...routed, ...(await remote.engineHome('codex', { files: rules, remove: rules.length ? [] : ['rules/worca.rules'] })) };
      }
      return {
        file: exe, cwd, env: childEnv, stdin, asAgent: remote ? false : asAgent, stagedDir: roleDir, execEnv: remote,
        ...(route ? { wrapEvents: (on) => remote.meteredEvents(route.id, on, { cost: true }), spawn: { cleanup: closeRoute } } : {}),
        cap: askLockdown ? null : turnCapOf(maxTurns),
        attempt: () => ({ args, normalizer: createCodexNormalizer({ model, priorUsage: thread ? loadUsage(usageDir, thread) : null, unpriced: !!endpoint,
          subagent: role ? { type: CODEX_INVESTIGATOR_ROLE, model: role.model } : null }) }),
      };
    },
    afterAttempt: () => { if (roleDir) remote.removeUploaded(roleDir); },
    mergeError: (err, final) => (err.stream === 'err' ? `${bin}: ${final.error}: ${err.message}` : null),
    settle: ({ emit, final }) => {
      if (!sawThread) return;
      const now = final.completed || remote ? null : codexRolloutUsage(home, sawThread);
      if (now) {
        const delta = diffUsage(now, final.cumulativeUsage);
        if (Object.values(delta).some((v) => v > 0)) {
          const cost = endpoint ? null : estimateCodexCostUsd(model, delta);
          emit({ type: 'result', subtype: 'error_during_execution', isError: true, text: '', usage: claudeStyleUsage(delta),
            ...(cost != null ? { costUsd: cost } : {}) });
        }
      }
      const usage = now || final.cumulativeUsage;
      if (usage) storeUsage(usageDir, sawThread, usage);
      if (!remote) {
        try { const lim = codexRolloutLimits(home, sawThread); if (lim) recordUsageReading('codex', lim); } catch {}
      }
    },
  }, { bin, signal, onEvent, redactValues, resumeSessionId, askLockdown });
}

export const codexChat = makeChatDescriptor({
  engine: 'codex',
  lockdown: () => CODEX_ASK_LOCKDOWN,
  bin: codexDefaultBin,
  noLockdownMessage: "Chat on Codex is unavailable: this codex version cannot switch off its image viewer (which reads any image on disk) or its sub-agents, and a chat must stay inside its own files. Use a Claude chat.",
  askSupport: (o, impl = codexAskSupport) => impl(o),
  preflight: ({ model } = {}, impl = codexPreflight) => impl({ signIn: !hasCodexEndpoint(model) }),
  listRates: (model) => { const m = model || CODEX_DEFAULT_MODEL; return findCodexEndpointEntry(m) ? null : openaiListRates(m); },
  resumeNotFound: codexResumeNotFound,
  shellTrippedMessage: 'OpenAI Codex tried to run a shell command although its shell was switched off; worca stopped the turn.',
  titles: true,
  suggestionModel: 'gpt-5.6-luna',
  turnImages: true,
  signIn: () => ['CODEX_', 'OPENAI_'],
  metaTools: ['mcp__codex__list_mcp_resources', 'mcp__codex__list_mcp_resource_templates', 'mcp__codex__read_mcp_resource'],
  prompt: {
    cli: "the Codex CLI with Codex's own sign-in",
    attachments: `Image attachments are different: you see an image with the message it came with; read_attachment returns any image attachment itself as content[1] of its result — called directly, the image is attached to the result; called from exec, pass that block to image() to look at it again. A Codex chat cannot view a PDF: read_attachment returns only its kind and size, and ${chatEnginesTaking('pdfs')} chats can.`,
    composerBinary: 'An image arrives with the message that carried it — you see it there; read_attachment returns it again as content[1] of its result (called from exec, pass that block to image()). A Codex chat cannot view a PDF.',
    webOff: "Codex's own web search stays off.",
  },
});
