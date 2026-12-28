import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { rm } from 'node:fs/promises';
import { addGlobalModel, updateProvider } from '../src/core/settings.mjs';
import { startBridge, stopBridge, bridgeSecret, bridgeBaseUrl, bridgeRunning } from '../src/core/bridge/server.mjs';
import { resolveModelEnv, bridgedModelInfo, modelHasBaseUrlRouting } from '../src/core/config.mjs';
import { bridgeCallsFor, _resetBridgeTelemetry } from '../src/core/bridge/telemetry.mjs';
import { _resetForTests } from '../src/core/db.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let home, worcaHome, chatSrv, chatPort, antSrv, antPort;
const prevEnv = {
  HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, WORCA_HOME: process.env.WORCA_HOME,
  WORCA_TEST_ALLOW_HOME_FALLBACK: process.env.WORCA_TEST_ALLOW_HOME_FALLBACK, MY_KEY: process.env.MY_KEY,
};
const seen = { chat: [], ant: [] };
let chatMode = 'text';

async function serve(handler) {
  const srv = http.createServer(handler);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, port: srv.address().port };
}
const readJson = (req) => new Promise((resolve) => { let s = ''; req.on('data', (c) => { s += c; }); req.on('end', () => resolve(JSON.parse(s || '{}'))); });

function sse(res, chunks) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.write('data: [DONE]\n\n');
  res.end();
}

before(async () => {
  home = tmpDir('worca-cc-bridge-home-');
  worcaHome = tmpDir('worca-cc-bridge-whome-');
  process.env.HOME = home; process.env.USERPROFILE = home; process.env.WORCA_HOME = worcaHome;
  process.env.WORCA_TEST_ALLOW_HOME_FALLBACK = '1';
  process.env.MY_KEY = 'sk-from-env';
  _resetForTests();

  ({ srv: chatSrv, port: chatPort } = await serve(async (req, res) => {
    const body = await readJson(req);
    seen.chat.push({ url: req.url, headers: req.headers, body });
    if (req.headers.authorization !== 'Bearer sk-from-env') { res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"error":{"message":"bad key"}}'); }
    if (chatMode === 'ctx') { res.writeHead(400, { 'content-type': 'application/json' }); return res.end('{"error":{"message":"maximum context length exceeded"}}'); }
    if (chatMode === '500') { res.writeHead(500); return res.end('kaput'); }
    if (chatMode === 'slow') { await new Promise((r) => setTimeout(r, 300)); }
    if (!body.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'plain' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } }));
    }
    if (chatMode === 'tool') {
      return sse(res, [
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'Read', arguments: '{"path":"x"}' } }] } }] },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        { choices: [], usage: { prompt_tokens: 9, completion_tokens: 4 } },
      ]);
    }
    return sse(res, [
      { choices: [{ delta: { content: 'OK' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 5, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 2 } } },
    ]);
  }));

  ({ srv: antSrv, port: antPort } = await serve(async (req, res) => {
    const body = await readJson(req);
    seen.ant.push({ url: req.url, headers: req.headers, body });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: message_start\ndata: {"type":"message_start","message":{"id":"m1","model":"' + body.model + '"}}\n\n');
    res.write('event: message_stop\ndata: {"type":"message_stop"}\n\n');
    res.end();
  }));

  await updateProvider('openai', { apiKey: '${MY_KEY}', baseUrl: `http://127.0.0.1:${chatPort}/v1`, maxConcurrent: 2 });
  await updateProvider('anthropic', { apiKey: 'ant-literal', baseUrl: `http://127.0.0.1:${antPort}` });
  await addGlobalModel({ id: 'gw-gpt', label: 'GPT (gw)', upstream: { provider: 'openai', api: 'openai-chat', model: 'gpt-x', capabilities: { reasoning: true } }, env: { CLAUDE_CODE_FOO: '1' } });
  await addGlobalModel({ id: 'gw-claude', upstream: { provider: 'anthropic', api: 'anthropic', model: 'claude-y' }, env: { CLAUDE_CODE_USE_VERTEX: '1' } });
  await addGlobalModel({ id: 'elsewhere', upstream: { provider: 'openai', api: 'openai-chat', model: 'e', baseUrl: `http://127.0.0.1:${antPort}/v1` } });
  await addGlobalModel({ id: 'no-key', upstream: { provider: 'openai', api: 'openai-chat', model: 'z', apiKey: '${UNSET_VAR_FOR_TEST}' } });
  await startBridge({ log: () => {} });
});

after(async () => {
  await stopBridge();
  await new Promise((r) => chatSrv.close(r));
  await new Promise((r) => antSrv.close(r));
  _resetForTests();
  for (const k of Object.keys(prevEnv)) { if (prevEnv[k] === undefined) delete process.env[k]; else process.env[k] = prevEnv[k]; }
  await Promise.all([home, worcaHome].map((d) => rm(d, { recursive: true, force: true })));
});

