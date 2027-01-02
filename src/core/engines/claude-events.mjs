import { isNormalized } from './events.mjs';
import { extractResultCost, isHookEvent } from './claude.mjs';
import { flagEnabled } from '../flags.mjs';

const AGENT_TOOLS = new Set(['Task', 'Agent']);
const str = (v) => (typeof v === 'string' ? v : undefined);
const num = (v) => (Number.isFinite(v) ? v : undefined);
const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('') : '');

export const REFUSAL_STOP = 'refusal';
export const REFUSAL_TEXT = 'The model declined this request. Change the prompt or pick another model.';

export function claudeStopReason(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.type === 'result') return str(raw.stop_reason) ?? null;
  const msg = raw.message && typeof raw.message === 'object' ? raw.message : null;
  if ((raw.parent_tool_use_id ?? msg?.parent_tool_use_id ?? null) !== null) return null;
  if (raw.type === 'assistant') {
    if (!msg || msg.model === '<synthetic>') return null;
    return str(msg.stop_reason) ?? null;
  }
  if (raw.type === 'stream_event') {
    const ev = raw.event;
    if (!ev || typeof ev !== 'object' || ev.type !== 'message_delta') return null;
    return str(ev.delta?.stop_reason) ?? null;
  }
  return null;
}

export function createClaudeNormalizer({ rootParentId = null } = {}) {
  const agents = new Set();
  const messageIds = new Map();
  const toolBlocks = new Map();

  function assistant(raw, parentId, e) {
    const msg = raw.message && typeof raw.message === 'object' ? raw.message : {};
    const messageId = str(msg.id);
    const content = Array.isArray(msg.content) ? msg.content : [];
    const out = [];
    const calls = [];
    for (const c of content) {
      if (c?.type === 'thinking' && typeof c.thinking === 'string' && c.thinking.trim()) out.push(defined({ type: 'thinking', text: c.thinking, parentId, messageId }));
      else if (c?.type === 'redacted_thinking') out.push(defined({ type: 'thinking', text: '', parentId, messageId, redacted: true }));
      if (c?.type !== 'tool_use' || typeof c.name !== 'string') continue;
      calls.push({ name: c.name, input: c.input, toolUseId: c.id });
      if (parentId === null && AGENT_TOOLS.has(c.name) && c.id && !agents.has(c.id)) {
        agents.add(c.id);
        const input = c.input && typeof c.input === 'object' ? c.input : {};
        out.push(defined({ type: 'subagent', event: 'spawn', toolUseId: c.id, name: c.name,
          label: str(input.description) || str(input.prompt), description: str(input.description),
          subagentType: str(input.subagent_type), model: str(input.model) }));
      }
    }
    const blocks = content.filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text);
    const text = typeof e.text === 'string' ? e.text : blocks.join('');
    const synthetic = msg.model === '<synthetic>';
    if (text) out.push(defined({ type: 'text', text, parentId, from: synthetic ? 'cli' : 'assistant', blocks, messageId }));
    if (!synthetic && msg.usage && typeof msg.usage === 'object') out.push({ type: 'usage', messageId: messageId ?? null, parentId, usage: msg.usage, phase: 'message', ...(str(msg.model) ? { model: msg.model } : {}) });
    if (calls.length) out.push(defined({ type: 'tool', parentId, messageId, calls }));
    return out;
  }

  function user(raw, parentId, e) {
    const content = Array.isArray(raw.message?.content) ? raw.message.content : [];
    const tur = raw.tool_use_result;
    const meta = tur && typeof tur === 'object' && !Array.isArray(tur) ? tur : null;
    const isAck = !!meta && (meta.isAsync === true || meta.status === 'async_launched');
    const out = [];
    const results = [];
    for (const b of content) {
      if (b?.type !== 'tool_result') continue;
      const toolUseId = typeof b.tool_use_id === 'string' ? b.tool_use_id : null;
      results.push({ toolUseId, isError: !!b.is_error, text: textOf(b.content), content: b.content });
      if (parentId !== null || !toolUseId || !agents.has(toolUseId)) continue;
      if (isAck) { out.push(defined({ type: 'subagent', event: 'ack', toolUseId: b.tool_use_id, resolvedModel: str(meta.resolvedModel) })); continue; }
      out.push(defined({ type: 'subagent', event: b.is_error ? 'error' : 'finish', toolUseId: b.tool_use_id,
        durationMs: num(meta?.totalDurationMs), tokens: num(meta?.totalTokens), resolvedModel: str(meta?.resolvedModel),
        agentType: str(meta?.agentType), usage: meta?.usage && typeof meta.usage === 'object' ? meta.usage : undefined,
        errorText: b.is_error ? textOf(b.content) : undefined }));
    }
    const blocks = content.filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text);
    const text = typeof e.text === 'string' && e.text ? e.text : blocks.join('');
    if (text) out.push({ type: 'text', text, parentId, from: 'user', blocks });
    if (results.length) out.push({ type: 'toolResult', parentId, meta, results });
    return out;
  }

  function streamEvent(raw, parentId) {
    const ev = raw.event;
    if (!ev || typeof ev !== 'object') return [];
    const key = parentId ?? '(main)';
    if (ev.type === 'message_start') {
      const id = str(ev.message?.id) ?? null;
      messageIds.set(key, id);
      if (parentId === null) toolBlocks.clear();
      return [{ type: 'usage', messageId: id, parentId, usage: ev.message?.usage ?? null, phase: 'start' }];
    }
    if (ev.type === 'message_delta') return [{ type: 'usage', messageId: messageIds.get(key) ?? null, parentId, usage: ev.usage ?? null, phase: 'delta' }];
    if (parentId === null && ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && typeof ev.delta.text === 'string') {
      return [defined({ type: 'text', text: ev.delta.text, parentId, from: 'assistant', delta: true, messageId: messageIds.get(key) ?? undefined })];
    }
    if (parentId === null) return toolInput(ev, messageIds.get(key) ?? null);
    return [];
  }

  function toolInput(ev, messageId) {
    const index = ev.index;
    if (ev.type === 'content_block_start') {
      const b = ev.content_block;
      if (b?.type !== 'tool_use') return [];
      const block = { id: str(b.id) ?? null, name: str(b.name) ?? null };
      toolBlocks.set(index, block);
      return [{ type: 'toolInput', phase: 'start', parentId: null, messageId, index, toolUseId: block.id, name: block.name }];
    }
    const block = toolBlocks.get(index);
    if (!block) return [];
    const base = { type: 'toolInput', parentId: null, messageId, index, toolUseId: block.id, name: block.name };
    if (ev.type === 'content_block_delta' && ev.delta?.type === 'input_json_delta') {
      const partialJson = typeof ev.delta.partial_json === 'string' ? ev.delta.partial_json : '';
      return [{ ...base, phase: 'delta', partialJson }];
    }
    if (ev.type === 'content_block_stop') {
      toolBlocks.delete(index);
      return [{ ...base, phase: 'stop' }];
    }
    return [];
  }

  function result(raw, e) {
    const costUsd = e.costUsd != null ? Number(e.costUsd) : extractResultCost(raw);
    const priced = costUsd != null && Number.isFinite(costUsd);
    return [defined({
      type: 'result',
      text: typeof raw.result === 'string' ? raw.result : (e.text || ''),
      costUsd: priced ? costUsd : undefined,
      cumulativeCost: priced ? true : undefined,
      usage: raw.usage && typeof raw.usage === 'object' ? raw.usage : undefined,
      subtype: str(raw.subtype),
      isError: !!raw.is_error,
      terminalReason: str(raw.terminal_reason),
      numTurns: num(raw.num_turns),
      durationMs: num(raw.duration_ms),
      sessionId: str(raw.session_id),
      errors: Array.isArray(raw.errors) ? raw.errors.map(String) : undefined,
      modelUsage: raw.modelUsage && typeof raw.modelUsage === 'object' ? raw.modelUsage : undefined,
      relay: e.relay && typeof e.relay === 'object' ? e.relay : undefined,
    })];
  }

  return function normalize(e) {
    if (!e || typeof e !== 'object') return [];
    if (isNormalized(e)) return [e];
    if (e.type === 'hook-event') return [{ type: 'hook', raw: e.raw }];
    if (e.type === 'log' && (!e.raw || typeof e.raw !== 'object')) return e.text ? [{ type: 'log', text: e.text }] : [];
    if (e.type === 'stderr') return [{ type: 'stderr', stream: 'err', text: e.text }];
    const raw = e.raw;
    if (!raw || typeof raw !== 'object') return e.text ? [{ type: 'text', text: e.text, parentId: null, from: 'assistant' }] : [];
    const rawPid = raw.parent_tool_use_id ?? raw.message?.parent_tool_use_id ?? null;
    if (rootParentId !== null && (rawPid === null || raw.type === 'result' || (raw.type === 'system' && raw.subtype === 'init'))) return [];
    if (raw.mock === true && raw.type !== 'result') return e.text ? [{ type: 'text', text: e.text, parentId: null, from: 'assistant' }] : [];
    const parentId = rootParentId !== null && rawPid === rootParentId ? null : rawPid;
    if (isHookEvent(raw)) return [{ type: 'hook', raw }];
    const otherText = () => (e.text ? [{ type: 'text', text: e.text, parentId, from: 'other' }] : []);
    switch (raw.type) {
      case 'system':
        if (raw.subtype === 'init') {
          return [{ type: 'session', sessionId: str(raw.session_id) ?? null, model: str(raw.model) ?? null, init: true,
            ...(parentId === null && Array.isArray(raw.mcp_servers) ? { mcpServers: raw.mcp_servers } : {}) }];
        }
        if (raw.subtype === 'task_notification' && typeof raw.tool_use_id === 'string') {
          const u = raw.usage && typeof raw.usage === 'object' && !Array.isArray(raw.usage) ? raw.usage : {};
          const event = raw.status === 'completed' ? 'finish' : 'error';
          if (!agents.has(raw.tool_use_id)) {
            return [defined({ type: 'background', event, toolUseId: raw.tool_use_id, durationMs: num(Number(u.duration_ms)) })];
          }
          return [defined({ type: 'subagent', event, toolUseId: raw.tool_use_id,
            durationMs: num(Number(u.duration_ms)), tokens: num(Number(u.total_tokens)), via: 'notification' })];
        }
        if (raw.subtype === 'api_retry') {
          return [defined({ type: 'retry', parentId, attempt: num(raw.attempt), maxRetries: num(raw.max_retries),
            delayMs: num(raw.retry_delay_ms), httpStatus: Number.isFinite(raw.error_status) ? raw.error_status : null,
            reason: str(raw.error) || 'unknown', waitedMs: num(raw.no_response?.waited_ms) })];
        }
        if (raw.subtype === 'compact_boundary' && flagEnabled('runTelemetry')) {
          const m = raw.compact_metadata && typeof raw.compact_metadata === 'object' ? raw.compact_metadata : {};
          return [...otherText(), defined({ type: 'compact', parentId, trigger: str(m.trigger), preTokens: num(m.pre_tokens) })];
        }
        return otherText();
      case 'assistant': return assistant(raw, parentId, e);
      case 'user': return user(raw, parentId, e);
      case 'stream_event': return streamEvent(raw, parentId);
      case 'result': return result(raw, e);
      case 'rate_limit_event': return parentId === null ? [limitOf(raw.rate_limit_info)] : otherText();
      default: return otherText();
    }
  };
}

function limitOf(info) {
  const i = info && typeof info === 'object' ? info : {};
  const win = (window, w) => ({ window, utilization: Number.isFinite(w?.utilization) ? w.utilization : null,
    resetsAt: Number.isFinite(w?.resetsAt) ? w.resetsAt * 1000 : null });
  const unified = i.unifiedWindows && typeof i.unifiedWindows === 'object' ? Object.entries(i.unifiedWindows) : null;
  const windows = unified ? unified.map(([k, w]) => win(k, w)) : typeof i.rateLimitType === 'string' ? [win(i.rateLimitType, i)] : [];
  return { type: 'limit', status: typeof i.status === 'string' ? i.status : null, windows };
}

export function normalizingOnEvent(onEvent) {
  const normalize = createClaudeNormalizer();
  return (e) => { for (const n of normalize(e)) onEvent(n); };
}
