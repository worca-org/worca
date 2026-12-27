import { prepareModelEnv, envFlag, describeModelEnv, withProviderModesOff, withStreamTimeouts } from '../model-env.mjs';
import { effectiveDebugSpawn } from '../settings.mjs';
import { classifyError } from '../recoverable-error.mjs';
import { bridgeEvents } from '../bridge/telemetry.mjs';
import { resolveClaudeBin } from '../preflight.mjs';
import { CLAUDE_CLI } from './cli-specs.mjs';
import { cliNotInstalled } from '../cli-resolve.mjs';
import { hostGuardEnabled, hostGuardHookEntry, hostGuardSystemPrompt } from '../host-guard.mjs';
import { memoryUsageHookEntry } from '../memory-usage.mjs';
import { readGuardHookEntry, readGuardDecisions, readRootsHookEntry } from '../file-read-guard.mjs';
import { writeGuardHookEntry } from '../design/write-guard.mjs';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { agentIdentity } from '../agent-user.mjs';
import { agentIdentityFor } from '../agent-pool.mjs';
import { brokerEnabled, brokerInfo, mintSpawnToken, revokeSpawnToken, slotBaseUrl, slotOfBaseUrl } from '../broker-client.mjs';
import { resolveBillTo, normalizeBillTo, currentOwner } from '../billing.mjs';
import { redactBrokerTokens, redactDeep, createRedactor } from '../redact.mjs';
import { MODEL_CREDENTIAL_ENV_KEYS } from '../broker-guard.mjs';
import { modelSlot } from '../broker-routing.mjs';
import { pluginModelRoute, syncPluginSlots } from '../plugin-broker-slots.mjs';
import { superviseSpawn, composeSpawnEnv, cleanRunEnv, safeEmit } from './spawn.mjs';
import { CAPABILITY_KEYS } from './capabilities.mjs';
import { claudeStopReason, REFUSAL_STOP, REFUSAL_TEXT } from './claude-events.mjs';
import { ARGV_INLINE_LIMIT, SUBAGENT_PROMPT_INLINE_LIMIT, argvLength, assertArgvWithinLimit, configuredEffortFlag, redactArgvForLog } from './claude-argv.mjs';
import { openTryLog } from './try-log-redaction.mjs';
import { pretendTryCarry, carryRedactValues, carryLines, carryStageOpts, carryEnv } from '../workflow-tests/try-carry.mjs';
import { tryPayloadParts, addTryHooks, carriesFileSettings, settingsFilePlan, settingsCanary, stagingPrefixFor } from '../workflow-tests/try-spawn.mjs';

const RELAY_OWNED_ENV_KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS'];

export const DEFAULT_BIN = process.env.WORCA_CLAUDE_BIN || process.env.ORCH_CLAUDE_BIN || 'claude';

export const CLAUDE_INSTRUCTION_FILES = Object.freeze(['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md']);
export const CLAUDE_INSTRUCTION_GLOBS = Object.freeze(['.claude/rules/*.md']);
const _ov = { superviseSpawn: null };
export const _testing = { set({ superviseSpawn: sup = _ov.superviseSpawn } = {}) { _ov.superviseSpawn = sup; }, reset() { _ov.superviseSpawn = null; } };

export const CLAUDE_SPAWN_ENV = Object.freeze({ CLAUDE_CODE_FORK_SUBAGENT: '0' });

const HOOKS_OFF_ENV_KEYS = Object.freeze(['CLAUDE_CODE_SIMPLE', 'CLAUDE_CODE_SAFE_MODE']);

const RUNNER_SETTINGS_KEYS = new Set(['permissions', 'hooks', 'disableAllHooks', 'env']);

function extraSettingsOf(extraSettings) {
  if (!extraSettings || typeof extraSettings !== 'object' || Array.isArray(extraSettings)) return null;
  const out = {};
  for (const [k, v] of Object.entries(extraSettings)) if (!RUNNER_SETTINGS_KEYS.has(k) && v !== undefined) out[k] = v;
  return Object.keys(out).length ? out : null;
}

