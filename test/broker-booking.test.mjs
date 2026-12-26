import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { PassThrough } from 'node:stream';
import { readBrokerConfig } from '../src/broker/config.mjs';
import { builtinSlots, mergeSlots } from '../src/broker/slots.mjs';
import { openStore } from '../src/broker/store.mjs';
import { startBroker } from '../src/broker/main.mjs';
import { BODY_IDLE_MS, BODY_TOTAL_MS } from '../src/broker/service.mjs';
import { createUsageTap, priceUsage, requestWithUsage } from '../src/broker/usage.mjs';
import { startFakeUpstream, GOOD_KEY } from './helpers/fake-model-upstream.mjs';
import { sleep, waitFor } from './helpers/wait.mjs';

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

test('V6: a declared body that never arrives gives the shared budget back at the body deadline', async () => {
  const { port, mint } = await broker({ inflightBodyBytes: 1000, bodyIdleMs: 300, bodyTotalMs: 5000 });
  const stalled = [];
  for (let i = 0; i < 2; i++) { const s = rawPost(port, (await mint()).token, { 'content-length': '480' }); s.req.flushHeaders(); stalled.push(s); }
  let answered = 0;
  for (const s of stalled) s.response.then(() => { answered += 1; });
  await waitFor(() => answered === 2, { timeout: 3000 });
  const victim = rawPost(port, (await mint()).token, { 'content-length': String(Buffer.byteLength(BODY)) });
  victim.req.end(BODY);
  assert.equal((await victim.response).status, 200, 'another token is served once the stalled bodies time out');
  for (const s of stalled) assert.equal((await s.response).status, 408);
});

test('a body that comes in byte by byte is refused once its total time is over, though it never pauses for long', async (t) => {
  const { service, mint } = await broker();
  const { token } = await mint();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const turn = () => new Promise((r) => { setImmediate(r); });
  const req = Object.assign(new PassThrough(), { method: 'POST', url: '/p/anthropic/v1/messages', headers: { authorization: `Bearer ${token}` } });
  const res = new http.ServerResponse(req);
  service.handlePrivate(req, res);
  for (let waited = 0; waited < BODY_TOTAL_MS; waited += BODY_IDLE_MS / 2) {
    assert.equal(res.headersSent, false, `still reading after ${waited} ms`);
    req.write(' ');
    await turn();
    t.mock.timers.tick(BODY_IDLE_MS / 2);
  }
  await turn();
  assert.deepEqual([res.headersSent, res.statusCode], [true, 408]);
});

test('V7: a client that stops reading a stream is booked in full once it counts as gone', async () => {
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

test('V8: an over-cap JSON answer still reports its usage; any truthy stream asks for usage; background is refused', () => {
  const pad = 'x'.repeat(5 << 20);
  const json = JSON.stringify({ id: 'c', model: 'gpt-4.1', choices: [{ message: { content: `${pad} "usage": {"prompt_tokens": 1}` } }], usage: { prompt_tokens: 1_000_000, completion_tokens: 30_000 } });
  const tap = createUsageTap('openai', 'application/json');
  for (let i = 0; i < json.length; i += 65536) tap.write(Buffer.from(json.slice(i, i + 65536)));
  const u = tap.end();
  assert.deepEqual([u.model, u.inputTokens, u.outputTokens], ['gpt-4.1', 1_000_000, 30_000]);
  assert.ok(priceUsage(u) > 0);
  const big = JSON.stringify({ type: 'message', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: pad }], usage: { input_tokens: 7, output_tokens: 9 } });
  const at = createUsageTap('anthropic', 'application/json'); at.write(big);
  assert.deepEqual([at.end().inputTokens], [7]);

  const slot = { id: 'openai', protocol: 'openai', upstream: 'https://api.openai.com' };
  const sent = (o, path = '/v1/chat/completions') => JSON.parse(requestWithUsage(slot, path, Buffer.from(JSON.stringify(o))).toString());
  for (const stream of [true, 1, 'true']) assert.deepEqual(sent({ model: 'm', stream }).stream_options, { include_usage: true }, JSON.stringify(stream));
  for (const stream of [false, undefined]) assert.equal(sent({ model: 'm', stream }).stream_options, undefined);
  assert.throws(() => sent({ model: 'm', background: true }, '/v1/responses'), { code: 'E_BACKGROUND' });
  assert.deepEqual(sent({ model: 'm', background: false }, '/v1/responses'), { model: 'm', background: false });
});

test('V12: a slot that sends no key is keyless and never priced, whatever its credential says', async () => {
  const { port, mint, usage } = await broker({}, { slots: [{ id: 'lan', label: 'LAN models', protocol: 'anthropic', auth: 'none', credential: 'operator' }] });
  const { token, spawnId } = await mint(['lan']);
  const r = rawPost(port, token, { 'content-length': String(Buffer.byteLength(BODY)) }, '/p/lan/v1/messages');
  r.req.end(BODY);
  assert.equal((await r.response).status, 200);
  const rows = await usage(spawnId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].usd, 0);
});

