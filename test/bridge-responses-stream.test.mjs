import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ResponsesStreamTranslator } from '../src/core/bridge/translate/responses-stream.mjs';
import { SseDataParser } from '../src/core/bridge/translate/stream.mjs';
import { encodeReasoningMarker } from '../src/core/bridge/translate/common.mjs';

const M = 'gpt-r';
function run(events) {
  const t = new ResponsesStreamTranslator({ model: 'copilot-gpt-r', upstreamModel: M });
  const out = [];
  for (const e of events) out.push(...t.push(e));
  out.push(...t.finish());
  return out;
}
const names = (evs) => evs.map((e) => (e.event === 'content_block_delta' ? `delta:${e.data.delta.type}`
  : e.event === 'content_block_start' ? `start:${e.data.content_block.type}` : e.event));

test('stream: the recorded Copilot capture — reasoning, text, two parallel calls — maps to the exact Anthropic sequence', () => {
  const parser = new SseDataParser();
  const objs = parser.feed(readFileSync(new URL('./fixtures/bridge/copilot-responses-reasoning-tools.sse', import.meta.url), 'utf8'));
  objs.push(...parser.end());
  const ev = run(objs);
  assert.deepEqual(names(ev), [
    'message_start',
    'start:thinking', 'delta:thinking_delta', 'delta:thinking_delta', 'delta:thinking_delta', 'delta:signature_delta', 'content_block_stop',
    'start:text', 'delta:text_delta', 'delta:text_delta', 'delta:text_delta', 'content_block_stop',
    'start:tool_use', 'delta:input_json_delta', 'content_block_stop',
    'start:tool_use', 'delta:input_json_delta', 'content_block_stop',
    'message_delta', 'message_stop',
  ]);
  assert.deepEqual(ev.map((e) => e.data.index).filter((x) => x !== undefined), [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 2, 2, 2, 3, 3, 3]);
  assert.equal(ev[0].data.message.model, 'copilot-gpt-r');
  const thinking = ev.filter((e) => e.data.delta?.type === 'thinking_delta').map((e) => e.data.delta.thinking).join('');
  assert.equal(thinking, '**Comparing decimals**\n\n9.9 is larger; then read both files.');
  assert.equal(ev.find((e) => e.data.delta?.type === 'signature_delta').data.delta.signature, encodeReasoningMarker(M, 'ENC_FINAL'));
  const text = ev.filter((e) => e.data.delta?.type === 'text_delta').map((e) => e.data.delta.text).join('');
  assert.equal(text, '9.9 is larger than 9.11.');
  const calls = ev.filter((e) => e.event === 'content_block_start' && e.data.content_block.type === 'tool_use').map((e) => e.data.content_block);
  assert.deepEqual(calls.map((c) => [c.id, c.name]), [['call_VL46iRtFNgVqjN9SHm7EVDKW', 'Read'], ['call_k9a9OUT1nfLvI8K5vro7LVFX', 'Read']]);
  assert.deepEqual(ev.filter((e) => e.data.delta?.type === 'input_json_delta').map((e) => e.data.delta.partial_json), ['{"file_path":"/a.txt"}', '{"file_path":"/b.txt"}']);
  const md = ev.at(-2).data;
  assert.equal(md.delta.stop_reason, 'tool_use');
  assert.deepEqual(md.usage, { input_tokens: 90, output_tokens: 118, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
});