export function buildSettingsPayload(permissionRules, { hostGuard = false, extraSettings = null, memoryLoadLog = null, readGuard = null, readGuardLog = null, tryGuard = null, signInSettings = null, safetySettings = null, mainThreadGuard = null, writeGuard = null } = {}) {
  const hook = buildHookSettings();
  const extra = extraSettingsOf(extraSettings);
  const guard = hostGuard && hostGuardEnabled() ? hostGuardHookEntry() : null;
  const usage = typeof memoryLoadLog === 'string' && memoryLoadLog ? memoryUsageHookEntry(memoryLoadLog) : null;
  const t = tryPayloadParts(permissionRules, { tryGuard, signInSettings, safetySettings });
  const hasRules = !!t.rules && Object.values(t.rules).some((a) => Array.isArray(a) && a.length);
  if (!hasRules && permissionRules && typeof permissionRules === 'object'
      && Object.values(permissionRules).some((a) => a != null && !Array.isArray(a))) {
    console.warn('[worca] guardrails: permissionRules is malformed (deny/allow/ask must be arrays of strings); ignoring it; this spawn carries NO permission rules');
  }
  const read = readGuard != null ? readGuardHookEntry(readGuard, { log: readGuardLog }) : null;
  const write = writeGuard != null ? writeGuardHookEntry(writeGuard) : null;
  const readRoots = writeGuard?.readRoots != null ? readRootsHookEntry(writeGuard.readRoots) : null;
  const hostOnly = Array.isArray(mainThreadGuard?.hooks?.PreToolUse) && mainThreadGuard.hooks.PreToolUse.length
    ? mainThreadGuard.hooks.PreToolUse : null;
  if (!hook && !hasRules && !guard && !extra && !usage && !read && !t.tg && !t.signIn && !t.safety && !hostOnly && !write) return null;
  const settings = { ...(extra ?? {}), ...t.top };
  if (hook) settings.hooks = { ...hook.hooks };
  if (guard) {
    settings.hooks = settings.hooks ?? {};
    settings.hooks.PreToolUse = [...(settings.hooks.PreToolUse ?? []), guard];
  }
  addTryHooks(settings, t.tg, tryGuard);
  // Why: Without the explicit false, a user's own disableAllHooks setting would switch these guards off.
  if (hostOnly) {
    settings.hooks = settings.hooks ?? {};
    settings.hooks.PreToolUse = [...(settings.hooks.PreToolUse ?? []), ...hostOnly];
    settings.disableAllHooks = false;
  }
  if (usage) {
    settings.hooks = settings.hooks ?? {};
    settings.hooks.InstructionsLoaded = [...(settings.hooks.InstructionsLoaded ?? []), usage];
  }
  if (read) {
    settings.hooks = settings.hooks ?? {};
    settings.hooks.PreToolUse = [...(settings.hooks.PreToolUse ?? []), read];
    settings.disableAllHooks = false;
  }
  if (write) {
    settings.hooks = settings.hooks ?? {};
    settings.hooks.PreToolUse = [...(settings.hooks.PreToolUse ?? []), write, ...(readRoots ? [readRoots] : [])];
    settings.disableAllHooks = false;
  }
  if (hasRules) settings.permissions = t.rules;
  return t.signIn || t.safety ? { hook: !!hook, settings, signIn: true } : { hook: !!hook, settings };
}

function spawnFailure(err, prefix) {
  const unspawnable = /ENOENT|EINVAL/.test(String(err && err.code || err && err.message || ''));
  const out = new Error(`${prefix}: ${err.message}`);
  if (unspawnable) {
    out.errorClass = 'network';
    const why = cliNotInstalled(err && err.path, CLAUDE_CLI, 'Claude Code');
    if (why) out.notInstalled = why;
  }
  return out;
}

export const BENIGN_STDERR_PATTERNS = Object.freeze([
  /^\[claude-code:unrecognized_model\]/,
  /^⚠ claude\.ai connectors are disabled because\b/,
]);

export function isBenignStderrLine(line) {
  const t = String(line ?? '').trim();
  return !!t && BENIGN_STDERR_PATTERNS.some((re) => re.test(t));
}

