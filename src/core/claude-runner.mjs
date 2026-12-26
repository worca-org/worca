import { envFlag } from './model-env.mjs';
import { DEFAULT_BIN } from './engines/claude.mjs';
import { getEngine } from './engines/index.mjs';
import { recordMockSpawn as recordMockSpawnImpl } from './engines/mock.mjs';
import { remoteEngineRefusal } from '../shared/exec-env.mjs';
export {
  buildClaudeArgs, buildEffortArgs, buildSettingsPayload, buildSettingsArgs, buildHookSettings, buildHookArgs,
  subagentHooksEnabled, debugSpawnEnabled,
  planClaudeInvocation, stageClaudeInvocation, extractResultCost, BENIGN_STDERR_PATTERNS, isBenignStderrLine, brokerRouteFor, isHookEvent,
} from './engines/claude.mjs';
export {
  ARGV_INLINE_LIMIT, SUBAGENT_PROMPT_INLINE_LIMIT, ARGV_FINAL_LIMIT, argvLength, largestArgvToken, assertArgvWithinLimit, redactArgvForLog,
} from './engines/claude-argv.mjs';
export { DEFAULT_SIGKILL_GRACE_MS, sigkillGraceMs, buildSpawnEnv, cleanRunEnv, SPAWN_ENV_BASE } from './engines/spawn.mjs';
export { MOCK_WRITER_ROLES, MOCK_ROLE_CLARIFY, MOCK_ROLE_DECOMPOSER, MOCK_ROLE_MEMORY_DEFRAG, memoryDirsFromPrompt, mockSpawnLog, recordMockSpawn } from './engines/mock.mjs';

export function mockEnabled(opts) {
  if (opts && opts.mock) return true;
  return envFlag('WORCA_MOCK', 'ORCH_MOCK');
}

export async function runClaude(o = {}) {
  // Why: An option not named both here and in the engine.run call below is dropped without an error.
  const {
    cwd = process.cwd(),
    systemPrompt = '',
    systemPromptMode,
    prompt = '',
    allowedTools,
    permissionMode = 'acceptEdits',
    model,
    effort,
    onEvent = () => {},
    signal,
    mcpConfigPath,
    mcpServerGrants,
    permissionRules,
    envScrub,
    envAllowlist,
    modelEnv,
    spawnEnv,
    redactValues,
    disallowedTools,
    workspaceWriteTargets,
    resumeSessionId,
    tools,
    strictMcpConfig,
    tryGuard,
    pluginsOff,
    runLoadsUserSettings,
    settingSources,
    disableSlashCommands,
    includePartialMessages,
    maxTurns,
    maxBudgetUsd,
    appendSubagentSystemPrompt,
    subagentPromptFile,
    addDirs,
    writableDirs,
    sandbox,
    askLockdown,
    images,
    agents,
    forwardSubagentText,
    agentsViaFile,
    mainThreadGuard,
    rawEvents,
    pluginDirs,
    extraSettings,
    readGuard,
    writeGuard,
    noSessionPersistence,
    thinkingDisplay,
    memoryLoadLog,
    argvInlineLimit,
    mcpjsonProjectDir,
    noGit = false,
    asAgent,
    execEnv,
    engine: engineName,
    billTo,
    spawnKind,
    runId,
    threadId,
    serverAliasSeed,
    bin = DEFAULT_BIN,
  } = o;

  if (readGuard != null && (engineName || 'claude') !== 'claude') {
    throw new Error(`runClaude: readGuard needs the claude engine, not ${JSON.stringify(engineName)}`);
  }
  if (writeGuard != null && (engineName || 'claude') !== 'claude') {
    throw new Error(`runClaude: writeGuard needs the claude engine, not ${JSON.stringify(engineName)}`);
  }

  if (signal?.aborted) {
    const err = new Error('aborted');
    err.name = 'AbortError';
    throw err;
  }

  const engineRefusal = execEnv?.remote ? remoteEngineRefusal(execEnv.title || 'Remote', engineName) : null;
  if (engineRefusal) throw new Error(engineRefusal);
  const engine = getEngine(engineName || 'claude', { mock: mockEnabled(o) });
  if (engine.name === 'mock') {
    recordMockSpawnImpl({ engine: engineName || 'claude', sandbox, model,
      ...(execEnv?.remote ? { execEnv: execEnv.sandboxId, ...(resumeSessionId ? { resume: resumeSessionId } : {}) } : {}) });
    const mockOpts = { cwd, systemPrompt, prompt, onEvent, signal, resumeSessionId, workspaceWriteTargets, permissionMode };
    return execEnv?.remote ? execEnv.runInProcess((opts) => engine.run(opts), mockOpts) : engine.run(mockOpts);
  }

  let settings = extraSettings;
  if (engine.name === 'claude' && strictMcpConfig !== true) {
    const { unapprovedMcpjsonNames } = await import('./mcpjson-approval.mjs');
    const off = await unapprovedMcpjsonNames(cwd, mcpjsonProjectDir || cwd, { git: !noGit });
    if (off.length) {
      const prev = Array.isArray(extraSettings?.disabledMcpjsonServers) ? extraSettings.disabledMcpjsonServers : [];
      settings = { ...(extraSettings || {}), disabledMcpjsonServers: [...new Set([...prev, ...off])] };
    }
  }

  return engine.run({
    cwd,
    systemPrompt,
    systemPromptMode,
    prompt,
    allowedTools,
    noGit,
    permissionMode,
    model,
    effort,
    onEvent,
    signal,
    bin: engine.name === 'claude' || o.bin ? bin : undefined,
    resumeSessionId,
    mcpConfigPath,
    mcpServerGrants,
    mcpjsonProjectDir,
    permissionRules,
    envScrub,
    envAllowlist,
    modelEnv,
    spawnEnv,
    redactValues,
    disallowedTools,
    tools,
    strictMcpConfig,
    tryGuard,
    pluginsOff,
    runLoadsUserSettings,
    settingSources,
    disableSlashCommands,
    includePartialMessages,
    maxTurns,
    maxBudgetUsd,
    appendSubagentSystemPrompt,
    subagentPromptFile,
    addDirs,
    writableDirs,
    sandbox,
    askLockdown,
    images,
    agents,
    forwardSubagentText,
    agentsViaFile,
    mainThreadGuard,
    rawEvents,
    pluginDirs,
    extraSettings: settings,
    readGuard,
    writeGuard,
    noSessionPersistence,
    thinkingDisplay,
    memoryLoadLog,
    argvInlineLimit,
    asAgent,
    execEnv,
    billTo,
    spawnKind,
    runId,
    threadId,
    serverAliasSeed,
  });
}
