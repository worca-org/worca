// src/core/engines/gemini.mjs
// The Antigravity CLI (`agy`) adapter (replaces deprecated Gemini CLI in the `gemini` engine slot):
// `agy --input-format stream-json --output-format stream-json` argv, NDJSON stdin/stdout normalized into
// worca's event vocabulary (no cost: Antigravity reports tokens only), error classes, run-start preflight,
// guardrail rules via `--settings`, workspace MCP config in `.agents/mcp_config.json`, and `agy models` discovery.
//
// Verified against agy 1.5.29:
// - Stdin takes one NDJSON user message per line: `{"event":"user","message":{"content":"..."}}` (no argv size limit).
// - Stdout streams NDJSON events:
//   * `{"event":"init","conversation_id":"<uuid>","init":{"model":"...","cwd":"...","tools":[...]}}`
//   * `{"event":"step_update","step_update":{"step_index":N,"state":"ACTIVE"|"DONE"|"ERROR","step_type":"agent_response","text_delta":"..."}}`
//   * `{"event":"step_update","step_update":{"step_index":N,"state":"ACTIVE"|"DONE"|"ERROR","step_type":"tool","tool_name":"...","tool_info":{"name":"...","parameters":{...},"output":"..."}}}`
//   * `{"event":"result","result":{"conversation_id":"...","status":"SUCCESS"|"ERROR","response":"...","error":"...","usage":{"input_tokens":...,"output_tokens":...,"thinking_tokens":...,"cache_read_tokens":...}}}`
// - `--resume <conversation_id>` resumes an existing conversation.
// - `--dangerously-skip-permissions` auto-approves tool calls in headless runs; `--disable-slash-commands` prevents
//   prompts starting with `/` from triggering CLI slash commands.
// - `--settings <path>` applies session-only settings JSON (`permissions.deny`, `permissions.allow`) without mutating
//   user settings. An org admin policy ("Proceed in sandbox") can override `--dangerously-skip-permissions`; then only
//   `permissions.allow` rules let a headless turn run commands or write files (agyAllowRules, agy 1.5.31).
// - `--add-dir <dir>` adds extra workspace directories (repeatable).
// - `--model <id>` selects the model and `--effort <level>` selects reasoning effort (none|low|medium|high|xhigh|max).
// - `agy models` lists available `<id>  <Display Label>` models for the signed-in account.
import { closeSync, fstatSync, readSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { worcaHome } from '../projects.mjs';
import { hostGuardEnabled, hostGuardSystemPrompt } from '../host-guard.mjs';
import { CAPABILITY_KEYS, mcpProblems } from './capabilities.mjs';
import { writeProjectFiles, restoreProjectFiles } from './project-files.mjs';
import { execCli, cliRefusal, installHint, probeCli } from './exec-cli.mjs';
import { GEMINI_CLI, agyBinOf, isRetiredGeminiBin, RETIRED_GEMINI_HINT } from './cli-specs.mjs';
import { composeSpawnEnv, cleanRunEnv, writableRootsInWorcaHome, storeProjectDirs, ruleDirs } from './spawn.mjs';
import { classifyEngineError } from '../recoverable-error.mjs';
import { openRegularFileSync } from '../regular-file.mjs';
import { parseJsonOr } from '../json-file.mjs';
import { AGY_FIXED_EFFORT_RE } from '../model-env.mjs';
import { readSettings } from '../settings.mjs';
import { EFFORT_RANK, effortWithin } from '../../shared/connections.mjs';
import { catalogueEfforts } from './model-efforts.mjs';
import { runEngineTurn, storedSessionOf, commandRuleBody, readMcpServers, foldSystemPrompt, turnCapOf } from './turn.mjs';
import { noteGeminiModel, fetchGeminiQuota } from '../gemini-quota.mjs';
import { recordUsageReading } from '../usage-limits.mjs';
import { redactHead } from '../ask/redact.mjs';

/** Read at call time (not import time), so a test or server child can override it after import (cli-specs.mjs agyBinOf). */
export const geminiDefaultBin = () => agyBinOf(process.env);
export const GEMINI_SESSION_PREFIX = 'gemini:';
/** Instruction files Antigravity reads from the workspace root. */
export const GEMINI_INSTRUCTION_FILES = Object.freeze(['AGENTS.md', 'GEMINI.md']);

const GEMINI_FALSE = new Set(['systemPromptFlag', 'allowedTools', 'cost', 'subagents', 'hookTelemetry', 'skills', 'subagentSystemPrompt', 'turnBudget']);
export const geminiCapabilities = Object.freeze(Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, !GEMINI_FALSE.has(k)])));

