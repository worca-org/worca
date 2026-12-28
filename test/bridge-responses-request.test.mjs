import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toResponsesRequest } from '../src/core/bridge/translate/responses-request.mjs';
import { encodeReasoningMarker } from '../src/core/bridge/translate/common.mjs';

const M = 'gpt-r';

test('request: a tool loop maps to input items in order — reasoning replayed, call/output paired, mid-conversation system kept', () => {
  const r = toResponsesRequest({
    messages: [
      { role: 'user', content: 'read it' },
      { role: 'system', content: [{ type: 'text', text: 'Be brief.' }] },
      { role: 'assistant', content: [
        { type: 'thinking', thinking: 'plan', signature: encodeReasoningMarker(M, 'ENC1') },
        { type: 'text', text: 'ok' },
        { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { path: 'a' } },
      ] },
      { role: 'user', content: [
        { type: 'text', text: 'and now?' },
        { type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'file body' }] },
      ] },
    ],
  }, { upstreamModel: M });
  assert.deepEqual(r.body.input, [
    { role: 'user', content: [{ type: 'input_text', text: 'read it' }] },
    { role: 'system', content: [{ type: 'input_text', text: 'Be brief.' }] },
    { type: 'reasoning', summary: [{ type: 'summary_text', text: 'plan' }], encrypted_content: 'ENC1' },
    { role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] },
    { type: 'function_call', call_id: 'toolu_1', name: 'Read', arguments: '{"path":"a"}' },
    { type: 'function_call_output', call_id: 'toolu_1', output: 'file body' },
    { role: 'user', content: [{ type: 'input_text', text: 'and now?' }] },
  ]);
  assert.deepEqual(r.warnings, []);
});

