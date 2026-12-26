import { newMessageId, newToolUseId, parsesAsJson, truncatedToolNote } from './stream.mjs';
import { encodeReasoningMarker, messageStart } from './common.mjs';
import { isFailedResponseOverflow, PROMPT_TOO_LONG, sayEmptyAccount } from '../errors.mjs';

export function mapResponsesUsage(usage) {
  const u = usage && typeof usage === 'object' ? usage : {};
  const input = Number(u.input_tokens) || 0;
  const cached = Number(u.input_tokens_details && u.input_tokens_details.cached_tokens) || 0;
  return {
    input_tokens: Math.max(0, input - cached),
    output_tokens: Number(u.output_tokens) || 0,
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: 0,
  };
}

const errorEvent = (message) => ({ event: 'error', data: { type: 'error', error: { type: 'api_error', message } } });

export class ResponsesStreamTranslator {
  constructor({ model, upstreamModel } = {}) {
    this.model = model || 'bridge';
    this.upstreamModel = upstreamModel || '';
    this.id = newMessageId();
    this.started = false;
    this.nextIndex = 0;
    this.open = null;
    this.slots = new Map();
    this.toolsEmitted = 0;
    this.emittedAny = false;
    this.terminal = null;
    this.incompleteReason = null;
    this.usage = null;
  }

  _start() {
    if (this.started) return [];
    this.started = true;
    return [messageStart(this.id, this.model)];
  }

  _slot(i) {
    let s = this.slots.get(i);
    if (!s) {
      s = { type: null, callId: '', name: '', args: '', done: false, thinking: false, newPart: false };
      this.slots.set(i, s);
    }
    return s;
  }

  _close() {
    if (!this.open) return [];
    const { index } = this.open;
    this.open = null;
    return [{ event: 'content_block_stop', data: { type: 'content_block_stop', index } }];
  }

  _isOpen(outputIndex, kind) {
    return !!this.open && this.open.outputIndex === outputIndex && this.open.kind === kind;
  }

  _openLive(outputIndex, kind, contentBlock) {
    const out = this._close();
    const index = this.nextIndex++;
    this.open = { outputIndex, kind, index };
    out.push({ event: 'content_block_start', data: { type: 'content_block_start', index, content_block: contentBlock } });
    this.emittedAny = true;
    return out;
  }

  _delta(delta) {
    return { event: 'content_block_delta', data: { type: 'content_block_delta', index: this.open.index, delta } };
  }

  _whole(contentBlock, deltas = []) {
    const out = this._close();
    const index = this.nextIndex++;
    out.push({ event: 'content_block_start', data: { type: 'content_block_start', index, content_block: contentBlock } });
    for (const d of deltas) out.push({ event: 'content_block_delta', data: { type: 'content_block_delta', index, delta: d } });
    out.push({ event: 'content_block_stop', data: { type: 'content_block_stop', index } });
    this.emittedAny = true;
    return out;
  }

  _finishCall(s, { callId, name, args, incomplete }) {
    s.done = true;
    if (incomplete || !parsesAsJson(args)) {
      return this._whole({ type: 'text', text: '' }, [{ type: 'text_delta', text: truncatedToolNote(name || 'tool') }]);
    }
    this.toolsEmitted += 1;
    return this._whole(
      { type: 'tool_use', id: callId || newToolUseId(), name, input: {} },
      [{ type: 'input_json_delta', partial_json: args || '{}' }],
    );
  }

