import { runMock, emitRaw } from './mock.mjs';
import { safeEmit } from './spawn.mjs';
import { createClaudeNormalizer } from './claude-events.mjs';
import { BRIEF_DIVIDER, CHILD_PROMPT } from './session-dispatch.mjs';
import { priceUsage } from '../session-cost.mjs';
import { abortError } from '../async-util.mjs';

export const MOCK_HOST_USAGE = Object.freeze({ input_tokens: 1000, output_tokens: 20 });
export const MOCK_MEMBER_USAGE = Object.freeze({ input_tokens: 5000, output_tokens: 700 });
const TYPE_RE = /subagent_type "([^"]+)"/;
const SIDELOAD_REFUSAL = 'Error: --plugin-dir is disabled by managed settings (disableSideloadFlags)';
const USAGE_LIMIT_TEXT = 'You\'ve hit your session limit · resets 6pm';
const MEMBER_ERRORS = { cap: 'Subagent limit reached for this session', 'member-error': 'boom', 'child-overloaded': 'API Error: 529 {"type":"overloaded_error"}' };
const WAITS = new Set(['two-dispatch', 'stray-bash', 'model-override', 'background', 'wrong-type']);

const ids = { host: 0, agent: 0, call: 0, turn: 0 };
let lost = new Map();
let bornAfterLoss = null;

export const _testing = {
  costFor: null,
  behave: null,
  onTurn: null,
  spent: new Map(),
  seen: [],
  onMemberStart: null,
  resolvedModel: null,
  hookUsd: null,
  restoreCutCost: true,
  spendBeforeHang: null,
  resetSessions() {
    this.spent = new Map();
    this.seen = [];
    this.spendBeforeHang = null;
    lost = new Map();
    bornAfterLoss = null;
    ids.host = 0; ids.agent = 0; ids.call = 0; ids.turn = 0;
  },
};

export const mockRestoresCutCost = () => _testing.restoreCutCost !== false;

const waitForKill = (signal) => new Promise((_, reject) => {
  if (!signal) { reject(new Error('mock-session: this behaviour waits for the kill, but the turn has no signal')); return; }
  if (signal.aborted) { reject(abortError()); return; }
  signal.addEventListener('abort', () => reject(abortError()), { once: true });
});

