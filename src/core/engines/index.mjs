import { runClaudeAdapter, claudeCapabilities } from './claude.mjs';
import { runMock } from './mock.mjs';
import { normalizingOnEvent } from './claude-events.mjs';
import { classifyError } from '../recoverable-error.mjs';
import { runCodexProcess, codexCapabilities, classifyCodexError, codexPreflight, unenforcedRules, partialRules, codexMcpProblems, CODEX_COMMAND_RULE_REACH, codexChat } from './codex.mjs';
import * as copilot from './copilot.mjs';
import { runCursorProcess, cursorCapabilities, classifyCursorError, cursorPreflight,
  unenforcedRules as cursorUnenforced, partialRules as cursorPartial, CURSOR_RULE_TERMS, cursorChat } from './cursor.mjs';
import * as gemini from './gemini.mjs';
import * as goose from './goose.mjs';
import * as opencode from './opencode.mjs';
import * as qwen from './qwen.mjs';

export { CAPABILITY_KEYS, CAPABILITY_FALLBACKS, describeUnattachableMcp } from './capabilities.mjs';
export { reapAgentGroupsAtBoot } from '../agent-groups.mjs';

const normalized = (run) => (opts) => {
  const onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : () => {};
  // Why: Without this, one throwing listener loses the other events of the same frame (tool calls, usage).
  const safe = (e) => { try { onEvent(e); } catch {} };
  return run({ ...opts, onEvent: opts.rawEvents === true ? safe : normalizingOnEvent(safe) });
};

const claudeRun = normalized(runClaudeAdapter);
function runClaudeEngine(opts) {
  if (typeof opts.resumeSessionId === 'string' && /^[a-z]+:/.test(opts.resumeSessionId)) {
    // Why: A listener that throws here would stop the turn before it starts.
    try { opts.onEvent?.({ type: 'stderr', stream: 'err', text: `[worca] claude: stored session ${JSON.stringify(opts.resumeSessionId.slice(0, 16))}… belongs to another engine; starting a fresh session` }); } catch {}
    return claudeRun({ ...opts, resumeSessionId: undefined });
  }
  return claudeRun(opts);
}

const claudeAdapter = Object.freeze({ name: 'claude', capabilities: claudeCapabilities, run: runClaudeEngine, classifyError });
const codexAdapter = Object.freeze({ name: 'codex', capabilities: codexCapabilities, run: runCodexProcess, classifyError: classifyCodexError, preflight: codexPreflight,
  unenforcedRules, partialRules, ruleReach: CODEX_COMMAND_RULE_REACH, ruleKind: 'command rules', unattachableMcp: codexMcpProblems, chat: codexChat });
const copilotAdapter = Object.freeze({ name: 'copilot', capabilities: copilot.copilotCapabilities, run: copilot.runCopilotProcess,
  classifyError: copilot.classifyCopilotError, preflight: copilot.copilotPreflight, unenforcedRules: copilot.unenforcedRules,
  partialRules: copilot.partialRules, ruleReach: copilot.COPILOT_COMMAND_RULE_REACH, ruleKind: 'command and write rules',
  unattachableMcp: copilot.copilotMcpProblems, chat: copilot.copilotChat });
const cursorAdapter = Object.freeze({ name: 'cursor', capabilities: cursorCapabilities, run: runCursorProcess, classifyError: classifyCursorError,
  preflight: cursorPreflight, unenforcedRules: cursorUnenforced, partialRules: cursorPartial,
  ruleReach: CURSOR_RULE_TERMS.reach, ruleKind: CURSOR_RULE_TERMS.kind, chat: cursorChat });
const geminiAdapter = Object.freeze({ name: 'gemini', capabilities: gemini.geminiCapabilities, run: gemini.runGeminiProcess,
  classifyError: gemini.classifyGeminiError, preflight: gemini.geminiPreflight, unenforcedRules: gemini.unenforcedRules,
  partialRules: gemini.partialRules, ruleReach: gemini.GEMINI_RULE_TERMS.reach, ruleKind: gemini.GEMINI_RULE_TERMS.kind,
  unattachableMcp: gemini.agyMcpProblems });
const gooseAdapter = Object.freeze({ name: 'goose', capabilities: goose.gooseCapabilities, run: goose.runGooseProcess,
  classifyError: goose.classifyGooseError, preflight: goose.goosePreflight, unattachableMcp: goose.gooseMcpProblems, chat: goose.gooseChat });
const opencodeAdapter = Object.freeze({ name: 'opencode', capabilities: opencode.opencodeCapabilities, run: opencode.runOpencodeProcess,
  classifyError: opencode.classifyOpencodeError, preflight: opencode.opencodePreflight, unenforcedRules: opencode.unenforcedRules,
  partialRules: opencode.partialRules, ruleReach: opencode.OPENCODE_RULE_TERMS.reach, ruleKind: opencode.OPENCODE_RULE_TERMS.kind, chat: opencode.opencodeChat });
const qwenAdapter = Object.freeze({ name: 'qwen', capabilities: qwen.qwenCapabilities, run: qwen.runQwenProcess,
  classifyError: qwen.classifyQwenError, preflight: qwen.qwenPreflight, unenforcedRules: qwen.unenforcedRules,
  partialRules: qwen.partialRules, ruleReach: qwen.QWEN_RULE_TERMS.reach, ruleKind: qwen.QWEN_RULE_TERMS.kind, chat: qwen.qwenChat });
const mockAdapter = Object.freeze({ name: 'mock', capabilities: claudeCapabilities, run: normalized(runMock), classifyError });

const ENGINES = new Map([
  ['claude', claudeAdapter],
  ['codex', codexAdapter],
  ['copilot', copilotAdapter],
  ['cursor', cursorAdapter],
  ['gemini', geminiAdapter],
  ['goose', gooseAdapter],
  ['opencode', opencodeAdapter],
  ['qwen', qwenAdapter],
  ['mock', mockAdapter],
]);

export function getEngine(name = 'claude', { mock = false } = {}) {
  const key = typeof name === 'string' && name.trim() ? name.trim() : 'claude';
  const engine = ENGINES.get(key);
  if (!engine) throw new Error(`unknown engine "${key}" (known: ${[...ENGINES.keys()].join(', ')})`);
  return mock ? mockAdapter : engine;
}

export function selectRunEngine(name = 'claude') {
  const engine = getEngine(name);
  if (engine.name === 'mock') {
    throw new Error(`"mock" is not a run engine (choose one of: ${[...ENGINES.keys()].filter((k) => k !== 'mock').join(', ')}); the offline mock runs under --mock`);
  }
  return engine.name;
}

export function listEngines() {
  return [...ENGINES.values()];
}