const headersFor = (extra = {}) => ({ 'content-type': 'application/json', authorization: `Bearer ${bridgeSecret()}`, 'anthropic-version': '2023-06-01', ...extra });
async function callMessages(id, body, { headers = {}, tag } = {}) {
  const r = await fetch(`${bridgeBaseUrl(id, { tag })}/v1/messages`, { method: 'POST', headers: headersFor(headers), body: JSON.stringify(body) });
  return { status: r.status, text: await r.text(), headers: r.headers };
}
const parseEvents = (text) => text.split('\n\n').filter(Boolean).map((blk) => {
  const ev = blk.split('\n').find((l) => l.startsWith('event: '))?.slice(7);
  const data = blk.split('\n').find((l) => l.startsWith('data: '))?.slice(6);
  return { event: ev, data: data ? JSON.parse(data) : null };
});

test('resolveModelEnv: a bridged entry gets the loopback routing keys, its own extra env, the tier keys, and no ANTHROPIC_API_KEY', () => {
  const env = resolveModelEnv('gw-gpt', { tag: 'exec-1' });
  assert.ok(bridgeRunning());
  assert.match(env.ANTHROPIC_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+\/m\/gw-gpt\/r\/exec-1$/);
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, bridgeSecret());
  assert.equal(env.ANTHROPIC_MODEL, 'gw-gpt');
  assert.equal(env.CLAUDE_CODE_FOO, '1');
  assert.equal(env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'gw-gpt');
  assert.equal('ANTHROPIC_API_KEY' in env, false);
  assert.equal(modelHasBaseUrlRouting('gw-gpt'), true);
  assert.deepEqual(bridgedModelInfo('gw-gpt'), { id: 'gw-gpt', provider: 'openai', api: 'openai-chat', upstreamModel: 'gpt-x', excludeTools: ['WebSearch', 'WebFetch'], ready: true });
  assert.deepEqual(bridgedModelInfo('gw-claude').excludeTools, []);
  assert.equal(bridgedModelInfo('claude-opus-4-8'), null);
});

test('bridge: bad bearer → 401 envelope; unknown id → 404; unknown route → 404', async () => {
  const r = await fetch(`${bridgeBaseUrl('gw-gpt')}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer nope' }, body: '{}' });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error.type, 'authentication_error');
  const token = ['wbt', 'A'.repeat(43)].join('_');
  const b = await callMessages('gw-gpt', { messages: [{ role: 'user', content: 'x' }] }, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(b.status, 401, 'a broker token opens nothing while there is no broker');
  const u = await callMessages('does-not-exist', { messages: [] });
  assert.equal(u.status, 404);
  const x = await fetch(`${bridgeBaseUrl('gw-gpt')}/v1/other`, { method: 'POST', headers: headersFor(), body: '{}' });
  assert.equal(x.status, 404);
});

test('bridge: openai-chat streaming → Anthropic SSE with the catalog id as model, usage mapped, call booked under the tag', async () => {
  _resetBridgeTelemetry();
  chatMode = 'text';
  const { status, text, headers } = await callMessages('gw-gpt', { model: 'gw-gpt', max_tokens: 10, stream: true, messages: [{ role: 'user', content: 'hi' }] }, { tag: 'exec-7' });
  assert.equal(status, 200);
  assert.match(headers.get('content-type'), /text\/event-stream/);
  const ev = parseEvents(text);
  assert.deepEqual(ev.map((e) => e.event), ['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
  assert.equal(ev[0].data.message.model, 'gw-gpt');
  assert.equal(ev[2].data.delta.text, 'OK');
  assert.deepEqual(ev[4].data.usage, { input_tokens: 3, output_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 0 });
  const up = seen.chat.at(-1);
  assert.equal(up.url, '/v1/chat/completions');
  assert.equal(up.body.model, 'gpt-x');
  assert.equal(up.body.max_completion_tokens, 10);
  assert.deepEqual(bridgeCallsFor('exec-7'), { initiated: 1, continued: 0, errors: 0, free: 0 });
});

test('bridge: anthropic passthrough re-auths, rewrites model, forwards anthropic-* headers and pipes bytes', async () => {
  const { status, text } = await callMessages('gw-claude', { model: 'gw-claude', stream: true, messages: [{ role: 'user', content: 'x' }], thinking: { type: 'enabled', budget_tokens: 1024 } }, { headers: { 'anthropic-beta': 'interleaved-thinking-2025-05-14' } });
  assert.equal(status, 200);
  const up = seen.ant.at(-1);
  assert.equal(up.url, '/v1/messages');
  assert.equal(up.headers['x-api-key'], 'ant-literal');
  assert.equal(up.headers['anthropic-version'], '2023-06-01');
  assert.equal(up.headers['anthropic-beta'], 'interleaved-thinking-2025-05-14');
  assert.equal(up.headers.authorization, undefined);
  assert.equal(up.body.model, 'claude-y');
  assert.deepEqual(up.body.thinking, { type: 'enabled', budget_tokens: 1024 });
  assert.match(text, /"model":"claude-y"/);
  await callMessages('elsewhere', { model: 'elsewhere', max_tokens: 10, stream: true, messages: [{ role: 'user', content: 'x' }] });
  const other = seen.ant.at(-1);
  assert.equal(other.body.model, 'e');
  assert.ok(!JSON.stringify(other.headers).includes('sk-from-env'), 'the key of the provider goes to the address it was saved for and to no other');
});

