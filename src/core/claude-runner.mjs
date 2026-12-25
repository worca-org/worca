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

const RUNNER_OPTIONS = ['engine', 'mock', 'workspaceWriteTargets'];
const ENGINE_TEST_HOOKS = ['allowCommands', 'chatHome', 'homeDir', 'onUsageLimit', 'platform', 'probe', 'scratchBase', 'unsandboxedCommands', 'usageDir'];
// Why: runs set cliDefault, but Codex has never got it from here; handing it on changes the model such a run uses.
const HELD_BACK = new Set([...RUNNER_OPTIONS, ...ENGINE_TEST_HOOKS, 'cliDefault']);

export function engineOptions(o) {
  return Object.fromEntries(Object.entries(o).filter(([name]) => !HELD_BACK.has(name)));
}

export async function runClaude(o = {}) {
  // Why: An option not named both here and in the engine.run call below is dropped without an error.
  const {
    engine: engineName,
    workspaceWriteTargets,
    cwd = process.cwd(),
    systemPrompt = '',
    prompt = '',
    permissionMode = 'acceptEdits',
    onEvent = () => {},
    noGit = false,
    bin = DEFAULT_BIN,
    model,
    sandbox,
    signal,
    resumeSessionId,
    execEnv,
    extraSettings,
    strictMcpConfig,
    mcpjsonProjectDir,
    readGuard,
    writeGuard,
  } = o;
  const options = engineOptions(o);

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
    ...options,
    cwd,
    systemPrompt,
    prompt,
    permissionMode,
    onEvent,
    noGit,
    bin: engine.name === 'claude' || o.bin ? bin : undefined,
    extraSettings: settings,
  });
}
