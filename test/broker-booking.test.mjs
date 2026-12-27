import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { readBrokerConfig } from '../src/broker/config.mjs';
import { builtinSlots, mergeSlots } from '../src/broker/slots.mjs';
import { startBroker } from '../src/broker/main.mjs';
import { startFakeUpstream, GOOD_KEY } from './helpers/fake-model-upstream.mjs';
import { sleep } from './helpers/wait.mjs';

const SECRET = 's'.repeat(48);
const closers = [];
after(async () => { for (const c of closers.reverse()) await c(); });

async function broker(extra = {}, { upstream, slots: extraSlots = [], env = {} } = {}) {
  const up = upstream || await startFakeUpstream({ validKeys: [GOOD_KEY, ''] });
  if (!upstream) closers.push(() => up.close());
  const { config } = readBrokerConfig({
    WORCA_BROKER_MODE: 'single', WORCA_BROKER_SECRET: SECRET, WORCA_BROKER_HOST: '127.0.0.1',
    WORCA_BROKER_PORT: '0', WORCA_BROKER_UI_PORT: '1', WORCA_BROKER_KEY_ANTHROPIC: GOOD_KEY, ...env,
  });
  const slots = mergeSlots(builtinSlots(), [{ id: 'anthropic', upstream: up.url }, ...extraSlots.map((s) => ({ ...s, upstream: up.url }))]);
  const b = await startBroker({ config: { ...config, port: 0, ...extra }, slots, log: () => {} });
  closers.push(() => b.close());
  const port = b.ports.private;
  const internal = async (method, path, body) => (await fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })).json();
  let seq = 0;
  const mint = async (slots = ['anthropic']) => {
    const spawnId = `sp-${++seq}-${Math.random().toString(36).slice(2, 6)}`;
    const { token } = await internal('POST', '/internal/tokens', { billTo: 'local', slots, spawnId, kind: 'phase', issuer: 'srv-test' });
    return { token, spawnId };
  };
  const usage = async (spawnId) => (await internal('GET', `/internal/usage?spawnId=${spawnId}`)).rows;
  return { port, mint, usage, service: b.service };
}

const BODY = JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 10, messages: [{ role: 'user', content: 'x'.repeat(300) }] });
function rawPost(port, token, headers, path = '/p/anthropic/v1/messages') {
  const req = http.request({ host: '127.0.0.1', port, method: 'POST', path,
    headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', authorization: `Bearer ${token}`, ...headers } });
  const response = new Promise((resolveP) => {
    req.on('response', (res) => { const p = []; res.on('data', (c) => p.push(c)); res.on('end', () => resolveP({ status: res.statusCode, text: Buffer.concat(p).toString() })); });
    req.on('error', () => resolveP({ status: 0, text: '' }));
  });
  return { req, response };
}

test('a client that stops reading a stream is booked in full once it counts as gone', async () => {
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-sonnet-4-5', content: [], usage: { input_tokens: 100000, output_tokens: 1 } } });
      const pad = 'y'.repeat(16 << 10);
      for (let i = 0; i < 512; i++) ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: pad } });
      ev('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 50000 } });
      ev('message_stop', {});
      res.end();
    });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  closers.push(() => new Promise((r) => { upstream.closeAllConnections?.(); upstream.close(r); }));
  const { port, mint, usage } = await broker({ clientDrainMs: 300 }, { upstream: { url: `http://127.0.0.1:${upstream.address().port}` } });
  const { token, spawnId } = await mint();
  const body = JSON.stringify({ model: 'claude-sonnet-4-5', max_tokens: 10, stream: true, messages: [{ role: 'user', content: 'hi' }] });
  const sock = net.connect(port, '127.0.0.1');
  await new Promise((r) => sock.once('connect', r));
  sock.pause();
  sock.write(`POST /p/anthropic/v1/messages HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\nanthropic-version: 2023-06-01\r\nauthorization: Bearer ${token}\r\ncontent-length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  let rows = [];
  for (let i = 0; i < 50 && !rows.length; i++) { await sleep(100); rows = await usage(spawnId); }
  sock.destroy();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].status, rows[0].inputTokens, rows[0].outputTokens], [200, 100000, 50000]);
  assert.ok(rows[0].usd > 0);
});

const COPILOT_TOKEN = 'tid=4f1c9a7e20;exp=1799999999;sku=monthly';
async function upstreamThat(answer) {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.url !== '/copilot_internal/v2/token') { answer(req, res); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ token: COPILOT_TOKEN, expires_at: Math.floor(Date.now() / 1000) + 1800 }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  closers.push(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));
  const url = `http://127.0.0.1:${server.address().port}`;
  const b = await broker({}, { upstream: { url }, slots: [{ id: 'copilot', exchangeUrl: `${url}/copilot_internal/v2/token` }], env: { WORCA_BROKER_KEY_COPILOT: 'gho_test' } });
  const ask = async (slot) => {
    const { token, spawnId } = await b.mint([slot]);
    const r = rawPost(b.port, token, { 'content-length': String(Buffer.byteLength(BODY)) }, `/p/${slot}/v1/messages`);
    r.req.end(BODY);
    return { ...r, rows: () => b.usage(spawnId) };
  };
  return ask;
}
const START = `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { type: 'message', model: 'claude-sonnet-4-5', usage: { input_tokens: 1000, output_tokens: 1 } } })}\n\n`;

test('a stream that the provider breaks off is booked with the tokens it reported until then', async () => {
  const ask = await upstreamThat((req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(START, () => res.destroy()); });
  const { req, rows } = await ask('anthropic');
  await new Promise((r) => { req.on('error', r); req.on('response', (res) => { res.on('error', r); res.resume(); }); });
  const [row] = await rows();
  assert.deepEqual([row.status, row.model, row.inputTokens], [200, 'claude-sonnet-4-5', 1000]);
  assert.ok(row.usd > 0);
});