  push(ev) {
    const out = this._start();
    if (!ev || typeof ev !== 'object') return out;
    if (this.terminal === 'failed') return out;
    const i = Number.isInteger(ev.output_index) ? ev.output_index : null;
    const type = ev.type || (ev.error ? 'error' : undefined);
    switch (type) {
      case 'response.output_item.added': {
        if (i === null || !ev.item) break;
        const s = this._slot(i);
        s.type = ev.item.type;
        if (s.type === 'function_call') {
          s.callId = typeof ev.item.call_id === 'string' ? ev.item.call_id : '';
          s.name = typeof ev.item.name === 'string' ? ev.item.name : '';
          if (typeof ev.item.arguments === 'string') s.args = ev.item.arguments;
        }
        break;
      }
      case 'response.reasoning_summary_part.added': {
        if (i !== null && this._slot(i).thinking) this._slot(i).newPart = true;
        break;
      }
      case 'response.reasoning_summary_text.delta': {
        if (i === null || typeof ev.delta !== 'string' || !ev.delta) break;
        const s = this._slot(i);
        if (!this._isOpen(i, 'thinking')) {
          out.push(...this._openLive(i, 'thinking', { type: 'thinking', thinking: '', signature: '' }));
          s.thinking = true;
          s.newPart = false;
        }
        if (s.newPart) {
          out.push(this._delta({ type: 'thinking_delta', thinking: '\n\n' }));
          s.newPart = false;
        }
        out.push(this._delta({ type: 'thinking_delta', thinking: ev.delta }));
        break;
      }
      case 'response.output_text.delta':
      case 'response.refusal.delta': {
        if (i === null || typeof ev.delta !== 'string' || !ev.delta) break;
        if (!this._isOpen(i, 'text')) out.push(...this._openLive(i, 'text', { type: 'text', text: '' }));
        out.push(this._delta({ type: 'text_delta', text: ev.delta }));
        break;
      }
      case 'response.function_call_arguments.delta': {
        if (i !== null && typeof ev.delta === 'string') this._slot(i).args += ev.delta;
        break;
      }
      case 'response.output_item.done': {
        if (i === null || !ev.item) break;
        const s = this._slot(i);
        const item = ev.item;
        if (item.type === 'reasoning') {
          s.done = true;
          const enc = typeof item.encrypted_content === 'string' ? item.encrypted_content : '';
          const marker = enc ? encodeReasoningMarker(this.upstreamModel, enc) : '';
          if (this._isOpen(i, 'thinking')) {
            if (marker) out.push(this._delta({ type: 'signature_delta', signature: marker }));
            out.push(...this._close());
          } else if (marker) {
            out.push(...this._whole({ type: 'redacted_thinking', data: marker }));
          }
        } else if (item.type === 'message') {
          s.done = true;
          if (this.open && this.open.outputIndex === i) out.push(...this._close());
        } else if (item.type === 'function_call') {
          out.push(...this._finishCall(s, {
            callId: typeof item.call_id === 'string' && item.call_id ? item.call_id : s.callId,
            name: typeof item.name === 'string' && item.name ? item.name : s.name,
            args: typeof item.arguments === 'string' && item.arguments.trim() ? item.arguments : s.args,
            incomplete: item.status === 'incomplete',
          }));
        }
        break;
      }
      case 'response.completed':
      case 'response.incomplete': {
        this.terminal = ev.type === 'response.completed' ? 'completed' : 'incomplete';
        const r = ev.response && typeof ev.response === 'object' ? ev.response : {};
        if (r.usage) this.usage = r.usage;
        if (r.incomplete_details && typeof r.incomplete_details.reason === 'string') this.incompleteReason = r.incomplete_details.reason;
        break;
      }
      case 'response.failed':
      case 'error': {
        this.terminal = 'failed';
        const e = type === 'error'
          ? (ev.error && typeof ev.error === 'object' ? ev.error : typeof ev.error === 'string' ? { message: ev.error } : ev)
          : ((ev.response && ev.response.error) || {});
        const msg = (e && (e.message || e.code)) || 'the upstream reported a failure';
        out.push(...this._close(), isFailedResponseOverflow(e && e.code, e && e.message)
          ? { event: 'error', data: { type: 'error', error: { type: 'invalid_request_error', message: PROMPT_TOO_LONG } } }
          : errorEvent(`upstream stream error: ${sayEmptyAccount(msg, e)}`));
        break;
      }
      default:
        break;
    }
    return out;
  }

  finish() {
    const out = this._start();
    if (this.terminal === 'failed') return out;
    out.push(...this._close());
    for (const [, s] of [...this.slots.entries()].sort((a, b) => a[0] - b[0])) {
      if (s.type !== 'function_call' || s.done) continue;
      out.push(...this._finishCall(s, { callId: s.callId, name: s.name, args: s.args, incomplete: !s.args.trim() }));
    }
    let stop;
    if (this.terminal === 'incomplete') stop = this.incompleteReason === 'max_output_tokens' ? 'max_tokens' : 'end_turn';
    else if (this.terminal === 'completed') stop = 'end_turn';
    else stop = this.emittedAny ? 'end_turn' : null;
    if (stop === null) {
      out.push(errorEvent('upstream stream ended without content or a terminal event'));
      return out;
    }
    if (this.toolsEmitted && stop === 'end_turn') stop = 'tool_use';
    out.push({ event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: mapResponsesUsage(this.usage) } });
    out.push({ event: 'message_stop', data: { type: 'message_stop' } });
    return out;
  }
}

export function toMessagesResponseFromResponses(resp, { model, upstreamModel } = {}) {
  const r = resp && typeof resp === 'object' ? resp : {};
  const content = [];
  let tools = 0;
  for (const item of Array.isArray(r.output) ? r.output : []) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'reasoning') {
      const text = (Array.isArray(item.summary) ? item.summary : [])
        .map((p) => (p && typeof p.text === 'string' ? p.text : ''))
        .filter(Boolean)
        .join('\n\n');
      const marker = typeof item.encrypted_content === 'string' && item.encrypted_content
        ? encodeReasoningMarker(upstreamModel || '', item.encrypted_content) : '';
      if (text) content.push({ type: 'thinking', thinking: text, signature: marker });
      else if (marker) content.push({ type: 'redacted_thinking', data: marker });
    } else if (item.type === 'message') {
      const text = (Array.isArray(item.content) ? item.content : [])
        .map((c) => {
          if (!c || typeof c !== 'object') return '';
          if (c.type === 'output_text' && typeof c.text === 'string') return c.text;
          if (c.type === 'refusal' && typeof c.refusal === 'string') return c.refusal;
          return '';
        })
        .join('');
      if (text) content.push({ type: 'text', text });
    } else if (item.type === 'function_call') {
      const name = String(item.name || '');
      const args = typeof item.arguments === 'string' ? item.arguments : '';
      if (item.status === 'incomplete' || !parsesAsJson(args)) {
        content.push({ type: 'text', text: truncatedToolNote(name || 'tool') });
        continue;
      }
      let input = {};
      if (args.trim()) { try { input = JSON.parse(args); } catch { input = { _raw: args }; } }
      content.push({ type: 'tool_use', id: item.call_id || newToolUseId(), name, input });
      tools += 1;
    }
  }
  let stop = r.status === 'incomplete' && r.incomplete_details && r.incomplete_details.reason === 'max_output_tokens'
    ? 'max_tokens' : 'end_turn';
  if (tools && stop === 'end_turn') stop = 'tool_use';
  return {
    id: newMessageId(),
    type: 'message',
    role: 'assistant',
    model: model || 'bridge',
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: mapResponsesUsage(r.usage),
  };
}
