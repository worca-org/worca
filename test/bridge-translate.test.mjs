import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toChatRequest } from '../src/core/bridge/translate/request.mjs';
import { ChatStreamTranslator } from '../src/core/bridge/translate/stream.mjs';
import { toMessagesResponse } from '../src/core/bridge/translate/response.mjs';
import { mapUpstreamError, PROMPT_TOO_LONG, isContextOverflow, isFailedResponseOverflow } from '../src/core/bridge/errors.mjs';

const M = 'gpt-5';

test('request: assistant tool_use → tool_calls, tool_result → tool messages first, then user text', () => {
  const r = toChatRequest({
    messages: [
      { role: 'user', content: 'read it' },
      { role: 'assistant', content: [
        { type: 'thinking', thinking: 'hmm', signature: 'x' },
        { type: 'text', text: 'ok' },
        { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { path: 'a' } },
      ] },
      { role: 'user', content: [
        { type: 'text', text: 'and now?' },
        { type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'file body' }] },
      ] },
    ],
    tools: [{ name: 'Read', description: 'read a file', input_schema: { type: 'object', properties: { path: { type: 'string' } } } }],
    tool_choice: { type: 'auto', disable_parallel_tool_use: true },
    stream: true,
  }, { upstreamModel: M });
  assert.equal(r.error, undefined);
  const [a, t, u] = r.body.messages.slice(1);
  assert.equal(a.role, 'assistant');
  assert.equal(a.content, 'ok');
  assert.deepEqual(a.tool_calls, [{ id: 'toolu_1', type: 'function', function: { name: 'Read', arguments: '{"path":"a"}' } }]);
  assert.deepEqual(t, { role: 'tool', tool_call_id: 'toolu_1', content: 'file body' });
  assert.deepEqual(u, { role: 'user', content: 'and now?' });
  assert.deepEqual(r.body.tools, [{ type: 'function', function: { name: 'Read', description: 'read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } } }]);
  assert.equal(r.body.tool_choice, 'auto');
  assert.equal(r.body.parallel_tool_calls, false);
  assert.equal(r.body.stream, true);
  assert.deepEqual(r.body.stream_options, { include_usage: true });
  assert.ok(r.warnings.includes('thinking'));
});

function drive(chunks, model = 'cat') {
  const t = new ChatStreamTranslator({ model });
  const events = [];
  for (const c of chunks) events.push(...t.push(c));
  events.push(...t.finish());
  return events;
}

test('stream: finish_reason length mid tool call — the unterminated call is dropped for a note, earlier complete calls survive, stop max_tokens', () => {
  const ev = drive([
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'Read', arguments: '{"path":"x"}' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 1, id: 'b', function: { name: 'Write', arguments: '{"file_path":"p","content":"long' } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'length' }] },
  ]);
  const starts = ev.filter((e) => e.event === 'content_block_start').map((e) => e.data.content_block.type + ':' + (e.data.content_block.name || ''));
  assert.deepEqual(starts, ['tool_use:Read', 'text:']);
  assert.match(ev.find((e) => e.data && e.data.delta && e.data.delta.type === 'text_delta').data.delta.text, /Write call was cut off/);
  assert.equal(ev.find((e) => e.event === 'message_delta').data.delta.stop_reason, 'max_tokens');
  const whole = drive([
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'Read', arguments: '{"path":"x"}' } }] } }] },
    { choices: [{ delta: {}, finish_reason: 'length' }] },
  ]);
  assert.deepEqual(whole.filter((e) => e.event === 'content_block_start').map((e) => e.data.content_block.type), ['tool_use']);
  const r = toMessagesResponse({ choices: [{ message: { content: null, tool_calls: [{ id: 'c', function: { name: 'Bash', arguments: '{"command":"cat <<EOF' } }] }, finish_reason: 'length' }] }, { model: 'm' });
  assert.equal(r.content.length, 1);
  assert.equal(r.content[0].type, 'text');
  assert.equal(r.stop_reason, 'max_tokens');
});

test('errors: a context overflow is known by its code or its wording — OpenAI\'s Responses message and Copilot\'s limit check both become "prompt is too long"', () => {
  const openai = mapUpstreamError(400, '{"error":{"message":"Your input exceeds the context window of this model. Please adjust your input and try again.","code":"context_length_exceeded"}}', { provider: 'openai' });
  assert.deepEqual([openai.status, openai.body.error.type, openai.body.error.message], [400, 'invalid_request_error', PROMPT_TOO_LONG]);
  const copilot = mapUpstreamError(400, '{"error":{"message":"prompt token count of 140000 exceeds the limit of 128000","code":"model_max_prompt_tokens_exceeded"}}', { provider: 'copilot' });
  assert.equal(copilot.body.error.message, PROMPT_TOO_LONG);
  assert.equal(isContextOverflow('context_length_exceeded', ''), true);
  assert.equal(isContextOverflow('', 'Your input exceeds the context window of this model.'), true);
  assert.equal(isContextOverflow(undefined, 'maximum context length is 128000 tokens'), true);
  assert.equal(isContextOverflow('rate_limit_exceeded', 'slow down'), false);
  assert.equal(isContextOverflow(undefined, undefined), false);
  assert.equal(mapUpstreamError(500, '{"error":{"message":"x","code":"context_length_exceeded"}}', { provider: 'openai' }).status, 502);
  assert.equal(isFailedResponseOverflow('context_length_exceeded', 'x'), true);
  assert.equal(isFailedResponseOverflow('invalid_request_error', 'This model\'s maximum context length is 128000 tokens.'), true);
  assert.equal(isFailedResponseOverflow(undefined, 'Your input exceeds the context window of this model.'), true);
  assert.equal(isFailedResponseOverflow('rate_limit_exceeded', 'Request too large for gpt-5 on tokens per min (TPM): Limit 30000, Requested 45000.'), false);
  assert.equal(isFailedResponseOverflow('server_error', 'the model took too long to respond'), false);
  assert.equal(isFailedResponseOverflow(undefined, 'Upstream request timed out: the model took too long to respond'), false);
  assert.equal(isFailedResponseOverflow(undefined, undefined), false);
  assert.equal(isContextOverflow(undefined, 'Upstream request timed out: the model took too long to respond'), true);
});