export async function runMockSession(hostOpts = {}) {
  if (hostOpts.shared === true) return runMockSharedTurn(hostOpts);
  const { cwd, agents, prompt, resumeSessionId, model, signal, onEvent, workspaceWriteTargets, permissionMode, pluginDirs } = hostOpts;
  const live = () => !signal?.aborted;
  const emit = (e) => { if (live()) safeEmit(onEvent, e); };
  const raw = (r) => { if (live()) emitRaw(onEvent, r); };
  const check = () => { if (signal?.aborted) throw abortError(); };

  const agentType = TYPE_RE.exec(String(prompt ?? ''))?.[1] ?? null;
  const definition = (agents && agentType && agents[agentType]) || {};
  const full = typeof definition.prompt === 'string' ? definition.prompt : '';
  const at = full.indexOf(BRIEF_DIVIDER);
  const systemPrompt = at < 0 ? full : full.slice(0, at);
  const briefPrompt = at < 0 ? '' : full.slice(at + BRIEF_DIVIDER.length);
  const turn = ++ids.turn;
  const resume = !!resumeSessionId;
  const behaviour = _testing.behave?.({ agentType, turn, resume, hostOpts }) ?? null;
  const seen = { agentType, resumeSessionId: resumeSessionId ?? null, hostSessionId: resumeSessionId ?? null, briefPrompt,
    prompt: prompt ?? null, model: model ?? null, effort: hostOpts.effort ?? null, maxBudgetUsd: hostOpts.maxBudgetUsd ?? null,
    pluginDirs: pluginDirs ?? null };
  _testing.seen.push(seen);
  check();

  if (behaviour === 'vanished' && resume && !bornAfterLoss?.has(resumeSessionId)) {
    bornAfterLoss ??= new Set();
    throw new Error(`No conversation found with session ID: ${resumeSessionId}`);
  }
  if (behaviour === 'sideload-refused' && pluginDirs?.length) {
    emit({ type: 'log', text: SIDELOAD_REFUSAL });
    throw new Error('claude exited with code 1');
  }
  _testing.onTurn?.({ agentType, turn, hostOpts });

  const hostSessionId = resumeSessionId || `mock-host-${++ids.host}`;
  if (!resumeSessionId) bornAfterLoss?.add(hostSessionId);
  seen.hostSessionId = hostSessionId;
  let turnSpend = 0;
  let resulted = false;
  const spend = (usd) => {
    const n = Number.isFinite(usd) ? usd : 0;
    _testing.spent.set(hostSessionId, (_testing.spent.get(hostSessionId) || 0) + n);
    turnSpend += n;
  };
  const cumulative = () => (_testing.spent.get(hostSessionId) || 0) - (lost.get(hostSessionId) || 0);
  const result = (fields) => { check(); resulted = true; raw({ type: 'result', session_id: hostSessionId, parent_tool_use_id: null, ...fields }); };
  const hostMessage = (content, withUsage) => raw({ type: 'assistant', parent_tool_use_id: null, session_id: hostSessionId,
    message: { id: `mock_h${++ids.call}`, role: 'assistant', model: model || 'mock-default', content, ...(withUsage ? { usage: { ...MOCK_HOST_USAGE } } : {}) } });
  const firstHostMessage = (content) => { check(); hostMessage(content, true); spend(priceUsage(model, MOCK_HOST_USAGE) || 0); };
  const callId = `mock_t${++ids.call}`;
  const agentCall = (input = {}) => ({ type: 'tool_use', id: callId, name: 'Agent', input: { subagent_type: agentType, prompt: CHILD_PROMPT, ...input } });
  const toolResult = (content, isError, meta) => raw({ type: 'user', parent_tool_use_id: null, session_id: hostSessionId,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: callId, content: [{ type: 'text', text: content }], ...(isError ? { is_error: true } : {}) }] },
    ...(meta ? { tool_use_result: meta } : {}) });
  const done = () => { hostMessage([{ type: 'text', text: 'DONE' }], false); };

  try {
    raw({ type: 'system', subtype: 'init', session_id: hostSessionId, model: model || 'mock-default', parent_tool_use_id: null });
    if (behaviour === 'budget' || behaviour === 'max-turns') {
      result({ subtype: behaviour === 'budget' ? 'error_max_budget_usd' : 'error_max_turns', is_error: true, total_cost_usd: cumulative() });
      throw new Error('claude exited with code 1');
    }
    if (behaviour === 'no-dispatch') {
      firstHostMessage([{ type: 'text', text: 'already done' }]);
      result({ subtype: 'success', is_error: false, total_cost_usd: cumulative() });
      return { text: 'already done', exitCode: 0 };
    }
    if (WAITS.has(behaviour)) {
      if (behaviour === 'stray-bash') firstHostMessage([{ type: 'tool_use', id: callId, name: 'Bash', input: { command: 'ls' } }]);
      else if (behaviour === 'model-override') firstHostMessage([agentCall({ model: 'opus' })]);
      else if (behaviour === 'wrong-type') firstHostMessage([agentCall({ subagent_type: 'general-purpose' })]);
      else firstHostMessage([agentCall()]);
      if (behaviour === 'two-dispatch') hostMessage([{ type: 'tool_use', id: `mock_t${++ids.call}`, name: 'Agent', input: { subagent_type: agentType, prompt: CHILD_PROMPT } }], false);
      if (behaviour === 'background') toolResult('Async agent launched successfully.', false, { isAsync: true, status: 'async_launched', agentId: `mock-agent-${++ids.agent}` });
      return await waitForKill(signal);
    }

    firstHostMessage([agentCall()]);
    check();
    const resolvedModel = _testing.resolvedModel || definition.model || model || 'mock-default';
    const memberUsd = () => _testing.costFor?.({ agentType, turn }) ?? (priceUsage(resolvedModel, MOCK_MEMBER_USAGE) || 0);
    if (Object.hasOwn(MEMBER_ERRORS, behaviour)) {
      toolResult(MEMBER_ERRORS[behaviour], true, null);
      done();
      result({ subtype: 'success', is_error: false, total_cost_usd: cumulative() });
      return { text: 'DONE', exitCode: 0 };
    }
    if (behaviour === 'usage-limit') {
      spend(memberUsd());
      toolResult(USAGE_LIMIT_TEXT, true, null);
      throw Object.assign(new Error(USAGE_LIMIT_TEXT), { errorClass: 'usage_limit' });
    }
    _testing.onMemberStart?.({ agentType, turn });
    if (behaviour === 'hang') {
      raw({ type: 'assistant', parent_tool_use_id: callId, session_id: hostSessionId,
        message: { id: `mock_m${++ids.call}`, role: 'assistant', content: [{ type: 'text', text: '[mock] working' }] } });
      if (Number.isFinite(_testing.spendBeforeHang)) spend(_testing.spendBeforeHang);
      return await waitForKill(signal);
    }
    const investigators = [];
    const wrap = (e) => {
      if (!e || typeof e !== 'object' || e.type === 'session' || e.type === 'result') return;
      if (e.raw && typeof e.raw === 'object') {
        if (e.raw.type === 'assistant' && e.raw.parent_tool_use_id == null) {
          for (const c of e.raw.message?.content || []) if (c?.type === 'tool_use' && (c.name === 'Agent' || c.name === 'Task')) investigators.push(c.id);
        }
        emit({ ...e, raw: { ...e.raw, parent_tool_use_id: e.raw.parent_tool_use_id ?? callId } });
      } else emit(e);
    };
    const out = await runMock({ cwd, systemPrompt, prompt: briefPrompt, signal, workspaceWriteTargets, permissionMode, onEvent: wrap });
    check();
    spend(memberUsd());
    toolResult(String(out?.text ?? ''), false, { usage: { ...MOCK_MEMBER_USAGE }, resolvedModel, totalDurationMs: 1, totalTokens: 5700,
      agentType, agentId: `mock-agent-${++ids.agent}` });
    if (behaviour === 'hooks') {
      const h = _testing.hookUsd || {};
      const hook = (toolUseId, usd) => emit({ type: 'hook-event', raw: { type: 'system', subtype: 'hook_response', hook_event: 'PostToolUse',
        stdout: JSON.stringify({ tool_use_id: toolUseId, tool_response: { usage: { cost_usd: usd } } }) } });
      if (Number.isFinite(h.member)) hook(callId, h.member);
      if (Number.isFinite(h.investigator)) hook(investigators[0] ?? `mock_i${++ids.call}`, h.investigator);
    }
    if (behaviour === 'stray-after-done') {
      hostMessage([{ type: 'tool_use', id: `mock_t${++ids.call}`, name: 'TodoWrite', input: { todos: [] } }], false);
      return await waitForKill(signal);
    }
    if (behaviour === 'host-error-after-member') throw new Error('claude exited with code 1');
    done();
    check();
    result(behaviour === 'no-cost' ? { subtype: 'success', is_error: false } : { subtype: 'success', is_error: false, total_cost_usd: cumulative() });
    return { text: 'DONE', exitCode: 0 };
  } finally {
    if (!resulted && turnSpend && !mockRestoresCutCost()) lost.set(hostSessionId, (lost.get(hostSessionId) || 0) + turnSpend);
  }
}