async function slowUpstream({ headerDelayMs = 400, failFirst = 0 } = {}) {
  let release;
  const gate = new Promise((r) => { release = r; });
  const bodies = [];
  let fails = failFirst;
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => {
      if (req.url === '/copilot_internal/v2/token') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ token: 'cp-tok', expires_at: Math.floor(Date.now() / 1000) + 1800 }));
        return;
      }
      bodies.push(Buffer.concat(parts));
      if (fails > 0) { fails--; res.writeHead(401, { 'content-type': 'application/json' }); res.end('{}'); return; }
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('event: ping\ndata: {}\n\n');
        gate.then(() => res.end());
      }, headerDelayMs);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  closers.push(() => new Promise((r) => { release(); server.closeAllConnections?.(); server.close(r); }));
  return { url, bodies, release };
}
function postStatus(port, token, path = '/p/anthropic/v1/messages') {
  return new Promise((resolveP) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path,
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', authorization: `Bearer ${token}`, 'content-length': String(Buffer.byteLength(BODY)) } });
    req.on('response', (res) => { resolveP(res.statusCode); res.resume(); });
    req.on('error', () => resolveP(0));
    req.end(BODY);
  });
}

test('V13: the shared body budget is given back once the body is forwarded, before the answer starts', async () => {
  const up = await slowUpstream({ headerDelayMs: 600 });
  const { port, mint } = await broker({ inflightBodyBytes: 500 }, { upstream: { url: up.url } });
  const first = postStatus(port, (await mint()).token);
  await sleep(200);
  assert.equal(await postStatus(port, (await mint()).token), 200, 'a forwarded body no longer holds the budget');
  assert.equal(await first, 200);
});

test('V13: a Copilot body stays in the budget until its answer arrives, then is given back', async () => {
  const up = await slowUpstream({ headerDelayMs: 600 });
  const copilot = { id: 'copilot', exchangeUrl: `${up.url}/copilot_internal/v2/token` };
  const { port, mint } = await broker({ inflightBodyBytes: 500 },
    { upstream: { url: up.url }, slots: [copilot], env: { WORCA_BROKER_KEY_COPILOT: 'gho_test' } });
  const path = '/p/copilot/v1/messages';
  const first = postStatus(port, (await mint(['copilot'])).token, path);
  await sleep(200);
  assert.equal(await postStatus(port, (await mint(['copilot'])).token, path), 503,
    'Copilot may resend after a 401, so its body still holds the budget');
  assert.equal(await first, 200);
  assert.equal(await postStatus(port, (await mint(['copilot'])).token, path), 200,
    'once the answer has started, the budget is free while the stream runs');
});

test('V13: a Copilot 401 retry still sends the whole body', { timeout: 10_000 }, async () => {
  const up = await slowUpstream({ headerDelayMs: 0, failFirst: 1 });
  const copilot = { id: 'copilot', exchangeUrl: `${up.url}/copilot_internal/v2/token` };
  const { port, mint } = await broker({}, { upstream: { url: up.url }, slots: [copilot], env: { WORCA_BROKER_KEY_COPILOT: 'gho_test' } });
  assert.equal(await postStatus(port, (await mint(['copilot'])).token, '/p/copilot/v1/messages'), 200);
  assert.equal(up.bodies.length, 2);
  assert.ok(up.bodies[0].length > 0);
  assert.deepEqual(up.bodies[1], up.bodies[0], 'the retry carries the same body');
});

test('a store that is full or locked during the hourly clean-up does not end the broker', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const store = openStore();
  let tried = 0;
  store.deleteExpiredTokens = () => { tried += 1; throw new Error('database or disk is full'); };
  const { config } = readBrokerConfig({ WORCA_BROKER_MODE: 'single', WORCA_BROKER_SECRET: SECRET, WORCA_BROKER_HOST: '127.0.0.1' });
  const b = await startBroker({ config: { ...config, port: 0, uiEnabled: false }, slots: builtinSlots(), store, log: () => {} });
  closers.push(async () => { await b.close(); store.close(); });
  t.mock.timers.tick(3_600_000);
  assert.equal(tried, 1);
  assert.equal((await fetch(`http://127.0.0.1:${b.ports.private}/healthz`)).status, 200);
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

test('a Copilot answer in the Messages format is booked with its model and its input tokens', async () => {
  const ask = await upstreamThat((req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(START); });
  const { response, rows } = await ask('copilot');
  assert.equal((await response).status, 200);
  const [row] = await rows();
  assert.deepEqual([row.model, row.inputTokens], ['claude-sonnet-4-5', 1000]);
});

test('a stream that the provider breaks off is booked with the tokens it reported until then', async () => {
  const ask = await upstreamThat((req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(START, () => res.destroy()); });
  const { req, rows } = await ask('anthropic');
  await new Promise((r) => { req.on('error', r); req.on('response', (res) => { res.on('error', r); res.resume(); }); });
  const [row] = await rows();
  assert.deepEqual([row.status, row.model, row.inputTokens], [200, 'claude-sonnet-4-5', 1000]);
  assert.ok(row.usd > 0);
});

test('an error that echoes the Copilot token reaches the agent without it', async () => {
  const ask = await upstreamThat((req, res) => { res.writeHead(400, { 'content-type': 'text/plain' }); res.end(`bad header: ${req.headers.authorization}`); });
  const { status, text } = await (await ask('copilot')).response;
  assert.equal(status, 400);
  assert.equal(text, 'bad header: Bearer [removed by worca broker]');
});