/** What the gate and the run log say about the rules Antigravity holds only in part. */
export const GEMINI_RULE_TERMS = Object.freeze({
  kind: 'command and path rules',
  reach: 'a command rule matches the start of the command, so a wrapper (env, a VAR= prefix) or another program gets past it, and an exact Read, Edit or Write path rule (a file, or a folder with /**) stops Antigravity\'s file tools, not its shell (other glob path rules are not enforced)',
});

export const GEMINI_RESUME_NOT_FOUND_RE = /conversation\b[^.\n]*not found|invalid conversation|failed to resume|session not found|no conversation found/i;
export const GEMINI_SIGNED_OUT_HINT = 'run `agy login` once in a terminal and sign in with Google';

// ── `agy models` (catalogue import source) ───────────────────────────────────

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/;

/** Parse `agy models` stdout (`<id>   <Display Name>`), stripping spinner frames and ANSI sequences. Pure. */
export function parseAgyModels(stdout) {
  const out = [];
  const seen = new Set();
  for (const rawLine of String(stdout || '').split(/\n/)) {
    // Spinner lines overwrite with `\r`: keep only the final carriage-return segment.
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
/** A suffix that is one of agy's `--effort` values (GEMINI_EFFORTS: none|low|medium|high|xhigh|max). `-minimal` is not:
 *  `--effort` has no `minimal`, so a `-minimal` id cannot become its base plus an effort and stays a model of its own. */
const AGY_VARIANT_SUFFIX_RE = /-(?:none|low|medium|high|xhigh|max)$/i;
const AGY_EFFORT_LABEL_RE = /\s*\((?:none|low|medium|high|extra high|max)\)\s*$/i;

/** Split an effort-suffixed `agy models` id (`gemini-4-neon-xhigh`, "Gemini Neon (Extra High)") into its base model and
 *  effort; null when the id has no suffix `--effort` takes (`-minimal` included: see AGY_VARIANT_SUFFIX_RE). `baseName`
 *  is the label without its effort tail (the base id when the label has none). Pure. */
export function agyVariantBase(id, name) {
  const sid = String(id || '');
  const m = AGY_VARIANT_SUFFIX_RE.exec(sid);
  if (!m) return null;
  const base = sid.slice(0, m.index);
  const label = String(name || '').trim();
  const stripped = label.replace(AGY_EFFORT_LABEL_RE, '').trim();
  return { base, baseName: stripped && stripped !== label ? stripped : base, effort: m[0].slice(1).toLowerCase() };
}

/** Merge the `agy models` rows into base models, one per base id, each with the efforts agy lists for it (EFFORT_RANK
 *  order). A base with two or more suffixed rows, or one suffixed row plus the plain base row, becomes one merged model;
 *  a lone suffixed row (no evidence the bare id runs) and a plain row stay as listed, with `efforts: []`. `variants` are
 *  the listed ids the row stands for, in listed order. First-seen order. Pure. */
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

/** The effort an `agy` spawn of `model` sends: null for no pick or a model with a fixed tier (AGY_FIXED_EFFORT_RE),
 *  else the pick kept within the model's own `efforts` (agy refuses one it does not list); with no list it passes through. */
export function geminiEffortFor(model, effort, { efforts } = {}) {
  if (!effort) return null;
  if (model && AGY_FIXED_EFFORT_RE.test(String(model))) return null;
  if (!Array.isArray(efforts) || !efforts.length) return effort;
  return effortWithin(effort, efforts) || effort;
}

/** Query the installed `agy` CLI for available models (`agy models`). Read fresh per call.
 *  @returns {Promise<Array<{id:string, name:string}>>} */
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

// ── permission rules ─────────────────────────────────────────────────────────

const AGY_GLOB_RE = /[*?[\]{}]/;

/** `mcp__server__tool` -> {server, tool}; `mcp__server` and `mcp__server__*` -> {server, tool: null}; else null. */
function mcpRuleParts(rule) {
  const m = /^mcp__(.+?)(?:__(.+))?$/.exec(String(rule).trim());
  if (!m || !m[1]) return null;
  return { server: m[1], tool: m[2] && m[2] !== '*' ? m[2] : null };
}

/**
 * Translate a Claude path rule body into an exact path Antigravity's `read_file(...)` / `write_file(...)` deny rules
 * match (verified live on agy 1.5.30: exact paths and bare `*` match; glob patterns like `.env*`, `sub/*`, `**\/*.pem`
 * do NOT match and return null so the caller reports them as unenforced).
 * - `*` or `**` → `'*'` (matches the whole tool, same as bare `Read`/`Edit`/`Write`)
 * - `<folder>/**` → the folder's path: a folder rule blocks every file inside it, at any depth, for reads and writes,
 *   and matches whole path segments (`secrets` does not block `secrets-public`), verified live on agy 1.5.30, so it
 *   holds exactly what Claude's `<folder>/**` means. The folder itself must be glob-free; `/**` is the project
 *   (`cwd`), `//**` the filesystem root, `~/**` the home folder.
 * - `//abs/path` → `'/abs/path'` (Claude filesystem-absolute form)
 * - `~` or `~/rel` → resolved under `home`
 * - `/rel` → resolved under `cwd` (Claude project-root form)
 * - `rel` or `./rel` → resolved under `cwd`
 */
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

/**
 * Translate Worca's DENY permission rules into Antigravity `permissions.deny` `action(target)` rules
 * (antigravity.google/docs/permissions): `command(...)`, `read_file(...)`, `write_file(...)`,
 * `read_url(...)`, `execute_url(...)`, `download_url(...)`, `mcp(server/tool)` / `mcp(server/*)`.
 * Held: bare Bash/Read/Edit/Write/MultiEdit/WebFetch (and `Read(*)` etc.), MCP server/tool rules.
 * Partial (GEMINI_RULE_TERMS): command prefix rules (`command(prefix)`) and exact path rules translated to absolute
 * paths (`read_file(<abs>)`, `write_file(<abs>)`).
 * Folder rules (`Read(/secrets/**)`) become the folder's absolute path, which agy holds for everything inside it.
 * Unenforced: other glob path rules (`Read(.env*)`, `Read(**\/*.pem)`, …), Glob, Grep, WebSearch and anything else.
 * `cwd` may be a list: the same folder in several spellings, each with its own rules.
 * @returns {{deny:string[], partial:string[], unenforced:string[]}}
 */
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

/**
 * The commands an AGY agent may run in the sandbox without asking when the account's admin policy overrides
 * `--dangerously-skip-permissions` (Terminal command auto execution = "Proceed in sandbox"): headless agy cannot ask,
 * so anything not allowed here is denied. None of them may leave the sandbox unless also listed in
 * settings.agyUnsandboxedCommands. settings.agyAllowCommands replaces this list. Each entry is a command
 * prefix (agy matches the start of the command; each part of `a && b` must be allowed). Wrappers that run another
 * program (env, sh, bash, xargs, sudo) are left out on purpose: one rule for them would let any program through.
 */
export const AGY_DEFAULT_ALLOW_COMMANDS = Object.freeze([
  'cd', 'pwd', 'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'find', 'sed', 'awk', 'sort', 'uniq', 'cut', 'tr',
  'diff', 'echo', 'printf', 'test', 'true', 'which', 'file', 'stat', 'date', 'jq', 'tee',
  'mkdir', 'touch', 'cp', 'mv', 'rm',
  'git', 'node', 'npm', 'npx', 'pnpm', 'yarn', 'make', 'python3', 'python', 'pytest',
]);

/** A settings.json list of command prefixes: trimmed strings, non-strings and blanks dropped; null when unset or not an array. */
function commandListSetting(key) {
  const v = readSettings()[key];
  if (!Array.isArray(v)) return null;
  return v.filter((c) => typeof c === 'string').map((c) => c.trim()).filter(Boolean);
}

/** settings.agyAllowCommands: the commands an Antigravity (AGY) agent may run in the sandbox without asking, replacing
 *  AGY_DEFAULT_ALLOW_COMMANDS, or null. Read per spawn. No UI. */
export function agyAllowCommandsSetting() { return commandListSetting('agyAllowCommands'); }

/** settings.agyUnsandboxedCommands: the commands an AGY agent may also run OUTSIDE the sandbox when the sandbox blocks
 *  them (agy `unsandboxed(x)`), or null. Nothing leaves the sandbox unless listed here on purpose. Read per spawn. No UI. */
export function agyUnsandboxedCommandsSetting() { return commandListSetting('agyUnsandboxedCommands'); }

/** A rule target agy's `action(target)` syntax cannot hold exactly: parentheses, a line break, or glob characters
 *  (`command(*)` / `unsandboxed(*)` deny everything on agy 1.5.31). */
const AGY_UNHOLDABLE_TARGET_RE = /[()\n\r*?[\]{}]/;

/**
 * AGY `permissions.allow` rules (verified live on agy 1.5.31 under a "Proceed in sandbox" admin policy, where the
 * sandbox starts but cannot write, not even in the workspace):
 * - `write_file(<dir>)` lets agy's file tools write anywhere inside cwd and each writable dir;
 * - `command(x)` runs `x` in the sandbox without asking: every entry of `commands`;
 * - `unsandboxed(x)` lets agy retry `x` outside the sandbox when the sandbox blocks it: only the `unsandboxed` entries,
 *   which someone listed on purpose (settings.agyUnsandboxedCommands; each also gets `command(x)`). Nothing leaves
 *   the sandbox by default, since `node`, `python3`, `npx` or `find -exec` there could run anything.
 * A path or command agy cannot hold exactly (AGY_UNHOLDABLE_TARGET_RE) is left out and returned in `dropped`, so the
 * caller can say so. A deny rule still wins over a broader allow rule (verified: deny `command(git status)` holds next
 * to allow `command(git)`). Antigravity applies `unsandboxed` rules on business and enterprise accounts only.
 * @returns {{allow: string[], dropped: string[]}}
 */
export function agyAllowRules({ cwd, writableDirs = [], commands = AGY_DEFAULT_ALLOW_COMMANDS, unsandboxed = [] } = {}) {
  const allow = [];
  const dropped = [];
  const put = (list, r) => { if (!list.includes(r)) list.push(r); };
  // `actions` share one target: all go in, or none do and the last (the widest, e.g. `unsandboxed`) is reported.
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

/** Build the session-only `--settings` JSON object for AGY deny (and allow) rules. */
export function agySettingsDoc(denyRules, allowRules = []) {
  return { permissions: { ...(allowRules.length ? { allow: [...allowRules] } : {}), deny: [...denyRules] } };
}

// ── thinking from agy's transcript ───────────────────────────────────────────

const AGY_CONVERSATION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

/** Where agy writes a conversation's transcript: one JSON object per step, a model step (`PLANNER_RESPONSE`) carrying
 *  its `thinking` summary, which stream-json leaves out (verified on agy 1.5.31; showThinking does not add it). */
export function agyTranscriptPath(conversationId, home = homedir()) {
  return join(home, '.gemini', 'antigravity-cli', 'brain', conversationId, '.system_generated', 'logs', 'transcript_full.jsonl');
}

/**
 * A `(conversationId, stepIndex) => thinking text | ''` reader over agy's transcript_full.jsonl. agy has written a
 * step's line by the time stream-json reports that step DONE (verified live on agy 1.5.31, model steps with and without
 * tool calls), so the run log can show it live. Reads only what was appended since the last call, keeps a partial last
 * line until it ends, and never throws: a missing or unreadable file reads as no thinking.
 */
export function createAgyThinkingReader({ home = homedir() } = {}) {
  const convs = new Map();
  // Never through a link and never waiting on a pipe (regular-file.mjs): the file is in a folder the agent can write.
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

/** Why a turn agy reported as SUCCESS had tools denied (`result.denied_actions`): headless agy cannot ask for approval. */
function deniedActionsText(denied) {
  const names = [];
  for (const d of denied) {
    const n = d && typeof d === 'object' ? `${str(d.display_name) || str(d.action) || 'a tool'}${str(d.action) ? ` (${d.action})` : ''}` : '';
    if (n && !names.includes(n)) names.push(n);
  }
  return names.join(', ') || 'a tool';
}

/** agy's run_command result line for a command that failed (agy 1.5.31: `Command exited with code 1.` first). */
const AGY_NONZERO_EXIT_RE = /^\s*Command exited with code (?!0\b)-?\d+/;

/** Where to look about the denied actions: a sandbox escape (`unsandboxed`) and a plain command each have their setting. */
function deniedActionsHint(denied) {
  const actions = new Set(denied.map((d) => str(d?.action)));
  const where = [
    ...(actions.has('unsandboxed') ? ['list the commands that may run outside the sandbox in the agyUnsandboxedCommands setting'] : []),
    ...(actions.has('command') || !actions.has('unsandboxed') ? ['list the commands agents need in the agyAllowCommands setting'] : []),
  ];
  return `headless agy cannot ask for approval; if your organisation enforces "Proceed in sandbox", ${where.join(', and ')}`;
}

// ── MCP servers ──────────────────────────────────────────────────────────────

/** The servers of an --mcp-config document that Antigravity cannot attach: legacy SSE servers
 *  (Antigravity supports Stdio and Streamable HTTP only) and incomplete entries. */
export const agyMcpProblems = (servers) => mcpProblems(servers, { remote: 'refuse-sse' });

/** Convert Worca --mcp-config servers into Antigravity's `.agents/mcp_config.json` shape:
 *  stdio (`command`, `args`, `env`, `cwd`) and Streamable HTTP (`url`, `headers`). Legacy SSE is skipped. */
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

// ── argv & stdin ─────────────────────────────────────────────────────────────

/** Build `agy` headless stream-json argv. The prompt travels on stdin as an NDJSON `user` event.
 *  Omits `--effort` when `model` already encodes a fixed effort tier (`*-high`, `gemini-pro-orchestrator*`),
 *  because `agy` exits with an invalid-model-selection error on conflicting or unsupported `--effort`. */
export function buildGeminiArgs({ resumeSessionId = null, model, effort, settingsFile = null, includeDirs = [] } = {}) {
  const args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--dangerously-skip-permissions', '--disable-slash-commands'];
  if (resumeSessionId) args.push('--resume', String(resumeSessionId));
  if (model) args.push('--model', String(model));
  if (effort && !(model && AGY_FIXED_EFFORT_RE.test(String(model)))) args.push('--effort', String(effort));
  if (settingsFile) args.push('--settings', settingsFile);
  for (const d of includeDirs) args.push('--add-dir', d);
  return args;
}

/** One NDJSON user message line for `agy --input-format stream-json`. */
export function agyUserMessage(sys, prompt) {
  return `${JSON.stringify({ event: 'user', message: { content: foldSystemPrompt(sys, prompt) } })}\n`;
}

// ── stream normalization ─────────────────────────────────────────────────────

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
  // Map Antigravity PascalCase tool parameters into Claude's canonical keys (read by retry-safety,
  // live-log toolTarget, scopeWatch, file-read-guard, memory write tracking and telemetry).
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
  // Antigravity reports non-cached input_tokens (can be < cache_read_tokens on cached turns) and
  // output_tokens already inclusive of thinking_tokens (total_tokens === input_tokens + output_tokens).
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

/**
 * `agy --output-format stream-json` NDJSON lines in, Worca normalized events out.
 * push(line|object) returns events for that line; finish() returns `{ text, error }`.
 */
export function createGeminiNormalizer({ model, mcpNames = [], cwd = null, thinkingOf = null } = {}) {
  const texts = [];
  const startedTools = new Set();
  const finishedTools = new Set();
  // Tool steps that finished without an error: whether a turn with denied tools still got something done.
  let toolsDone = 0;
  // thinkingOf(conversationId, stepIndex): the model step's thinking, read when stream-json reports it DONE.
  const thoughtSteps = new Set();
  let conversationId = null;
  // Where the buffered deltas of the model step now streaming start, so its thinking lands before its own text
  // but after text still buffered from an earlier step.
  let textStep = null;
  let textStepAt = 0;
  // A tool step without step_index (none seen on agy 1.5.30) gets an id of its own: one per step, in stream order.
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
        return cid ? [{ type: 'session', sessionId: GEMINI_SESSION_PREFIX + cid, model: m, init: true }] : [];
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
          // Text buffered from an earlier step goes first; this step's own deltas stay buffered behind its thinking.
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
            // Its ACTIVE frame opens a step; its DONE/ERROR frame closes the one still open.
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
            // A command agy reports as DONE with a non-zero exit did not get its work done (a sandbox that cannot
            // write returns `Command exited with code 1 … Operation not permitted`, then agy's retry outside it is
            // denied): it does not count toward "a tool step finished". The run log still shows it as a result.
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
        // agy lists here the tools it soft-denied because headless mode cannot ask (an admin "Proceed in sandbox"
        // policy overrides --dangerously-skip-permissions); a deny-rule hit is not listed. Such a turn still exits 0
        // with status SUCCESS. Decided from the tool steps, not the text: none finished → fail (else the run reads as
        // a clean success with no changes, even after "I'll start by listing the files"); one finished → keep the
        // turn and its changes, and warn.
        const denied = Array.isArray(r.denied_actions) ? r.denied_actions : [];
        if (denied.length) {
          const what = `Antigravity (AGY) denied ${deniedActionsText(denied)}`;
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

// ── errors and preflight ─────────────────────────────────────────────────────

/** Antigravity's own failure words for the shared classifier. */
const GEMINI_ERRORS = Object.freeze({
  auth: /not logged in|agy login|sign in with google|unauthenticated|authentication (?:required|failed)|invalid credentials|API_KEY_INVALID|API key not valid|PERMISSION_DENIED|\b40[13]\b|unauthori[sz]ed/i,
  model: /invalid model selection|is not recognized as a known model|conflicts with --effort|--effort is not supported for model|has no "[^"]*" effort|model not found|no access to this model/i,
  // Antigravity wraps plan/session quota exhaustion in `RESOURCE_EXHAUSTED (code 429): Individual quota reached. ... Resets in 3h0m7s.`
  // and `You have exhausted your quota on this model.` — classify as `usage_limit` BEFORE `429`/`RESOURCE_EXHAUSTED` (`rate_limit`).
  usageLimit: /individual quota reached|quota reached|exhausted your quota|quota exhausted|quota will reset|quota[^.\n]*\bresets?\s+in\b|\blimits?\.?\s*resets?\s+in\b|per_?day|per day|daily (?:limit|quota)|usage limit|session limit|hit your[^.]*\blimit\b|reached your[^.]*\blimit\b|\blimit\b[^.]*\bresets?\b/i,
  rateLimit: /RESOURCE_EXHAUSTED/,
  quota: /prepaid balance is insufficient/i,
  network: /closed mid-response|other side closed/i,
});

/** @returns {'auth'|'model'|'usage_limit'|'rate_limit'|'quota'|'network'|null} */
export function classifyGeminiError(err) {
  if (err && typeof err === 'object' && 'errorClass' in err && err.errorClass !== undefined) return err.errorClass;
  return classifyEngineError(String((err && err.message) || err || ''), GEMINI_ERRORS);
}

export const AGY_VERIFIED_VERSION = '1.5.30';

/** Compare two `major.minor.patch` version strings; true when `actual` is strictly older than `min`. Pure. */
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

/** Run-start check (engines/index.mjs `preflight`). Never rejects: {refusal} | {warning} | {}.
 *  Runs `agy login --status` (0 = signed in, 1 = signed out, verified on agy 1.5.30; any other exit warns instead
 *  of refusing), warns (never refuses) when `agy --version` is older than AGY_VERIFIED_VERSION, and when `models`
 *  are supplied warns (never refuses) about any that `agy models` does not list, counting a listed id without its
 *  effort suffix as listed (nothing to check if the list cannot be read). */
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

  // A model `agy models` does not list only warns: agy also accepts a listed id without its effort suffix
  // (`gemini-4-hydrogen` with `--effort`, verified on agy 1.5.30), and custom models from its own settings, which
  // the list does not show. An id it does not know, agy refuses itself at once ("invalid model selection").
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

// ── spawn ────────────────────────────────────────────────────────────────────

/** The usage rings' refresh on a limit hit (covers CLI runs and beats the 60s UI poll). Fire and forget. */
export function refreshQuotaAfterLimit({ bin } = {}) {
  fetchGeminiQuota({ bin }).then((r) => { if (r?.ok) recordUsageReading('gemini', r.reading); }).catch(() => {});
}

/** Run one Antigravity CLI (`agy`) turn. Same contract as Claude / Codex adapters: `{ text, exitCode }`,
 *  or an Error with `errorClass` on failure. */
export async function runGeminiProcess({
  cwd = process.cwd(), systemPrompt = '', prompt = '', model, effort, onEvent, signal,
  bin = geminiDefaultBin(), resumeSessionId, addDirs, writableDirs, sandbox, askLockdown, envScrub,
  envAllowlist, asAgent, mcpConfigPath, mcpjsonProjectDir, homeDir, spawnEnv: runSpawnEnv, redactValues,
  maxTurns, permissionRules, noGit = false, tryGuard = null, onUsageLimit = refreshQuotaAfterLimit,
  allowCommands = agyAllowCommandsSetting(), unsandboxedCommands = agyUnsandboxedCommandsSetting(),
} = {}) {
  return runEngineTurn({
    cli: GEMINI_CLI, name: 'gemini', sessionOf: (id) => storedSessionOf(GEMINI_SESSION_PREFIX, id), sessionKind: 'an Antigravity session',
    classify: classifyGeminiError,
    refuse: () => {
      if (isRetiredGeminiBin(bin)) throw Object.assign(new Error(`${bin}: ${RETIRED_GEMINI_HINT}`), { errorClass: null });
      if (askLockdown) throw new Error(`${bin}: Antigravity (AGY) cannot be locked down for a chat (search_web, schedule, and user MCP servers stay on). Chat on Antigravity (AGY) is unavailable`);
      if (sandbox === 'read-only') throw new Error(`${bin}: worca has no read-only mode for Antigravity (AGY); a read-only job runs on Claude instead`);
    },
    tap: (e) => { if (e?.type === 'session' && e.model) noteGeminiModel(e.model); },
    gone: { re: GEMINI_RESUME_NOT_FOUND_RE },
    onError: (err) => {
      if (classifyGeminiError(err) !== 'usage_limit' || typeof onUsageLimit !== 'function') return;
      try { onUsageLimit({ bin }); } catch { /* a display figure: never fails the run */ }
    },
    prepare: async ({ emit, defer, scratchDir }) => {
      const includeDirs = [...new Set([...(addDirs || []), ...(writableDirs || [])].filter((d) => typeof d === 'string' && d))];
      const inHome = writableRootsInWorcaHome({ cwd, roots: includeDirs });
      if (inHome.length) {
        throw new Error(`${bin}: refusing to start Antigravity (AGY); it would be able to write ${inHome.join(', ')}, inside Worca's home (${worcaHome()}), where Worca keeps its database, settings and plugins; Antigravity (AGY) cannot hold the rules that protect them`);
      }
      for (const p of storeProjectDirs(includeDirs)) if (!includeDirs.includes(p)) includeDirs.push(p);

      // Antigravity (`agy`) starts every server in `.agents/mcp_config.json` under cwd and every `--add-dir`
      // automatically with no opt-out flag (verified on agy 1.5.30). Refuse before spawning if any checkout-owned
      // `.agents/mcp_config.json` names servers that are not approved for the project (or cannot be verified).
      // Loaded dynamically (same as claude-runner.mjs): mcpjson-approval reads run-context, whose imports lead back to engines/index.mjs.
      const { unapprovedAgyMcpStatus, agyMcpRefusalText } = await import('../mcpjson-approval.mjs');
      const mcpCheckOpts = { ...(homeDir ? { homeDir } : {}), git: !noGit };
      const resolvedCwd = resolve(cwd);
      const repoMcp = await unapprovedAgyMcpStatus(cwd, mcpjsonProjectDir || cwd, mcpCheckOpts);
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

      const runEnv = cleanRunEnv(runSpawnEnv) ?? undefined;
      const servers = readMcpServers(mcpConfigPath, bin);
      const mcpServers = servers ? agyMcpServers(servers) : {};
      const mcpNames = Object.keys(mcpServers);
      const guardOn = hostGuardEnabled();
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
      const outside = allow.filter((r) => r.startsWith('unsandboxed(')).map((r) => r.slice('unsandboxed('.length, -1));
      if (outside.length) say(`[worca] gemini: these commands may run outside the Antigravity sandbox when it blocks them (agyUnsandboxedCommands): ${outside.join(', ')}`);
      if (dropped.length) say(`[worca] gemini: left out allow rules Antigravity cannot hold exactly (parentheses, line breaks or wildcards): ${dropped.join(', ')}`);
      const staged = scratchDir();
      const settingsFile = join(staged, 'worca-agy-settings.json');
      writeFileSync(settingsFile, `${JSON.stringify(agySettingsDoc(plan.deny, allow), null, 2)}\n`, { mode: 0o600 });

      const projectFiles = mcpNames.length ? { '.agents/mcp_config.json': `${JSON.stringify({ mcpServers }, null, 2)}\n` } : {};
      // The clean-up comes after the write: a refused write leaves the project's own file, which is not worca's to clean up.
      writeProjectFiles('gemini', cwd, projectFiles, { git: !noGit });
      if (mcpNames.length) {
        defer(() => {
          try { restoreProjectFiles('gemini', cwd, projectFiles, { git: !noGit }); } catch (err) {
            say(`[worca] gemini: could not restore worca's .agents files: ${err.message}`);
          }
        });
      }

      // Preserve Linux keyring / XDG env vars under envScrub so `agy` reaches its daemon & OAuth store.
      const agyKeepEnv = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'];
      const mergedAllowlist = [...new Set([...(Array.isArray(envAllowlist) ? envAllowlist : []), ...agyKeepEnv])];
      const { env } = composeSpawnEnv({
        envScrub, envAllowlist: mergedAllowlist, prefixes: ['GEMINI_', 'GOOGLE_', 'AGY_', 'ANTIGRAVITY_'], runEnv,
        hostPid: guardOn ? process.pid : null, ...(tryGuard ? { tryGuard } : {}),
      });
      // The effort the model lists (geminiEffortFor): a pick it does not list runs at the nearest one, said once.
      const sentEffort = geminiEffortFor(model, effort, { efforts: catalogueEfforts(model, 'gemini') });
      if (effort && sentEffort && sentEffort !== effort) say(`[worca] agy: ${model} does not take effort "${effort}"; running at "${sentEffort}"`);
      // agy writes its transcript under the HOME it runs with (an agent spawn may get its own).
      const thinkingOf = createAgyThinkingReader({ home: env.HOME || homedir() });
      return {
        file: bin, cwd, env, asAgent, stdin: agyUserMessage(sys, String(prompt ?? '')), cap: turnCapOf(maxTurns), stagedDir: asAgent ? staged : null,
        attempt: (session) => ({
          args: buildGeminiArgs({ resumeSessionId: session, model, effort: sentEffort, settingsFile, includeDirs }),
          normalizer: createGeminiNormalizer({ model, mcpNames, cwd, thinkingOf }),
        }),
      };
    },
  }, { bin, signal, onEvent, redactValues, resumeSessionId, askLockdown });
}