async function runMockSharedTurn(hostOpts) {
  const { cwd, systemPrompt, prompt, resumeSessionId, model, signal, onEvent, workspaceWriteTargets, permissionMode, pluginDirs } = hostOpts;
  const emit = (e) => { if (!signal?.aborted) safeEmit(onEvent, e); };
  const check = () => { if (signal?.aborted) throw abortError(); };
  const turn = ++ids.turn;
  const resume = !!resumeSessionId;
  const behaviour = _testing.behave?.({ agentType: null, turn, resume, hostOpts }) ?? null;
  const seen = { agentType: null, resumeSessionId: resumeSessionId ?? null, hostSessionId: resumeSessionId ?? null, briefPrompt: null,
    prompt: prompt ?? null, model: model ?? null, effort: hostOpts.effort ?? null, maxBudgetUsd: hostOpts.maxBudgetUsd ?? null,
    pluginDirs: pluginDirs ?? null, shared: true };
  _testing.seen.push(seen);
  check();
  if (behaviour === 'vanished' && resume && !bornAfterLoss?.has(resumeSessionId)) {
    bornAfterLoss ??= new Set();
    throw new Error(`No conversation found with session ID: ${resumeSessionId}`);
  }
  _testing.onTurn?.({ agentType: null, turn, hostOpts });
  const hostSessionId = resumeSessionId || `mock-host-${++ids.host}`;
  if (!resumeSessionId) bornAfterLoss?.add(hostSessionId);
  seen.hostSessionId = hostSessionId;
  let turnSpend = 0;
  let resulted = false;
  const spend = (usd) => {
    const n = Number.isFinite(usd) ? usd : 0;
    _testing.spent.set(hostSessionId, (_testing.spent.get(hostSessionId) || 0) + n);
    turnSpend += n;
  };
  const cumulative = () => (_testing.spent.get(hostSessionId) || 0) - (lost.get(hostSessionId) || 0);
  const resolvedModel = _testing.resolvedModel || model || 'mock-default';
  const normalize = createClaudeNormalizer();
  const messageId = `mock_s${++ids.call}`;
  const usage = () => emit({ type: 'usage', phase: 'message', parentId: null, messageId, model: resolvedModel, usage: { ...MOCK_MEMBER_USAGE } });
  const result = (text) => {
    check();
    resulted = true;
    const raw = { type: 'result', subtype: 'success', is_error: false, session_id: hostSessionId, result: text, usage: { ...MOCK_MEMBER_USAGE },
      ...(behaviour === 'no-cost' ? {} : { total_cost_usd: cumulative() }) };
    for (const n of normalize({ type: 'result', raw })) emit(n);
  };
  try {
    emit({ type: 'session', sessionId: hostSessionId });
    _testing.onMemberStart?.({ agentType: null, turn });
    if (behaviour === 'hang') {
      usage();
      if (Number.isFinite(_testing.spendBeforeHang)) spend(_testing.spendBeforeHang);
      return await waitForKill(signal);
    }
    const out = await runMock({ cwd, systemPrompt, prompt, signal, workspaceWriteTargets, permissionMode, onEvent: (e) => {
      if (!e || typeof e !== 'object' || e.type === 'session' || e.type === 'result') return;
      for (const n of normalize(e)) emit(n);
    } });
    check();
    usage();
    spend(_testing.costFor?.({ agentType: null, turn }) ?? (priceUsage(resolvedModel, MOCK_MEMBER_USAGE) || 0));
    const text = String(out?.text ?? '');
    result(text);
    if (behaviour === 'host-error-after-member') throw new Error('claude exited with code 1');
    return { text, exitCode: 0 };
  } finally {
    if (!resulted && turnSpend && !mockRestoresCutCost()) lost.set(hostSessionId, (lost.get(hostSessionId) || 0) + turnSpend);
  }
}
