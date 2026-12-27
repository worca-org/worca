import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { handleMessages, _resetBridgeWarnings } from '../src/core/bridge/upstream.mjs';
import { bridgeCostFor, forgetBridgeTag, _resetBridgeTelemetry } from '../src/core/bridge/telemetry.mjs';
import { updateOpenRouter } from '../src/core/settings.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let home;
const prevEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, WORCA_TEST_ALLOW_HOME_FALLBACK: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK };
before(async () => {
  home = tmpDir('worca-cc-openrouter-');
  process.env.HOME = home; process.env.USERPROFILE = home; process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
});
after(async () => {
  for (const k of Object.keys(prevEnv)) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await rm(home, { recursive: true, force: true });
});

function fakeReply() {
  const r = { statusCode: 0, headers: null, chunks: [], body: null, ended: false };
  return Object.assign(r, {
    status(code, headers) { r.statusCode = code; r.headers = headers; },
    write(c) { r.chunks.push(typeof c === 'string' ? c : Buffer.from(c).toString()); },
    end() { r.ended = true; },
    json(status, obj, headers) { r.statusCode = status; r.body = obj; r.headers = headers || null; r.ended = true; },
  });
}
function sseResponse(chunks) {
  const text = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
const entryFor = (baseUrl, extra = {}) => ({
  id: 'or-qwen',
  upstream: { provider: 'openai', api: 'openai-chat', model: 'qwen/qwen3.8-27b', baseUrl, apiKey: 'sk-test', capabilities: { reasoning: true }, ...extra },
});

test('handleMessages → OpenRouter: attribution headers, OpenRouter body params, reasoning as thinking, cost booked under the tag', async () => {
  _resetBridgeTelemetry(); _resetBridgeWarnings();
  const seen = [];
  const fetch = async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return sseResponse([
      { choices: [{ delta: { reasoning: 'thinking…' } }] },
      { choices: [{ delta: { content: 'OK' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3, cost: 0.0015 } },
    ]);
  };
  const entry = entryFor('https://openrouter.ai/api/v1', { openrouter: { models: ['qwen/qwen3.8-27b:free'], provider: { sort: 'throughput' } } });
  const body = { model: 'or-qwen', max_tokens: 500, stream: true, output_config: { effort: 'medium' }, messages: [{ role: 'user', content: 'hi' }] };
  const reply = fakeReply();
  await handleMessages({ entry, body, tag: 'exec-or', fetch, log: () => {} }, reply);
  assert.equal(reply.statusCode, 200);
  assert.equal(seen[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(seen[0].headers['HTTP-Referer'], 'https://worca.dev');
  assert.equal(seen[0].headers['X-Title'], 'Worca');
  assert.equal(seen[0].headers.authorization, 'Bearer sk-test');
  assert.deepEqual(seen[0].body.usage, { include: true });
  assert.deepEqual(seen[0].body.reasoning, { effort: 'medium' });
  assert.deepEqual(seen[0].body.models, ['qwen/qwen3.8-27b:free']);
  assert.deepEqual(seen[0].body.provider, { sort: 'throughput' });
  const out = reply.chunks.join('');
  assert.match(out, /"type":"thinking"/);
  assert.match(out, /thinking…/);
  assert.deepEqual(bridgeCostFor('exec-or'), { costUsd: 0.0015, calls: 1 });

  const fetch2 = async () => new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'x' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.0005 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  await handleMessages({ entry, body: { ...body, stream: false }, tag: 'exec-or', fetch: fetch2, log: () => {} }, fakeReply());
  assert.deepEqual(bridgeCostFor('exec-or'), { costUsd: 0.002, calls: 2 });
  forgetBridgeTag('exec-or');
  assert.equal(bridgeCostFor('exec-or'), null);

  await updateOpenRouter({ order: ['Fireworks'], allowFallbacks: false });
  await handleMessages({ entry: entryFor('https://openrouter.ai/api/v1'), body, tag: 'exec-or', fetch, log: () => {} }, fakeReply());
  assert.deepEqual(seen.at(-1).body.provider, { order: ['Fireworks'], allow_fallbacks: false }, 'the providers a person allows are the only ones asked');
});