const BRIDGE_PATH_RE = /\/m\/([^/?#]+)(?:\/r\/([^/?#]+))?\/?$/;
function bridgeSpawnKey(modelEnv) {
  const url = modelEnv && typeof modelEnv.ANTHROPIC_BASE_URL === 'string' ? modelEnv.ANTHROPIC_BASE_URL : '';
  const m = /^https?:\/\/127\.0\.0\.1:\d+\//.test(url) ? BRIDGE_PATH_RE.exec(url) : null;
  if (!m) return null;
  try {
    return { catalogId: decodeURIComponent(m[1]).toLowerCase(), tag: m[2] ? decodeURIComponent(m[2]) : '' };
  } catch { return null; }
}

const API_ERROR_TEXT_RE = /^API Error\b/;

export function buildEffortArgs(effort) {
  if (!effort) return [];
  return [configuredEffortFlag(), String(effort)];
}

export function subagentHooksEnabled() {
  return envFlag('WORCA_SUBAGENT_HOOKS');
}

export function debugSpawnEnabled() {
  return effectiveDebugSpawn().enabled;
}

const _routingNoted = new Set();

export function buildHookSettings() {
  if (!subagentHooksEnabled()) return null;
  return {
    hooks: { PostToolUse: [{ matcher: 'Agent', hooks: [{ type: 'command', command: 'cat' }] }] },
  };
}

export function isHookEvent(evt) {
  return evt?.type === 'system' &&
    (evt.subtype === 'hook_started' || evt.subtype === 'hook_progress' || evt.subtype === 'hook_response');
}

// Why: The CLI keeps only the last --settings flag: a second one would
// silently drop the guard hooks and the deny rules.
export function buildSettingsArgs(permissionRules, settingsFile = null, opts = {}) {
  const payload = buildSettingsPayload(permissionRules, opts);
  if (!payload) return [];
  if (payload.signIn && !settingsFile) throw new Error('a carried Claude Code sign-in travels in a settings file, never on the command line');
  const args = [];
  if (payload.hook) args.push('--include-hook-events');
  args.push('--settings', settingsFile || JSON.stringify(payload.settings));
  return args;
}

export function buildHookArgs() {
  return buildSettingsArgs(null);
}

const THINKING_DISPLAYS = new Set(['summarized', 'omitted', 'highlights']);

export function buildClaudeArgs(opts, delivery = {}) {
  const {
    prompt, systemPrompt, systemPromptMode, permissionMode, model, effort, allowedTools, resumeSessionId,
    mcpConfigPath, mcpServerGrants, permissionRules,
    tools: builtinTools, strictMcpConfig, settingSources, disableSlashCommands, includePartialMessages,
    maxTurns, maxBudgetUsd, appendSubagentSystemPrompt, addDirs, disallowedTools, agents, agentsFile, pluginDirs,
    forwardSubagentText, noSessionPersistence, thinkingDisplay,
  } = opts;
  const { promptViaStdin = false, systemPromptFile = null, settingsFile = null, appendSubagentSystemPromptFile = null } = delivery;
  const args = promptViaStdin ? ['-p'] : ['-p', prompt];
  args.push('--output-format', 'stream-json', '--verbose', '--permission-mode', permissionMode);
  if (resumeSessionId) args.push('--resume', resumeSessionId);
  if (systemPrompt) {
    const replace = systemPromptMode === 'replace';
    if (systemPromptFile) args.push(replace ? '--system-prompt-file' : '--append-system-prompt-file', systemPromptFile);
    else args.push(replace ? '--system-prompt' : '--append-system-prompt', systemPrompt);
  }
  if (model) {
    args.push('--model', model);
  }
  for (const a of buildEffortArgs(effort)) args.push(a);
  for (const a of buildSettingsArgs(permissionRules, settingsFile, opts)) args.push(a);
  if (mcpConfigPath) args.push('--mcp-config', mcpConfigPath);
  const tools = Array.isArray(allowedTools) ? allowedTools.slice() : [];
  for (const s of (Array.isArray(mcpServerGrants) ? mcpServerGrants : [])) {
    if (s && !tools.includes(s)) tools.push(s);
  }
  if (tools.length) {
    args.push('--allowedTools', tools.join(','));
  }
  const denied = Array.isArray(disallowedTools) ? disallowedTools.filter((s) => typeof s === 'string' && s) : [];
  if (denied.length) args.push('--disallowedTools', denied.join(','));

  const names = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string' && s) : []);

  if (Array.isArray(builtinTools)) {
    args.push('--tools', names(builtinTools).join(','));
  }
  if (strictMcpConfig === true) args.push('--strict-mcp-config');
  const sources = names(settingSources);
  if (sources.length) {
    args.push('--setting-sources', sources.join(','));
  }
  if (disableSlashCommands === true) args.push('--disable-slash-commands');
  if (noSessionPersistence === true) args.push('--no-session-persistence');
  if (THINKING_DISPLAYS.has(thinkingDisplay)) args.push('--thinking-display', thinkingDisplay);
  if (includePartialMessages === true) args.push('--include-partial-messages');
  if (Number.isSafeInteger(maxTurns) && maxTurns > 0) args.push('--max-turns', String(maxTurns));
  if (typeof maxBudgetUsd === 'number' && Number.isFinite(maxBudgetUsd) && maxBudgetUsd > 0) {
    args.push('--max-budget-usd', String(maxBudgetUsd));
  }
  if (typeof appendSubagentSystemPrompt === 'string' && appendSubagentSystemPrompt) {
    if (typeof appendSubagentSystemPromptFile === 'string' && appendSubagentSystemPromptFile) {
      args.push('--append-subagent-system-prompt-file', appendSubagentSystemPromptFile);
    } else {
      args.push('--append-subagent-system-prompt', appendSubagentSystemPrompt);
    }
  }

  if (forwardSubagentText === true) args.push('--forward-subagent-text');
  // Why: A Claude Code before 2.1.281 cannot read --agents from a file, so the JSON stays the default.
  if (typeof agentsFile === 'string' && agentsFile) {
    args.push('--agents', agentsFile);
  } else if (agents && typeof agents === 'object' && Object.keys(agents).length) {
    args.push('--agents', JSON.stringify(agents));
  }
  for (const d of names(pluginDirs)) args.push('--plugin-dir', d);
  for (const d of names(addDirs)) args.push('--add-dir', d);
  return args;
}

export function planClaudeInvocation(opts, { bin = DEFAULT_BIN, dir = null, limit = ARGV_INLINE_LIMIT } = {}) {
  const agents = opts.agents && typeof opts.agents === 'object' && Object.keys(opts.agents).length ? opts.agents : null;
  let agentsEntry = null;
  if (opts.agentsViaFile === true && agents) {
    if (!dir) throw new Error('planClaudeInvocation: a staging dir is required for agentsViaFile');
    if (typeof dir === 'function') dir = dir();
    agentsEntry = { path: join(dir, 'agents.json'), content: JSON.stringify(agents) };
    opts = { ...opts, agents: undefined, agentsFile: agentsEntry.path };
  }
  const block = typeof opts.appendSubagentSystemPrompt === 'string' ? opts.appendSubagentSystemPrompt : '';
  const blockLarge = block.length > SUBAGENT_PROMPT_INLINE_LIMIT;
  const canFileBlock = opts.subagentPromptFile === true;
  const fileBlock = blockLarge && canFileBlock;
  const fileSettings = carriesFileSettings(opts);
  const inline = buildClaudeArgs(fileSettings ? { ...opts, signInSettings: null, safetySettings: null } : opts);
  const inlineLength = argvLength(bin, inline);
  if (inlineLength <= limit && !fileSettings && !fileBlock) return { args: inline, stdin: null, files: agentsEntry ? [agentsEntry] : [], staged: false, inlineLength };
  if (!dir) throw new Error('planClaudeInvocation: a staging dir is required when the argv is over the limit, carries a sign-in, or stages the sub-agent system prompt');
  if (typeof dir === 'function') dir = dir();
  const payload = buildSettingsPayload(opts.permissionRules, opts);
  const files = agentsEntry ? [agentsEntry] : [];
  if (inlineLength <= limit && !fileBlock) return settingsFilePlan({ opts, dir, files, payload, inlineLength, buildArgs: buildClaudeArgs });
  const prompt = typeof opts.prompt === 'string' ? opts.prompt : '';
  const promptViaStdin = prompt.length > 0;
  let systemPromptFile = null;
  if (opts.systemPrompt) {
    systemPromptFile = join(dir, 'system-prompt.md');
    files.push({ path: systemPromptFile, content: opts.systemPrompt });
  }
  let settingsFile = null;
  if (payload) {
    settingsFile = join(dir, 'settings.json');
    files.push({ path: settingsFile, content: JSON.stringify(payload.settings) });
  }
  let appendSubagentSystemPromptFile = null;
  if (fileBlock) {
    appendSubagentSystemPromptFile = join(dir, 'subagent-system-prompt.md');
    files.push({ path: appendSubagentSystemPromptFile, content: opts.appendSubagentSystemPrompt });
  }
  const args = buildClaudeArgs(opts, { promptViaStdin, systemPromptFile, settingsFile, appendSubagentSystemPromptFile });
  return { args, stdin: promptViaStdin ? prompt : null, files, staged: true, inlineLength };
}

export function stageClaudeInvocation(opts, { bin = DEFAULT_BIN, limit = ARGV_INLINE_LIMIT } = {}) {
  let dir = null;
  const makeDir = () => (dir ??= mkdtempSync(join(tmpdir(), stagingPrefixFor(opts))));
  const o = opts.readGuard != null ? { ...opts, readGuardLog: join(makeDir(), 'read-guard.jsonl') } : opts;
  let plan;
  try {
    plan = planClaudeInvocation(o, { bin, limit, dir: makeDir });
    for (const file of plan.files) writeFileSync(file.path, file.content, { encoding: 'utf8', mode: 0o600 });
  } catch (err) {
    if (dir) rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  return { ...plan, dir, ...(o.readGuardLog ? { readGuardLog: o.readGuardLog } : {}) };
}

export const carryOverModelEnv = (modelEnv) => !bridgeSpawnKey(modelEnv);

export function runClaudeProcess({ cwd, systemPrompt, prompt, allowedTools, permissionMode, model, effort, onEvent, signal, bin, resumeSessionId, mcpConfigPath, mcpServerGrants, permissionRules, envScrub, envAllowlist, modelEnv, spawnEnv: runSpawnEnv, redactValues, disallowedTools, tools, strictMcpConfig, settingSources, disableSlashCommands, includePartialMessages, maxTurns, maxBudgetUsd, appendSubagentSystemPrompt, subagentPromptFile, addDirs, agents, pluginDirs, extraSettings, memoryLoadLog, argvInlineLimit, asAgent, systemPromptMode, readGuard, noSessionPersistence, thinkingDisplay, tryGuard, pluginsOff, runLoadsUserSettings, forwardSubagentText, agentsViaFile, mainThreadGuard, writeGuard, execEnv }) {
  const carry = pretendTryCarry({ pluginsOff, modelEnv, asAgent, cwd, settingSources, runLoadsUserSettings, permissionRules });
  const baseRedactValues = [...(Array.isArray(redactValues) ? redactValues : []), ...carryRedactValues(carry)];
  let redactor = baseRedactValues.length ? createRedactor(baseRedactValues) : null;
  if (redactor || execEnv?.remote) { const emit = onEvent; onEvent = (e) => emit(redactor ? redactor.deep(e) : e); }
  return new Promise((resolveRaw, rejectRaw) => {
    const resolveP = (r) => resolveRaw(redactor ? { ...r, text: redactor.text(r.text) } : r);
    const rejectP = (err) => {
      if (redactor && err && typeof err.message === 'string') err.message = redactor.text(err.message);
      if (redactor && err && typeof err.stack === 'string') err.stack = redactor.text(err.stack);
      rejectRaw(err);
    };
    for (const text of carryLines(carry)) safeEmit(onEvent, { type: 'stderr', stream: 'err', text });
    let safeModelEnv = null;
    let wireModelDropped = false;
    if (modelEnv && Object.keys(modelEnv).length) {
      const { env: safe, dropped } = prepareModelEnv(modelEnv);
      for (const k of dropped) {
        console.warn(`[worca] modelEnv: dropping reserved/invalid key ${JSON.stringify(k)}`);
      }
      wireModelDropped = 'ANTHROPIC_MODEL' in modelEnv && dropped.includes('ANTHROPIC_MODEL');
      if (Object.keys(safe).length) safeModelEnv = safe;
    }

    const wireModel = safeModelEnv?.ANTHROPIC_MODEL || model;
    if (wireModelDropped && wireModel === model) {
      console.warn(`[worca] model ${JSON.stringify(model ?? '')}: configured wire model was dropped (unresolved/empty); using the catalog id`);
    } else if (wireModel !== model) {
      console.warn(`[worca] model ${JSON.stringify(model ?? '')}: wire model ${JSON.stringify(wireModel)}`);
    }
    const routingApplied = safeModelEnv && Object.keys(safeModelEnv).some((k) => k.startsWith('ANTHROPIC_'))
      ? describeModelEnv(safeModelEnv) : null;
    if (routingApplied) {
      const line = `[worca] model ${JSON.stringify(model ?? '')}: routing env applied: ${routingApplied}`;
      if (!_routingNoted.has(line)) { _routingNoted.add(line); console.warn(line); }
    }

    const resolved = resolveClaudeBin(bin);

    const limit = Number.isFinite(argvInlineLimit) && argvInlineLimit > 0 ? argvInlineLimit : ARGV_INLINE_LIMIT;
    const remote = !!execEnv?.remote;
    const guardOn = hostGuardEnabled() && !remote;
    const guardedSystemPrompt = guardOn
      ? [hostGuardSystemPrompt(process.pid), systemPrompt].filter(Boolean).join('\n\n')
      : systemPrompt;
    const canary = settingsCanary({ pluginsOff, tryGuard, onEvent });
    let plan;
    try {
      plan = stageClaudeInvocation({
        prompt, systemPrompt: guardedSystemPrompt, hostGuard: guardOn,
        permissionMode, model: wireModel, effort, allowedTools, resumeSessionId,
        mcpConfigPath, mcpServerGrants, permissionRules,
        tools, strictMcpConfig, settingSources, disableSlashCommands, includePartialMessages,
        maxTurns, maxBudgetUsd, appendSubagentSystemPrompt, addDirs, disallowedTools, agents,
        pluginDirs, extraSettings, memoryLoadLog, tryGuard: canary.tryGuard, ...carryStageOpts(carry),
        systemPromptMode, readGuard, noSessionPersistence, thinkingDisplay,
        forwardSubagentText, agentsViaFile, mainThreadGuard, writeGuard, subagentPromptFile,
      }, { bin: resolved.bin, limit });
    } catch (err) {
      rejectP(new Error(`Failed to stage the claude prompt files: ${err.message}`));
      return;
    }
    const { args } = plan;
    const cleanupStaged = () => {
      canary.remove();
      if (!plan.dir) return;
      try { rmSync(plan.dir, { recursive: true, force: true }); } catch {}
    };
    let detachBridge = () => {};
    const redactLog = tryGuard && typeof tryGuard.logFile === 'string' ? openTryLog(tryGuard.logFile, redactor) : () => {};
    try {
      assertArgvWithinLimit(resolved.bin, args);
      if (plan.staged) {
        const causes = [];
        if (plan.inlineLength > limit) causes.push(`the inline argv would be ${plan.inlineLength} chars (limit ${limit})`);
        if (plan.args.includes('--append-subagent-system-prompt-file')) causes.push('the sub-agent system prompt rides a file');
        console.warn(`[worca] claude staged: ${causes.join('; ')}: prompt on stdin, system prompt/settings as files`);
      }

      const { env: composedEnv, scrubbed } = composeSpawnEnv({
        envScrub, envAllowlist, prefixes: ['ANTHROPIC_', 'CLAUDE_'],
        runEnv: cleanRunEnv(runSpawnEnv), overlay: safeModelEnv, hostPid: guardOn ? process.pid : null,
        tryGuard: tryGuard || null, signInEnv: carryEnv(carry), signInOverModel: carryOverModelEnv(modelEnv),
      });
      let spawnEnv = composedEnv;
      if (brokerEnabled()) {
        for (const k of MODEL_CREDENTIAL_ENV_KEYS) if (k !== 'ANTHROPIC_AUTH_TOKEN' || !safeModelEnv?.ANTHROPIC_AUTH_TOKEN) delete spawnEnv[k];
      }
      spawnEnv = { ...withStreamTimeouts(spawnEnv), ...CLAUDE_SPAWN_ENV };
      if (readGuard != null || writeGuard != null || tryGuard) for (const k of HOOKS_OFF_ENV_KEYS) delete spawnEnv[k];

      if (debugSpawnEnabled()) {
        const summary =
          `[worca] spawn-debug: bin=${JSON.stringify(resolved.bin)} `
          + `argv=${JSON.stringify(redactArgvForLog(args))} `
          + `promptViaStdin=${plan.stdin != null} staged=${plan.staged} `
          + `envScrub=${scrubbed ? 'on' : 'off'} childEnvKeys=${Object.keys(spawnEnv).length} `
          + `routingEnv=[${safeModelEnv ? describeModelEnv(safeModelEnv) : '(none)'}]`;
        safeEmit(onEvent, { type: 'stderr', stream: 'err', text: summary });
      }

      let resultText = '';
      let assistantText = '';
      let refused = false;
      let refusalRaised = false;
      let errorDetail = '';
      let apiErrorText = '';
      let bridgeFailureText = '';
      const bridgeKey = bridgeSpawnKey(modelEnv);
      const onBridgeFailure = (e) => {
        if (e && e.message && String(e.catalogId || '').toLowerCase() === bridgeKey.catalogId && (e.tag || '') === bridgeKey.tag) {
          bridgeFailureText = String(e.message);
        }
      };
      if (bridgeKey) bridgeEvents.on('failure', onBridgeFailure);
      detachBridge = () => { if (bridgeKey) bridgeEvents.off('failure', onBridgeFailure); };

      let childEnv = spawnEnv;
      let modelRoute = null;
      if (remote) {
        try {
          modelRoute = execEnv.openModelRoute({ spawnEnv, modelEnv: safeModelEnv });
          const keep = Object.keys(safeModelEnv || {}).filter((k) => !RELAY_OWNED_ENV_KEYS.includes(k));
          childEnv = execEnv.envFor(spawnEnv, { keep: [...keep, ...execEnv.mcpEnvRefs], route: modelRoute });
        } catch (err) {
          if (modelRoute) execEnv.closeModelRoute(modelRoute.id);
          throw err;
        }
        if (modelRoute.secrets?.length) redactor = createRedactor([...baseRedactValues, ...modelRoute.secrets]);
      }
      (_ov.superviseSpawn ?? superviseSpawn)({
        file: remote ? 'claude' : bin, cli: CLAUDE_CLI,
        args, displayBin: bin, cwd, env: childEnv, stdin: plan.stdin ?? null,
        signal, asAgent: remote ? false : asAgent, stagedDir: plan.dir || null, onEvent, execEnv: remote ? execEnv : null,
        cleanup: () => {
          if (modelRoute) {
            const book = (t) => safeEmit(onEvent, { type: 'relayCost', messages: t.messages, byModel: t.byModel });
            const rest = execEnv.closeModelRoute(modelRoute.id, book);
            if (rest?.messages) book(rest);
          }
          if (bridgeKey) bridgeEvents.off('failure', onBridgeFailure);
          canary.verdict();
          cleanupStaged();
          redactLog();
        },
        stdoutErrorDetail: () => errorDetail || apiErrorText || bridgeFailureText,
        classify: classifyError,
        isBenignStderr: isBenignStderrLine,
        redactText: redactor ? redactor.text : null,
        spawnError: (err, prefix) => spawnFailure(err, prefix),
        onDone: canary.judgeThen((code) => ({ text: resultText || assistantText, exitCode: code, ...(plan.readGuardLog ? { readGuardDecisions: readGuardDecisions(plan.readGuardLog) } : {}) })),
        onStdoutLine: (trimmed) => {
          let evt;
          try {
            evt = JSON.parse(trimmed);
          } catch {
            safeEmit(onEvent, { type: 'log', text: trimmed, raw: trimmed });
            return;
          }
          const text = extractText(evt);
          const sr = claudeStopReason(evt);
          if (evt?.type === 'result') { if (sr !== null) refused = sr === REFUSAL_STOP; }
          else if (sr === REFUSAL_STOP) refused = true;
          canary.saw(evt);
          if (evt?.type === 'system' && evt?.subtype === 'init' && typeof evt.session_id === 'string') {
            safeEmit(onEvent, { type: 'session', sessionId: evt.session_id });
          }
          if (evt?.type === 'assistant' && text) {
            assistantText += text;
            if (API_ERROR_TEXT_RE.test(text.trim())) apiErrorText = text.trim();
          }
          if (evt?.type === 'result' && typeof evt.result === 'string') resultText += evt.result;
          if (evt?.type === 'result' && evt.is_error) {
            errorDetail =
              (typeof evt.result === 'string' && evt.result.trim()) ||
              (typeof evt.error === 'string' && evt.error.trim()) ||
              errorDetail;
          } else if (!errorDetail && typeof evt?.error === 'string' && evt.error.trim()) {
            errorDetail = evt.error.trim();
          }
          if (isHookEvent(evt)) {
            safeEmit(onEvent, { type: 'hook-event', raw: evt });
            return;
          }
          const cost = extractResultCost(evt);
          const relay = modelRoute && evt?.type === 'result' ? execEnv.routeUsage(modelRoute.id) : null;
          safeEmit(onEvent, {
            type: evt?.type || 'event',
            raw: evt,
            text: text || undefined,
            ...(cost != null ? { costUsd: cost } : {}),
            ...(relay ? { relay } : {}),
          });
          if (evt?.type === 'result' && refused) {
            refusalRaised = true;
            return refusalError(evt.result || assistantText, redactor ? redactor.text : null);
          }
          if (evt?.type === 'assistant' && evt?.message?.model === '<synthetic>' && text
              && classifyError(text) === 'usage_limit') {
            const err = new Error(`${bin} reported: ${text.trim()}`);
            err.errorClass = 'usage_limit';
            return err;
          }
        },
      }).then(
        (r) => (refused && !refusalRaised ? rejectP(refusalError(resultText || assistantText, redactor ? redactor.text : null, null)) : resolveP(r)),
        (err) => (refused && !refusalRaised && err?.name !== 'AbortError' && err?.errorClass !== 'usage_limit'
          ? rejectP(refusalError(resultText || assistantText, redactor ? redactor.text : null, err))
          : rejectP(err)),
      );
    } catch (err) { detachBridge(); cleanupStaged(); redactLog(); rejectP(err); }
  });
}

function refusalError(text, redact, cause = null) {
  let detail = typeof text === 'string' ? text : '';
  if (redact) detail = redact(detail);
  detail = (detail.trim().split('\n')[0] || '').trim().slice(0, 200);
  const err = new Error(`Model refusal (MODEL_REFUSAL): ${REFUSAL_TEXT}${detail ? ` — ${detail}` : ''}`, cause ? { cause } : undefined);
  err.code = 'MODEL_REFUSAL';
  err.errorClass = 'refusal';
  err.stopReason = REFUSAL_STOP;
  return err;
}

export function extractText(evt) {
  if (!evt || typeof evt !== 'object') return '';
  if (typeof evt.result === 'string') return evt.result;
  const content = evt.message?.content ?? evt.content;
  if (Array.isArray(content)) {
    return content
      .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('');
  }
  if (typeof content === 'string') return content;
  return '';
}

export function extractResultCost(evt) {
  if (!evt || typeof evt !== 'object' || evt.type !== 'result') return null;
  const raw = evt.total_cost_usd ?? evt.cost_usd;
  if (raw == null) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function brokerSpawnError(message, errorClass = 'auth') {
  const err = new Error(`worca-broker: ${message}`);
  err.errorClass = errorClass;
  return err;
}

function isLoopbackUrl(v) {
  try {
    const h = new URL(v).hostname.replace(/^\[|\]$/g, '');
    return h === '127.0.0.1' || h === 'localhost' || h === '::1';
  } catch { return false; }
}

export function brokerRouteFor(modelEnv, env = process.env) {
  const base = modelEnv && typeof modelEnv.ANTHROPIC_BASE_URL === 'string' ? modelEnv.ANTHROPIC_BASE_URL.trim() : '';
  if (!base) return { slot: 'anthropic' };
  const slot = slotOfBaseUrl(base, env);
  if (slot) return { slot };
  if (isLoopbackUrl(base)) return { bridge: true };
  let host = base;
  try { host = new URL(base).host; } catch {}
  return { error: `this model routes to ${host} directly; with the credential broker on, a model must use a broker slot (set its credential on the Models page)` };
}

const SPAWN_TTL_SEC = { aux: 600, test: 600, ask: 7200, phase: 86400 };

async function runViaBroker(opts) {
  const pluginRoute = pluginModelRoute(opts.model);
  if (pluginRoute?.error) throw brokerSpawnError(pluginRoute.error);
  const route = pluginRoute || brokerRouteFor(opts.modelEnv);
  if (route.error) throw brokerSpawnError(route.error);
  try { await syncPluginSlots(); }
  catch (err) { if (pluginRoute) throw brokerSpawnError(`cannot register plugin credential slots: ${err.message}`, 'network'); }
  const onEvent = opts.onEvent;
  const redactingOnEvent = (e) => onEvent(redactDeep(e));

  let info;
  try { info = await brokerInfo(); }
  catch (err) { throw brokerSpawnError(err.message, 'network'); }

  let bridgeSlot = null;
  if (route.bridge) {
    const ms = modelSlot(opts.model);
    if (ms && ms.error) throw brokerSpawnError(ms.error);
    if (!ms || ms.keyless) {
      try {
        const r = await runClaudeProcess({ ...opts, onEvent: redactingOnEvent });
        return { ...r, text: redactBrokerTokens(r.text) };
      } catch (err) { if (err && typeof err.message === 'string') err.message = redactBrokerTokens(err.message); throw err; }
    }
    bridgeSlot = ms.slot;
  }
  let billTo = resolveBillTo(opts.billTo);
  if (info.mode === 'multi' && (!billTo || billTo === 'local')) {
    billTo = normalizeBillTo(process.env.WORCA_BROKER_SYSTEM_BILL_TO);
    if (!billTo) throw brokerSpawnError('this action has no signed-in person to bill it to. Start it from the web UI, or set WORCA_BROKER_SYSTEM_BILL_TO for work nobody in particular starts');
  }
  const kind = ['aux', 'test', 'ask', 'phase'].includes(opts.spawnKind) ? opts.spawnKind
    : (opts.permissionMode === 'dontAsk' ? 'ask' : 'phase');
  const owner = normalizeBillTo(currentOwner()) || billTo;
  const isolated = opts.execEnv?.remote ? owner === billTo
    : opts.asAgent
      ? owner === billTo && !!agentIdentityFor(owner)?.dedicated
      : !!agentIdentity();
  const budgetUsd = typeof opts.maxBudgetUsd === 'number' && Number.isFinite(opts.maxBudgetUsd) && opts.maxBudgetUsd > 0 ? opts.maxBudgetUsd : undefined;
  let minted;
  try {
    minted = await mintSpawnToken({
      billTo: billTo || 'local', slots: [bridgeSlot || route.slot], kind, ttlSec: SPAWN_TTL_SEC[kind],
      runId: opts.runId || null, threadId: opts.threadId || null, isolated, budgetUsd,
    });
  } catch (err) {
    throw brokerSpawnError(`cannot get a token for this spawn: ${err.message}`, err.status === 401 ? 'auth' : 'network');
  }
  const modelEnv = bridgeSlot
    ? { ...opts.modelEnv, ANTHROPIC_AUTH_TOKEN: minted.token }
    : withProviderModesOff({
      ENABLE_TOOL_SEARCH: 'true',
      ...(opts.modelEnv || {}),
      ANTHROPIC_BASE_URL: `${slotBaseUrl(route.slot)}${route.prefix || ''}`,
      ANTHROPIC_AUTH_TOKEN: minted.token,
    });
  try {
    const r = await runClaudeProcess({ ...opts, modelEnv, onEvent: redactingOnEvent });
    return { ...r, text: redactBrokerTokens(r.text) };
  } catch (err) {
    if (err && typeof err.message === 'string') err.message = redactBrokerTokens(err.message);
    throw err;
  } finally {
    revokeSpawnToken(minted.spawnId);
  }
}

export const claudeCapabilities = Object.freeze(Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, true])));

export function runClaudeAdapter(opts) {
  return (brokerEnabled() ? runViaBroker : runClaudeProcess)(opts);
}
